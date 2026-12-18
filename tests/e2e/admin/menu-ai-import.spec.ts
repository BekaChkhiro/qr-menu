// T3.6 — AI onboarding on /admin/menus/new.
// Run: DATABASE_URL=<own db> PLAYWRIGHT_BASE_URL=http://localhost:<port> \
//      pnpm exec playwright test tests/e2e/admin/menu-ai-import.spec.ts --project=desktop
//
// Gemini is never called: /api/menus/import/preview is the external AI
// boundary and is answered with page.route. The create step is real — it hits
// /api/menus/import/create against the test DB and lands in the editor.
//
// Additive seeds (random emails), cleaned up by id — no resetDb.

import { expect, test, type Page } from '@playwright/test';

import { loginAs } from '../fixtures/auth';
import { prismaTest, seedUser } from '../fixtures/seed';

const SAMPLE = {
  menuName: 'Café Linville',
  currency: '₾',
  categories: [
    {
      nameKa: 'ცხელი კერძები',
      nameEn: 'Hot dishes',
      products: [
        { nameKa: 'ხაჭაპური აჭარული', nameEn: 'Adjarian khachapuri', price: 18 },
        { nameKa: 'ხინკალი', price: 1.2 },
        { nameKa: 'ჩაქაფული', price: 25 },
      ],
    },
    {
      nameKa: 'სალათები',
      products: [{ nameKa: 'ბადრიჯანი ნიგვზით', descriptionKa: 'ნიგვზის პასტით', price: 14 }],
    },
    {
      nameKa: 'სასმელები',
      products: [
        { nameKa: 'თარხუნის ლიმონათი', price: 6.5 },
        { nameKa: 'ჩურჩხელა', price: null },
      ],
    },
  ],
};

