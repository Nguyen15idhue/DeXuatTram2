const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('recovery reconciles uncertain confirmation after reload without replaying it', async ({ page }) => {
  const calls = [];
  let state = { enabled: true, recoveryId: 'a'.repeat(32), generation: 1, stage: 'CODE',
    expiresAt: '2099-01-01T00:00:00Z', resendAt: '2020-01-01T00:00:00Z' };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/auth/session/recovery/')) return route.fulfill({ json: { success: false } });
    const action = path.split('/').pop();
    calls.push({ action, headers: request.headers(), body: request.postDataJSON() });
    if (action === 'state') return route.fulfill({ json: { success: true, data: request.postDataJSON().recoveryId ? state : { enabled: true } } });
    if (action === 'verify') state = { ...state, stage: 'VERIFIED', verifiedUserId: 7 };
    if (action === 'confirm') {
      state = { ...state, stage: 'CONSUMED', verifiedUserId: 7 };
      return route.abort();
    }
    return route.fulfill({ json: { success: true, data: state } });
  });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Quên mật khẩu?' }).click();
  await page.getByLabel('Email hoặc số điện thoại').fill('fake@example.test');
  await page.getByRole('button', { name: 'Gửi mã khôi phục' }).click();
  await expect(page.getByText('Yêu cầu đã được ghi nhận.', { exact: false })).toBeVisible();
  await page.reload();
  await page.getByLabel('Mã khôi phục').fill('123456');
  await page.getByRole('button', { name: 'Xác minh mã' }).click();
  await page.getByLabel('Mật khẩu mới', { exact: true }).fill('new-password');
  await page.getByLabel('Xác nhận mật khẩu mới').fill('new-password');
  await page.getByRole('button', { name: 'Đặt mật khẩu mới' }).click();
  await expect(page.getByText('Chưa xác định được kết quả thao tác.', { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Đã đổi mật khẩu.', { exact: false })).toBeVisible();
  expect(calls.filter(call => call.action === 'confirm')).toHaveLength(1);
  expect(calls.every(call => !call.headers.authorization && call.headers['x-tmt-session'] === '1')).toBeTruthy();
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  for (const secret of ['fake@example.test', '123456', 'new-password']) expect(storage).not.toContain(secret);
});

test('disabled capability hides login link and direct page explains unavailability', async ({ page }) => {
  await page.route('**/api/auth/session/recovery/state', route =>
    route.fulfill({ json: { success: true, data: { enabled: false } } }));
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Quên mật khẩu?' })).toHaveCount(0);
  await page.goto('/forgot-password');
  await expect(page.getByText('Tính năng khôi phục hiện chưa khả dụng.', { exact: false })).toBeVisible();
});

test('login reports capability failure and allows retry without submitting credentials', async ({ page }) => {
  let online = false;
  await page.route('**/api/auth/session/recovery/state', route => online
    ? route.fulfill({ json: { success: true, data: { enabled: true } } })
    : route.abort());
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Thử kiểm tra khôi phục' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
  online = true;
  await page.getByRole('button', { name: 'Thử kiểm tra khôi phục' }).click();
  await expect(page.getByRole('link', { name: 'Quên mật khẩu?' })).toBeVisible();
});

test('capability errors can be retried and invalid stored metadata can be discarded', async ({ page }) => {
  let online = false;
  await page.route('**/api/auth/session/recovery/state', route => online
    ? route.fulfill({ json: { success: true, data: { enabled: true } } })
    : route.abort());
  await page.goto('/forgot-password');
  await expect(page.getByRole('button', { name: 'Thử kiểm tra lại' })).toBeVisible();
  await expect(page.getByText('Tính năng khôi phục hiện chưa khả dụng.', { exact: false })).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('tmt.password-recovery.state', '{bad'));
  online = true;
  await page.getByRole('button', { name: 'Thử kiểm tra lại' }).click();
  await expect(page.getByRole('button', { name: 'Bỏ trạng thái không hợp lệ' })).toBeVisible();
  await expect(page.getByLabel('Email hoặc số điện thoại')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bỏ trạng thái không hợp lệ' }).click();
  await expect(page.getByLabel('Email hoặc số điện thoại')).toBeVisible();
});

test('tabs share the current generation and recovery does not sign out a different account', async ({ context }) => {
  const first = await context.newPage();
  const second = await context.newPage();
  let state = { enabled: true, recoveryId: 'b'.repeat(32), generation: 1, stage: 'CODE',
    expiresAt: '2099-01-01T00:00:00Z', resendAt: '2020-01-01T00:00:00Z' };
  const calls = [];
  await context.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: { success: true, data: { user: { id: 2, role: 'CTV' } } } });
    if (!path.startsWith('/api/auth/session/recovery/')) return route.fulfill({ json: { success: false } });
    const action = path.split('/').pop();
    calls.push({ action, body: request.postDataJSON() });
    if (action === 'state') return route.fulfill({ json: { success: true, data: request.postDataJSON().recoveryId ? state : { enabled: true } } });
    if (action === 'resend') state = { ...state, generation: 2 };
    if (action === 'verify') state = { ...state, stage: 'VERIFIED', verifiedUserId: 7 };
    if (action === 'confirm') state = { ...state, stage: 'CONSUMED', verifiedUserId: 7 };
    return route.fulfill({ json: { success: true, data: state } });
  });
  await first.goto('/forgot-password');
  await first.evaluate(() => localStorage.setItem('token', 'other-account-token'));
  await first.getByLabel('Email hoặc số điện thoại').fill('fake@example.test');
  await first.getByRole('button', { name: 'Gửi mã khôi phục' }).click();
  await second.goto('/forgot-password');
  await expect(second.getByLabel('Mã khôi phục')).toBeVisible();
  await first.getByRole('button', { name: 'Gửi lại mã' }).click();
  await expect.poll(async () => second.evaluate(() => JSON.parse(localStorage.getItem('tmt.password-recovery.state')).generation)).toBe(2);
  await second.getByLabel('Mã khôi phục').fill('123456');
  await second.getByRole('button', { name: 'Xác minh mã' }).click();
  await second.getByLabel('Mật khẩu mới', { exact: true }).fill('new-password');
  await second.getByLabel('Xác nhận mật khẩu mới').fill('new-password');
  await second.getByRole('button', { name: 'Đặt mật khẩu mới' }).click();
  await expect(second.getByText('Đã đổi mật khẩu.', { exact: false })).toBeVisible();
  expect(calls.find(call => call.action === 'verify').body.generation).toBe(2);
  expect(await second.evaluate(() => localStorage.getItem('token'))).toBe('other-account-token');
});
