// T3.5 — AI banner button in the promotion drawer (Appearance tab).
// Run: DATABASE_URL=<own db> PLAYWRIGHT_BASE_URL=http://localhost:<port> \
//      pnpm exec playwright test tests/e2e/admin/promotion-ai-banner.spec.ts --project=desktop
//
// Gemini is never called here: the dev server for this spec runs WITHOUT
// GEMINI_API_KEY, so the PRO click exercises the real route down to its 503
// AI_NOT_CONFIGURED answer and the drawer's toast.
//
// Additive seeds (random emails), cleaned up by id — no resetDb.

import { expect, test, type Page } from '@playwright/test';

import { loginAs } from '../fixtures/auth';
import { prismaTest, seedMenu, seedUser } from '../fixtures/seed';

test.describe('promotion drawer — AI banner (T3.5)', () => {
  const userIds: string[] = [];

  test.beforeEach(async ({ context }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Desktop drawer only');
    await context.clearCookies();
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', domain: 'localhost', path: '/' }]);
  });

  test.afterAll(async () => {
    if (userIds.length) await prismaTest.user.deleteMany({ where: { id: { in: userIds } } });
  });

  async function seedAndOpenDrawer(page: Page, plan: 'STARTER' | 'PRO') {
    const email = `promo-ai-${plan.toLowerCase()}-${Date.now()}@test.local`;
    const user = await seedUser({ plan, name: 'Nino Kapanadze', email });
    userIds.push(user.id);
    const menu = await seedMenu({
      userId: user.id,
      status: 'PUBLISHED',
      categoryCount: 1,
      productCount: 2,
      name: 'Café Linville — Promo',
    });

    await loginAs(page, email);
    await page.goto(`/admin/menus/${menu.id}?tab=promotions`);
    await expect(page.getByTestId('editor-promotions-tab')).toBeVisible();
    await page.getByTestId('editor-promotions-new').click();
    await expect(page.getByTestId('promotion-drawer')).toBeVisible();
    return { menu };
  }

  test('STARTER: locked with an upgrade hint; API answers 403', async ({ page }) => {
    const { menu } = await seedAndOpenDrawer(page, 'STARTER');
    await page.getByTestId('promotion-drawer-tab-appearance').click();

    await expect(page.getByTestId('promotion-ai-banner-locked')).toBeVisible();
    await expect(page.getByTestId('promotion-ai-banner-upgrade')).toHaveAttribute(
      'href',
      '/admin/settings/billing'
    );
    await expect(page.getByTestId('promotion-ai-banner-button')).toHaveCount(0);

    const res = await page.request.post(`/api/menus/${menu.id}/promotions/banner-image`, {
      data: { titleKa: 'საღამოს ფასდაკლება', type: 'BANNER' },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe('FEATURE_NOT_AVAILABLE');
  });

  test('PRO: disabled until a title exists, 503 toast without a Gemini key', async ({ page }) => {
    const { menu } = await seedAndOpenDrawer(page, 'PRO');

    await page.getByTestId('promotion-drawer-tab-appearance').click();
    const button = page.getByTestId('promotion-ai-banner-button');
    await expect(button).toBeVisible();
    await expect(button).toHaveText('Create AI banner');
    await expect(button).toBeDisabled();
    await expect(page.getByTestId('promotion-ai-banner-hint')).toHaveText(
      'Enter the promotion title first (Georgian) to create an AI banner'
    );

    // A new, unsaved promotion: the button works from the current form values.
    await page.getByTestId('promotion-drawer-tab-details').click();
    await page.getByTestId('promotion-title-input').fill('საღამოს ფასდაკლება');
    await page.getByTestId('promotion-drawer-tab-appearance').click();
    await expect(button).toBeEnabled();

    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByTestId('promotion-drawer-banner-upload')).toHaveScreenshot(
      'promotion-ai-banner-pro.png',
      { animations: 'disabled', maxDiffPixelRatio: 0.02 }
    );

    // Zod at the API: an empty title is rejected before anything else runs.
    const bad = await page.request.post(`/api/menus/${menu.id}/promotions/banner-image`, {
      data: { titleKa: '', type: 'BANNER' },
    });
    expect(bad.status()).toBe(400);

    await button.click();
    await expect(page.getByText('The AI banner service is not enabled yet')).toBeVisible({
      timeout: 15_000,
    });
    await expect(button).toBeEnabled();
    await expect(page.getByTestId('promotion-image-url')).toHaveValue('');
  });
});
