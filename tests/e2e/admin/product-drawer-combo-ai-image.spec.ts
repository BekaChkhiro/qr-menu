// T3.4 — AI combo photo button in the product drawer.
// Run: DATABASE_URL=<own db> PLAYWRIGHT_BASE_URL=http://localhost:<port> \
//      pnpm exec playwright test tests/e2e/admin/product-drawer-combo-ai-image.spec.ts --project=desktop
//
// Gemini is never called here: the dev server for this spec runs WITHOUT
// GEMINI_API_KEY, so the PRO click exercises the real route down to its 503
// AI_NOT_CONFIGURED answer and the drawer's toast.
//
// Additive seeds (random emails), cleaned up by id — no resetDb.

import { expect, test, type Page } from '@playwright/test';

import { loginAs } from '../fixtures/auth';
import { prismaTest, seedMenu, seedUser } from '../fixtures/seed';

const PHOTO = 'https://res.cloudinary.com/demo/image/upload/sample.jpg';

test.describe('product drawer — AI combo photo (T3.4)', () => {
  const userIds: string[] = [];

  test.beforeEach(async ({ context }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop drawer only');
    await context.clearCookies();
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', domain: 'localhost', path: '/' }]);
  });

  test.afterAll(async () => {
    if (userIds.length) await prismaTest.user.deleteMany({ where: { id: { in: userIds } } });
  });

  async function seedAndOpenCombo(page: Page, plan: 'STARTER' | 'PRO') {
    const email = `combo-ai-${plan.toLowerCase()}-${Date.now()}@test.local`;
    const user = await seedUser({ plan, name: 'Nino Kapanadze', email });
    userIds.push(user.id);
    const menu = await seedMenu({
      userId: user.id,
      status: 'PUBLISHED',
      categoryCount: 1,
      productCount: 4,
      name: 'Café Linville — Combo',
    });
    const products = await prismaTest.product.findMany({
      where: { category: { menuId: menu.id } },
      orderBy: { sortOrder: 'asc' },
    });
    // products[0] is the one edited; [1] and [2] have photos, [3] has none.
    await prismaTest.product.updateMany({
      where: { id: { in: [products[1].id, products[2].id] } },
      data: { imageUrl: PHOTO },
    });

    await loginAs(page, email);
    await page.goto(`/admin/menus/${menu.id}?tab=content`);
    const firstRow = page.getByTestId('category-row').first();
    await firstRow.getByTestId('category-row-toggle').click();
    await page.getByTestId('product-row').first().getByTestId('product-action-edit').click();
    await expect(page.getByTestId('product-drawer')).toBeVisible();
    await page.getByTestId('product-kind-combo').click();
    await expect(page.getByTestId('product-basics-combo')).toBeVisible();
    return { menu, products };
  }

  test('STARTER: locked with an upgrade hint; API answers 403', async ({ page }) => {
    const { menu, products } = await seedAndOpenCombo(page, 'STARTER');

    await expect(page.getByTestId('product-combo-ai-image-locked')).toBeVisible();
    await expect(page.getByTestId('product-combo-ai-image-upgrade')).toHaveAttribute(
      'href',
      '/admin/settings/billing'
    );
    await expect(page.getByTestId('product-combo-ai-image-button')).toHaveCount(0);

    const res = await page.request.post(`/api/menus/${menu.id}/products/combo-image`, {
      data: { componentIds: [products[1].id, products[2].id] },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe('FEATURE_NOT_AVAILABLE');
  });

  test('PRO: needs 2 dishes, flags dishes without photo, 503 toast without a Gemini key', async ({
    page,
  }) => {
    const { products } = await seedAndOpenCombo(page, 'PRO');
    const button = page.getByTestId('product-combo-ai-image-button');

    await expect(button).toBeVisible();
    await expect(button).toHaveText('Create AI photo');
    await expect(button).toBeDisabled();
    await expect(page.getByTestId('product-combo-ai-image-hint')).toHaveText(
      'Pick at least 2 dishes for an AI photo'
    );

    // The edited product is excluded; pick the two others (both have photos).
    await page.getByTestId(`product-combo-component-${products[1].id}`).click();
    await page.getByTestId(`product-combo-component-${products[2].id}`).click();
    await expect(button).toBeEnabled();
    await expect(page.getByTestId('product-combo-ai-image-missing')).toHaveCount(0);

    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByTestId('product-basics-combo')).toHaveScreenshot(
      'combo-ai-image-pro.png',
      { animations: 'disabled' }
    );

    await page.getByTestId(`product-combo-component-${products[3].id}`).click();
    await expect(page.getByTestId('product-combo-ai-image-missing')).toHaveText('1 dish has no photo');

    await button.click();
    await expect(page.getByText('The AI photo service is not enabled yet')).toBeVisible({
      timeout: 15_000,
    });
    await expect(button).toBeEnabled();
  });
});
