import { NextRequest } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth/auth';
import { prisma } from '@/lib/db';
import {
  handleApiError,
  createSuccessResponse,
  createErrorResponse,
  ERROR_CODES,
} from '@/lib/api';
import { hasFeature } from '@/lib/auth/permissions';
import { isCloudinaryConfigured, uploadImage } from '@/lib/cloudinary';
import {
  ComboImageError,
  MAX_COMBO_IMAGE_INPUTS,
  generateComboImage,
  isComboImageConfigured,
} from '@/lib/ai/combo-image';
import { aiComboImageLimiter } from '@/lib/rate-limit';

// Gemini image generation takes ~10–20s; give the function room.
export const maxDuration = 60;

const comboImageSchema = z.object({
  componentIds: z.array(z.string().min(1)).min(2).max(MAX_COMBO_IMAGE_INPUTS),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/menus/:id/products/combo-image — T3.4 (PRO).
 * Generates one combo photo from the photos of the chosen component dishes
 * with Gemini, uploads it to Cloudinary and returns `{ url }`. Nothing is
 * saved here: the drawer puts the URL in the form's imageUrl and the normal
 * product save persists it.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return createErrorResponse(ERROR_CODES.UNAUTHORIZED, 'You must be logged in', 401);
    }
    const userId = session.user.id;
    const { id: menuId } = await params;

    const menu = await prisma.menu.findFirst({
      where: { id: menuId, userId },
      select: { id: true },
    });
    if (!menu) {
      return createErrorResponse(ERROR_CODES.MENU_NOT_FOUND, 'Menu not found', 404);
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true },
    });
    if (!user) {
      return createErrorResponse(ERROR_CODES.USER_NOT_FOUND, 'User not found', 404);
    }
    if (!hasFeature(user.plan, 'aiComboImage')) {
      return createErrorResponse(
        ERROR_CODES.FEATURE_NOT_AVAILABLE,
        'AI combo photos are available on the PRO plan.',
        403
      );
    }

    const body = await request.json().catch(() => null);
    const { componentIds } = comboImageSchema.parse(body);

    const products = await prisma.product.findMany({
      where: {
        id: { in: componentIds },
        category: { menuId, menu: { userId } },
      },
      select: { id: true, nameKa: true, nameEn: true, imageUrl: true },
    });
    // Keep the order the owner picked the dishes in.
    const ordered = componentIds
      .map((id) => products.find((p) => p.id === id))
      .filter((p): p is (typeof products)[number] => !!p);
    const withPhotos = ordered.filter((p) => !!p.imageUrl);

    if (withPhotos.length === 0) {
      return createErrorResponse(
        ERROR_CODES.COMBO_NO_PHOTOS,
        'None of the selected dishes has a photo. Add photos to the dishes first.',
        400
      );
    }

    if (!isComboImageConfigured()) {
      return createErrorResponse(
        ERROR_CODES.AI_NOT_CONFIGURED,
        'AI image generation is not configured on this server.',
        503
      );
    }
    if (!isCloudinaryConfigured()) {
      return createErrorResponse(
        ERROR_CODES.UPLOAD_ERROR,
        'Image upload service is not configured',
        503
      );
    }

    const limit = await aiComboImageLimiter.consume(userId);
    if (!limit.success) {
      return createErrorResponse(
        ERROR_CODES.RATE_LIMITED,
        'Too many AI photo requests. Try again later.',
        429,
        { reset: limit.reset }
      );
    }

    let generated;
    try {
      generated = await generateComboImage({
        imageUrls: withPhotos.map((p) => p.imageUrl as string),
        // Gemini follows English dish names more reliably; fall back to KA.
        names: withPhotos.map((p) => (p.nameEn ? `${p.nameEn} (${p.nameKa})` : p.nameKa)),
        missingNames: ordered
          .filter((p) => !p.imageUrl)
          .map((p) => (p.nameEn ? `${p.nameEn} (${p.nameKa})` : p.nameKa)),
      });
    } catch (err) {
      if (err instanceof ComboImageError) {
        console.error('[combo-image] generation failed:', err.code, err.message);
        if (err.code === 'NOT_CONFIGURED') {
          return createErrorResponse(ERROR_CODES.AI_NOT_CONFIGURED, err.message, 503);
        }
        if (err.code === 'NO_SOURCE_IMAGES') {
          return createErrorResponse(ERROR_CODES.COMBO_NO_PHOTOS, err.message, 400);
        }
        return createErrorResponse(
          ERROR_CODES.AI_GENERATION_FAILED,
          'The AI could not create a photo right now. Try again.',
          502
        );
      }
      throw err;
    }

    const uploaded = await uploadImage(generated.data, {
      folder: `digital-menu/${userId}`,
      preset: 'product',
      mimeType: generated.mimeType,
    });

    return createSuccessResponse({
      url: uploaded.url,
      usedPhotos: withPhotos.length,
      missingPhotos: ordered.length - withPhotos.length,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
