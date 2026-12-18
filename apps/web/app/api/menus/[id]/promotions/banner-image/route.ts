import { ComboImageError } from '@/lib/ai/combo-image';
import { bannerImageSchema } from '@/lib/validations/ai-image';
import { editGeneratedImage } from '@/lib/ai/edit-image';
import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth/auth';
import { prisma } from '@/lib/db';
import { handleApiError, createSuccessResponse, createErrorResponse, ERROR_CODES } from '@/lib/api';
import { hasFeature } from '@/lib/auth/permissions';
import { isCloudinaryConfigured, uploadImage } from '@/lib/cloudinary';
import {
  PromoBannerError,
  generatePromoBanner,
  isPromoBannerConfigured,
} from '@/lib/ai/promo-banner';
import { aiPromoBannerLimiter } from '@/lib/rate-limit';

// Gemini image generation takes ~10–20s; give the function room.
export const maxDuration = 60;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/menus/:id/promotions/banner-image — T3.5 (PRO).
 * Generates a text-free 16:9 promotion banner with Gemini from the drawer's
 * current (possibly unsaved) values, uploads it with the promotion preset and
 * retains every version in the menu gallery. Applying it to the promotion
 * still requires the normal drawer save.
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
      select: { id: true, primaryColor: true, accentColor: true },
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
    if (!hasFeature(user.plan, 'aiPromoBanner')) {
      return createErrorResponse(
        ERROR_CODES.FEATURE_NOT_AVAILABLE,
        'AI promotion banners are available on the PRO plan.',
        403
      );
    }

    const body = await request.json().catch(() => null);
    const input = bannerImageSchema.parse(body);

    const parent = input.parentId
      ? await prisma.aiImage.findFirst({
          where: { id: input.parentId, menuId, kind: 'BANNER', menu: { userId } },
        })
      : null;
    if (input.parentId && !parent)
      return createErrorResponse(ERROR_CODES.NOT_FOUND, 'Image not found', 404);

    if (!isPromoBannerConfigured()) {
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

    const limit = await aiPromoBannerLimiter.consume(userId);
    if (!limit.success) {
      return createErrorResponse(
        ERROR_CODES.RATE_LIMITED,
        'Too many AI banner requests. Try again later.',
        429,
        { reset: limit.reset }
      );
    }

    const productIds = input.productIds ?? [];
    const products = productIds.length
      ? await prisma.product.findMany({
          where: {
            id: { in: productIds },
            category: { menuId, menu: { userId } },
          },
          select: { id: true, nameKa: true, nameEn: true, imageUrl: true },
        })
      : [];
    const ordered = productIds
      .map((id) => products.find((p) => p.id === id))
      .filter((p): p is (typeof products)[number] => !!p);

    const brandColor = [menu.accentColor, menu.primaryColor].find(
      (c): c is string => !!c && HEX_COLOR.test(c) && c.toLowerCase() !== '#000000'
    );

    let generated;
    try {
      generated = parent
        ? await editGeneratedImage(parent.url, input.instruction, 'BANNER')
        : await generatePromoBanner({
            instruction: input.instruction,
            title: input.titleKa,
            description: input.descriptionKa,
            type: input.type,
            discountValue: input.type === 'PERCENTAGE' ? input.discountValue : null,
            // Gemini follows English dish names more reliably; fall back to KA.
            dishNames: ordered.map((p) => (p.nameEn ? `${p.nameEn} (${p.nameKa})` : p.nameKa)),
            imageUrls: ordered.map((p) => p.imageUrl).filter((u): u is string => !!u),
            brandColor: brandColor ?? null,
          });
    } catch (err) {
      if (err instanceof PromoBannerError || err instanceof ComboImageError) {
        console.error('[promo-banner] generation failed:', err.code, err.message);
        if (err.code === 'NOT_CONFIGURED') {
          return createErrorResponse(ERROR_CODES.AI_NOT_CONFIGURED, err.message, 503);
        }
        return createErrorResponse(
          ERROR_CODES.AI_GENERATION_FAILED,
          'The AI could not create a banner right now. Try again.',
          502
        );
      }
      throw err;
    }

    const uploaded = await uploadImage(generated.data, {
      folder: `digital-menu/${userId}`,
      preset: 'promotion',
      mimeType: generated.mimeType,
    });

    const image = await prisma.aiImage.create({
      data: {
        menuId,
        kind: 'BANNER',
        prompt: input.instruction,
        parentId: parent?.id,
        url: uploaded.url,
        publicId: uploaded.publicId,
      },
    });
    return createSuccessResponse({ url: uploaded.url, image });
  } catch (error) {
    return handleApiError(error);
  }
}