test.describe('new menu — AI import (T3.6)', () => {
  const userIds: string[] = [];

  test.beforeEach(async ({ context }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop flow only');
    await context.clearCookies();
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', domain: 'localhost', path: '/' }]);
  });

  test.afterAll(async () => {
    if (userIds.length) await prismaTest.user.deleteMany({ where: { id: { in: userIds } } });
  });

  async function openNewMenu(page: Page) {
    const email = `menu-ai-import-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
    const user = await seedUser({ plan: 'FREE', name: 'Nino Kapanadze', email });
    userIds.push(user.id);
    await loginAs(page, email);
    await page.goto('/admin/menus/new');
    await expect(page.getByTestId('new-menu-choose')).toBeVisible();
    return user;
  }

  test('blank path still shows the original menu form', async ({ page }) => {
    await openNewMenu(page);
    await page.getByTestId('new-menu-choice-blank').click();
    await expect(page.getByTestId('new-menu-choose')).toHaveCount(0);
    await expect(page.locator('form input[name="name"]')).toBeVisible();
    await expect(page.locator('form input[name="slug"]')).toBeVisible();
    await page.getByTestId('new-menu-back').click();
    await expect(page.getByTestId('new-menu-choose')).toBeVisible();
  });

  test('AI path: link → mocked sample → edit → create lands in the editor', async ({ page }) => {
    const user = await openNewMenu(page);

    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByTestId('new-menu-choose')).toHaveScreenshot('new-menu-choose.png');

    let previewBody: unknown = null;
    await page.route('**/api/menus/import/preview', async (route) => {
      previewBody = route.request().postDataJSON();
      await route.fulfill({ status: 200, json: { success: true, data: SAMPLE } });
    });

    await page.getByTestId('new-menu-choice-ai').click();
    await expect(page.getByTestId('menu-ai-import')).toBeVisible();
    await page.getByTestId('menu-ai-import-tab-link').click();
    const analyze = page.getByTestId('menu-ai-import-analyze');
    await expect(analyze).toBeDisabled();
    await page.getByTestId('menu-ai-import-url').fill('cafelinville.ge/menu');
    await page.getByTestId('menu-ai-import-instruction').fill('Focus on drinks');
    await analyze.click();

    await expect(page.getByTestId('menu-ai-import-preview')).toBeVisible();
    expect(previewBody).toEqual({ url: 'cafelinville.ge/menu', instruction: 'Focus on drinks' });
    await expect(page.getByTestId('menu-ai-import-category')).toHaveCount(3);
    await expect(page.getByTestId('menu-ai-import-product')).toHaveCount(6);
    await expect(page.getByTestId('menu-ai-import-name')).toHaveValue('Café Linville');

    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByTestId('menu-ai-import-preview')).toHaveScreenshot('menu-ai-import-preview.png');

    // Edit one product (name + price), delete another, rename the menu.
    const first = page.getByTestId('menu-ai-import-product').first();
    await first.getByTestId('menu-ai-import-product-name').fill('ხაჭაპური აჭარული დიდი');
    await first.getByTestId('menu-ai-import-product-price').fill('21.50');
    await page.getByTestId('menu-ai-import-product').nth(2).getByTestId('menu-ai-import-product-delete').click();
    await expect(page.getByTestId('menu-ai-import-product')).toHaveCount(5);
    await page.getByTestId('menu-ai-import-name').fill('Café Linville — AI');

    await page.getByTestId('menu-ai-import-create').click();
    await page.waitForURL(/\/admin\/menus\/(?!new)[^/?]+/, { timeout: 15_000 });

    const menu = await prismaTest.menu.findFirstOrThrow({
      where: { userId: user.id },
      include: {
        categories: {
          orderBy: { sortOrder: 'asc' },
          include: { products: { orderBy: { sortOrder: 'asc' } } },
        },
      },
    });
    expect(page.url()).toContain(`/admin/menus/${menu.id}`);
    expect(menu.status).toBe('DRAFT');
    expect(menu.nameKa).toBe('Café Linville — AI');
    const owned = menu.categories.filter((c) => !c.isSystemOffers);
    expect(owned.map((c) => c.nameKa)).toEqual(['ცხელი კერძები', 'სალათები', 'სასმელები']);
    expect(owned[0].products.map((p) => [p.nameKa, Number(p.price)])).toEqual([
      ['ხაჭაპური აჭარული დიდი', 21.5],
      ['ხინკალი', 1.2],
    ]);
    expect(Number(owned[2].products[1].price)).toBe(0); // null price → 0

    const rows = page.getByTestId('category-row');
    await expect(rows).toHaveCount(3, { timeout: 15_000 });
    await expect(rows.first()).toContainText('ცხელი კერძები');
  });

  test('AI path: a rate-limited preview shows a clear error', async ({ page }) => {
    await openNewMenu(page);
    await page.route('**/api/menus/import/preview', (route) =>
      route.fulfill({
        status: 429,
        json: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many' } },
      })
    );
    await page.getByTestId('new-menu-choice-ai').click();
    await page.getByTestId('menu-ai-import-tab-link').click();
    await page.getByTestId('menu-ai-import-url').fill('https://cafelinville.ge/menu');
    await page.getByTestId('menu-ai-import-analyze').click();
    await expect(page.getByTestId('menu-ai-import-error')).toHaveText(
      'Too many AI attempts. Try again in an hour.'
    );
  });

  test('AI path: an unsupported file is refused in the browser', async ({ page }) => {
    await openNewMenu(page);
    await page.getByTestId('new-menu-choice-ai').click();
    await page.getByTestId('menu-ai-import-input').setInputFiles({
      name: 'menu.gif',
      mimeType: 'image/gif',
      buffer: Buffer.from('GIF89a'),
    });
    await expect(page.getByTestId('menu-ai-import-error')).toHaveText(
      'This file type is not supported. Use JPG, PNG, WEBP, HEIC photos or one PDF.'
    );
    await expect(page.getByTestId('menu-ai-import-analyze')).toBeDisabled();
  });
});
