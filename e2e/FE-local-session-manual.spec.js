const { test, expect } = require('@playwright/test');

const email = process.env.SESSION_TEST_EMAIL;
const password = process.env.SESSION_TEST_PASSWORD;

test('real local session survives reload and signs out across tabs', async ({ browser }) => {
  test.skip(!email || !password || !process.env.E2E_BASE_URL, 'Cần môi trường phiên thử cô lập và tài khoản giả.');
  const context = await browser.newContext();
  const base = new URL(process.env.E2E_BASE_URL);
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort()
  );
  try {
    const page = await context.newPage();
    await page.goto(`${base.origin}/login`);
    await expect(page.getByRole('status').filter({ hasText: 'Bản thử local' })).toBeVisible();
    await page.getByPlaceholder('email@example.com hoặc 0912345678').fill(email);
    await page.locator('input[autocomplete="current-password"]').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.waitForURL('**/map');
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    const refresh = (await context.cookies()).find(cookie => cookie.name === 'tmt_refresh');
    expect(refresh).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
    const second = await context.newPage();
    await second.goto(`${base.origin}/map`);
    await expect(second.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await page.waitForURL('**/login');
    await second.waitForURL('**/login');
    expect((await context.cookies()).some(cookie => cookie.name === 'tmt_refresh')).toBe(false);
  } finally {
    await context.close();
  }
});
