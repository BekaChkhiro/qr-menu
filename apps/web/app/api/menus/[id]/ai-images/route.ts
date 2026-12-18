import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth/auth';
import { prisma } from '@/lib/db';
import { createErrorResponse, createSuccessResponse, ERROR_CODES, handleApiError } from '@/lib/api';
import { aiGallerySchema } from '@/lib/validations/ai-image';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    if (!session?.user?.id)
      return createErrorResponse(ERROR_CODES.UNAUTHORIZED, 'Sign in first', 401);
    const { id: menuId } = await params;
    const menu = await prisma.menu.findFirst({
      where: { id: menuId, userId: session.user.id },
      select: { id: true },
    });
    if (!menu) return createErrorResponse(ERROR_CODES.MENU_NOT_FOUND, 'Menu not found', 404);
    const { kind, cursor } = aiGallerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams)
    );
    // Validate the cursor in the same scope; never page using another owner's image.
    const anchor = cursor
      ? await prisma.aiImage.findFirst({ where: { id: cursor, menuId, kind } })
      : null;
    if (cursor && !anchor)
      return createErrorResponse(ERROR_CODES.NOT_FOUND, 'Image not found', 404);
    const images = await prisma.aiImage.findMany({
      where: {
        menuId,
        kind,
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: anchor.createdAt } },
                { createdAt: anchor.createdAt, id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
      select: { id: true, url: true, prompt: true, parentId: true, createdAt: true, kind: true },
    });
    return createSuccessResponse({
      images: images.slice(0, 24),
      nextCursor: images.length > 24 ? images[23].id : null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
