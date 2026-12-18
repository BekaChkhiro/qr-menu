import { test, expect } from '@playwright/test';
import { loginAs } from '../fixtures/auth';
import { prismaTest, seedMenu, seedUser } from '../fixtures/seed';

// Real API and an isolated local database. No Gemini key: failures must retain
// the existing versions and instructions, and reuse must never generate again.
test.describe('AI photo studio', () => {
  const users: string[] = [];
  test.beforeEach(async ({ context }, info) => {
    test.skip(info.project.name !== 'desktop');
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: 'en', domain: 'localhost', path: '/' },
    ]);
  });
  test.afterAll(async () => {
    await prismaTest.user.deleteMany({ where: { id: { in: users } } });
  });

  test('gallery pagination, edit failure, reuse and persistence after reload', async ({ page }) => {
    const user = await seedUser({ email: `studio-${Date.now()}@test.local`, plan: 'PRO' });
    users.push(user.id);
    const menu = await seedMenu({
      userId: user.id,
      name: 'Café Linville',
      categoryCount: 1,
      productCount: 1,
    });
    const photo = 'https://res.cloudinary.com/demo/image/upload/sample.jpg';
    for (let i = 0; i < 26; i++) {
      await prismaTest.aiImage.create({
        data: {
          menuId: menu.id,
          kind: 'BANNER',
          prompt: `Warm table ${i}`,
          url: `${photo}?v=${i}`,
          publicId: `fixture-${i}`,
        },
      });
    }
    await loginAs(page, user.email);
    await page.goto(`/admin/menus/${menu.id}?tab=promotions`);
    await page.getByTestId('editor-promotions-new').click();
    await page.getByTestId('promotion-drawer-tab-appearance').click();
    await expect(page.getByTestId('ai-image-version')).toHaveCount(24);
    await page.getByRole('button', { name: 'Load more', exact: true }).click();
    await expect(page.getByTestId('ai-image-version')).toHaveCount(26);
    await page.getByTestId('ai-image-version').last().click();
    const selectedUrl = await page
      .getByTestId('ai-image-selected')
      .locator('img')
      .getAttribute('src');
    await expect(page.getByTestId('promotion-ai-banner-button')).toBeDisabled();
    await page.getByTestId('ai-image-instruction').fill('Change only the plate to white');
    // Editing works without a title: it uses the selected photo itself.
    const request = page.waitForRequest(
      (r) => r.url().endsWith('/promotions/banner-image') && r.method() === 'POST'
    );
    await page.getByTestId('promotion-ai-banner-button').click();
    expect((await request).postDataJSON()).toMatchObject({
      instruction: 'Change only the plate to white',
      parentId: expect.any(String),
    });
    await expect(
      page.getByRole('alert').filter({ hasText: 'The AI banner service is not enabled yet' })
    ).toBeVisible();
    await expect(page.getByTestId('ai-image-instruction')).toHaveValue(
      'Change only the plate to white'
    );
    await expect(page.getByTestId('promotion-ai-banner-button')).toBeEnabled();
    await expect(page.getByTestId('ai-image-version')).toHaveCount(26);
    await page.getByTestId('ai-image-use').click();
    await expect(page.getByTestId('promotion-image-url')).toHaveValue(selectedUrl!);
    await page.getByRole('button', { name: 'New image', exact: true }).click();
    await expect(page.getByTestId('promotion-ai-banner-button')).toBeDisabled();
    // Reopen the unsaved draft: the menu gallery is durable, not local storage.
    await page.reload();
    await page.getByTestId('editor-promotions-new').click();
    await page.getByTestId('promotion-drawer-tab-appearance').click();
    await expect(page.getByTestId('ai-image-version')).toHaveCount(24);
    await page.getByTestId('promotion-ai-banner').scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot('ai-image-studio-gallery.png', { fullPage: false });
    const gallery = await page.request.get(`/api/menus/${menu.id}/ai-images?kind=BANNER`);
    expect(gallery.status()).toBe(200);
    expect((await gallery.json()).data.images).toHaveLength(24);
    // Editing must not write a new record when generation failed.
    expect(await prismaTest.aiImage.count({ where: { menuId: menu.id } })).toBe(26);
    const stranger = await seedUser({
      email: `studio-stranger-${Date.now()}@test.local`,
      plan: 'PRO',
    });
    users.push(stranger.id);
    await loginAs(page, stranger.email);
    expect((await page.request.get(`/api/menus/${menu.id}/ai-images?kind=BANNER`)).status()).toBe(
      404
    );
  });
});
