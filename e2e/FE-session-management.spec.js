const { test, expect } = require('@playwright/test');

const base = process.env.E2E_BASE_URL;
const email = process.env.SESSION_TEST_EMAIL;
const password = process.env.SESSION_TEST_PASSWORD;

async function login(context, identifier, secret, { clock = false } = {}) {
  const origin = new URL(base).origin;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) {
    throw new Error('Session management acceptance only runs against loopback.');
  }
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  const page = await context.newPage();
  if (clock) await page.clock.install();
  await page.goto(`${origin}/login`);
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill(identifier);
  await page.locator('input[autocomplete="current-password"]').fill(secret);
  const response = page.waitForResponse(value => value.url().endsWith('/api/auth/session/login') && value.request().method() === 'POST');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const result = await response;
  expect(result.status()).toBe(200);
  const credential = (await result.json()).data;
  await page.waitForURL('**/map');
  return { page, credential };
}

test('active frontend refreshes near token expiry without leaving the session page', async ({ browser }) => {
  test.skip(!base || !email || !password, 'Requires synthetic SUPER_ADMIN credentials and Docker local.');
  const context = await browser.newContext();
  try {
    const { page } = await login(context, email, password, { clock: true });
    await page.goto(`${base}/admin/sessions`);
    await expect(page.getByRole('heading', { name: 'Quản lý phiên đăng nhập' })).toBeVisible();
    const previousCookie = (await context.cookies()).find(cookie => cookie.name === 'tmt_refresh')?.value;
    const refreshed = page.waitForResponse(response => response.url().endsWith('/api/auth/session/refresh') && response.request().method() === 'POST');
    await page.clock.fastForward(14 * 60 * 1000 + 40 * 1000);
    await page.getByRole('button', { name: 'Làm mới', exact: true }).click();
    const response = await refreshed;
    expect(response.status()).toBe(200);
    expect((await response.json()).data.expiresIn).toBe(900);
    await expect(page.getByRole('heading', { name: 'Quản lý phiên đăng nhập' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Đăng xuất', exact: true })).toBeVisible();
    expect((await context.cookies()).find(cookie => cookie.name === 'tmt_refresh')?.value).not.toBe(previousCookie);
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
    await expect.poll(async () => (await context.cookies()).some(cookie => cookie.name === 'tmt_refresh')).toBe(false);
  } finally {
    await context.close();
  }
});

test('super admin revokes another session then all own sessions through the real UI', async ({ browser }) => {
  test.skip(!base || !email || !password, 'Requires dedicated synthetic SUPER_ADMIN credentials and Docker local.');
  const manager = await browser.newContext();
  const target = await browser.newContext();
  try {
    const { page } = await login(manager, email, password);
    const { credential } = await login(target, email, password);
    const secondTab = await manager.newPage();
    await secondTab.goto(`${base}/map`);
    await expect(secondTab.getByRole('button', { name: 'Đăng xuất', exact: true })).toBeVisible();
    let revocations = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && /\/auth-sessions\/.*\/revoke/.test(request.url())) revocations++;
    });
    await page.goto(`${base}/admin/sessions`);
    await expect(page.getByRole('heading', { name: 'Quản lý phiên đăng nhập' })).toBeVisible();
    await page.getByPlaceholder('Tên hoặc email tài khoản').fill(email);
    const rows = page.locator('tbody tr').filter({ hasText: email });
    await expect(rows).toHaveCount(2);
    await expect(page.getByText('Phiên hiện tại', { exact: true })).toHaveCount(1);
    const otherRow = rows.filter({ hasNotText: 'Phiên hiện tại' });
    await expect(otherRow.getByRole('button', { name: 'Thu hồi phiên', exact: true })).toBeEnabled();
    await otherRow.getByRole('button', { name: 'Thu hồi phiên', exact: true }).click();
    await page.getByRole('button', { name: 'Hủy', exact: true }).click();
    expect(revocations).toBe(0);
    await otherRow.getByRole('button', { name: 'Thu hồi phiên', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận thu hồi', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Đã thu hồi phiên đã chọn' })).toBeVisible();
    await expect(rows).toHaveCount(1);
    expect(revocations).toBe(1);
    const denied = await target.request.get(`${base}/api/auth/me`, {
      headers: { Authorization: `Bearer ${credential.accessToken}` },
    });
    expect(denied.status()).toBe(401);
    const refresh = await target.request.post(`${base}/api/auth/session/refresh`, {
      headers: { Origin: new URL(base).origin, 'X-TMT-Session': '1' },
      data: { sessionId: credential.sessionId },
    });
    expect(refresh.status()).toBe(401);
    await rows.getByRole('button', { name: 'Đăng xuất tất cả', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Bao gồm phiên bạn đang sử dụng' })).toBeVisible();
    await page.getByRole('button', { name: 'Xác nhận thu hồi', exact: true }).click();
    await page.waitForURL('**/login');
    await secondTab.waitForURL('**/login');
    await expect.poll(async () => (await manager.cookies()).some(cookie => cookie.name === 'tmt_refresh')).toBe(false);
  } finally {
    await manager.close();
    await target.close();
  }
});

test('ADMIN cannot see or enter session management or call its API', async ({ browser }) => {
  const identifier = process.env.SESSION_TEST_ADMIN_EMAIL;
  const secret = process.env.SESSION_TEST_ADMIN_PASSWORD;
  test.skip(!base || !identifier || !secret, 'Requires a separate synthetic ADMIN account.');
  const context = await browser.newContext();
  try {
    const { page, credential } = await login(context, identifier, secret);
    await page.goto(`${base}/admin/sessions`);
    await page.waitForURL(`${base}/admin`);
    await expect(page.getByRole('link', { name: 'Quản lý phiên', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Quản lý phiên đăng nhập' })).toHaveCount(0);
    const denied = await context.request.get(`${base}/api/admin/auth-sessions`, {
      headers: { Authorization: `Bearer ${credential.accessToken}` },
    });
    expect(denied.status()).toBe(403);
  } finally {
    await context.close();
  }
});
