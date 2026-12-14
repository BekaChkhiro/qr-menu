import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { auth } from '@/lib/auth/auth';
import { prisma } from '@/lib/db';
import {
  handleApiError,
  createSuccessResponse,
  createErrorResponse,
  ERROR_CODES,
} from '@/lib/api';
import { PLAN_LIMITS, canCreateMenu } from '@/lib/auth/permissions';
import { logActivity } from '@/lib/activity/log';
import { generateUniqueMenuSlug, menuSlugBase } from '@/lib/menu-slug';
import { createImportedMenuSchema } from '@/lib/validations/menu-import';

/**
 * POST /api/menus/import/create — T3.6.
 * Creates a DRAFT menu from the (possibly edited) AI import sample, with its
 * categories and products, in one transaction. Returns `{ id }`.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return createErrorResponse(ERROR_CODES.UNAUTHORIZED, 'You must be logged in', 401);
    }
    const userId = session.user.id;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { _count: { select: { menus: true } } },
    });
    if (!user) {
      return createErrorResponse(ERROR_CODES.USER_NOT_FOUND, 'User not found', 404);
    }
    if (!canCreateMenu(user)) {
      return createErrorResponse(
        ERROR_CODES.PLAN_LIMIT_REACHED,
        'You have reached the maximum number of menus for your plan. Please upgrade to create more menus.',
        403
      );
    }

    const body = await request.json().catch(() => null);
    const data = createImportedMenuSchema.parse(body);

    const limits = PLAN_LIMITS[user.plan];
    const productCount = data.categories.reduce((sum, c) => sum + c.products.length, 0);
    if (data.categories.length > limits.maxCategories || productCount > limits.maxProducts) {
      return createErrorResponse(
        ERROR_CODES.PLAN_LIMIT_REACHED,
        'This sample has more categories or products than your plan allows.',
        403
      );
    }

    const slug = await generateUniqueMenuSlug(menuSlugBase(data.name));

    const menu = await prisma.$transaction(async (tx) => {
      const created = await tx.menu.create({
        data: { name: data.name, nameKa: data.name, slug, userId, status: 'DRAFT' },
        select: { id: true, name: true },
      });
      for (const [catIndex, cat] of data.categories.entries()) {
        const category = await tx.category.create({
          data: {
            menuId: created.id,
            nameKa: cat.nameKa,
            nameEn: cat.nameEn,
            nameRu: cat.nameRu,
            sortOrder: catIndex,
          },
          select: { id: true },
        });
        if (cat.products.length === 0) continue;
        await tx.product.createMany({
          data: cat.products.map((p, prodIndex) => ({
            categoryId: category.id,
            nameKa: p.nameKa,
            nameEn: p.nameEn,
            nameRu: p.nameRu,
            descriptionKa: p.descriptionKa,
            price: new Prisma.Decimal(p.price ?? 0),
            sortOrder: prodIndex,
          })),
        });
      }
      return created;
    });

    await logActivity({
      userId,
      menuId: menu.id,
      type: 'MENU_CREATED',
      payload: { menuName: menu.name, source: 'ai-import' },
    });

    return createSuccessResponse({ id: menu.id }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
