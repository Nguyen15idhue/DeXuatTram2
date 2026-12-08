const { test, expect } = require('@playwright/test');

test('built frontend uses regular sessions with reload and cross-tab logout', async ({ browser }) => {
  const { E2E_BASE_URL: base, SESSION_TEST_EMAIL: email, SESSION_TEST_PASSWORD: password } = process.env;
  test.skip(!base || !email || !password, 'Cần Docker local và tài khoản fixture.');
  const origin = new URL(base).origin;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) {
    throw new Error('Bài kiểm thử triển khai chỉ chạy với Docker local.');
  }
  const context = await browser.newContext();
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  const requests = [];
  context.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/')) {
      requests.push({ url: request.url(), authorization: request.headers().authorization });
    }
  });
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/login`);
    await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeVisible();
    await page.getByPlaceholder('email@example.com hoặc 0912345678').fill(email);
    await page.locator('input[autocomplete="current-password"]').fill(password);
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.waitForURL('**/map');
    await expect(page.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
    const cookie = (await context.cookies()).find(value => value.name === 'tmt_refresh');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api/auth/session' });
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    expect(requests.some(value => value.url.endsWith('/api/auth/session/login'))).toBe(true);
    expect(requests.some(value => value.url.endsWith('/api/auth/login'))).toBe(false);
    expect(requests.some(value => value.url.includes('/api/auth/me') && value.authorization?.startsWith('Bearer '))).toBe(true);
    expect(requests.some(value => new URL(value.url).searchParams.has('token'))).toBe(false);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
    const second = await context.newPage();
    await second.goto(`${origin}/map`);
    await expect(second.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
    await page.goto(`${origin}/admin/proposals`);
    await expect(page.getByRole('button', { name: 'Đăng xuất' })).toBeVisible();
    await expect(page.getByText('Tất cả đề xuất', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await page.waitForURL('**/login');
    await second.waitForURL('**/login');
    await expect.poll(async () => (await context.cookies()).some(value => value.name === 'tmt_refresh')).toBe(false);
  } finally {
    await context.close();
  }
});
