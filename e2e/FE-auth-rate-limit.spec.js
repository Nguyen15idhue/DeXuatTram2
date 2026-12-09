const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5196' });

const limited = { status: 429, headers: { 'Retry-After': '60' }, json: {
  success: false, code: 'AUTH_RATE_LIMITED', message: 'Vui lòng chờ',
} };

test('slow login shows processing rather than an uncertainty warning', async ({ page }) => {
  let release;
  let requested;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { requested = resolve; });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) {
      requested();
      await gate;
      return route.fulfill({ status: 400, json: {
        success: false, code: 'INVALID_CREDENTIALS', message: 'Thông tin đăng nhập không đúng',
      } });
    }
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: false } } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await page.locator('input[autocomplete=current-password]').fill('password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await started;
  await expect(page.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
  await expect(page.getByText('Không xác định được trạng thái phiên.', { exact: false })).toHaveCount(0);
  release();
  await expect(page.getByText('Thông tin đăng nhập không đúng')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
});

test('login wait survives reload and another tab without replay', async ({ page, context }) => {
  let calls = 0;
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) { calls++; return route.fulfill(limited); }
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: true } } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await page.locator('input[autocomplete=current-password]').fill('secret-password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  const second = await context.newPage();
  await second.goto('/login');
  await expect(second.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  expect(calls).toBe(1);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('secret-password');
});

test('OTP limits affect only the requested action, cancellation remains available', async ({ page }) => {
  let verifyCalls = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({ status: 403, json: {
      success: false, code: 'OTP_REQUIRED', data: { challengeId: 'b'.repeat(32), generation: 1,
        maskedEmail: 'x***@example.test', expiresAt: new Date(Date.now() + 300000).toISOString(),
        resendAt: new Date(Date.now() - 1000).toISOString() },
    } });
    if (path.endsWith('/otp/verify')) { verifyCalls++; return route.fulfill(limited); }
    if (path.endsWith('/otp/cancel')) return route.fulfill({ json: { success: true } });
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: true } } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await page.locator('input[autocomplete=current-password]').fill('password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByLabel('Mã OTP').fill('123456');
  await page.getByRole('button', { name: 'Xác thực', exact: true }).click();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Gửi lại mã' })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Hủy yêu cầu' }).click();
  await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
  expect(verifyCalls).toBe(1);
});

test('expiry of a wait never replays login automatically', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) {
      calls++;
      return route.fulfill({ status: 429, headers: { 'Retry-After': '2' },
        json: { success: false, code: 'AUTH_RATE_LIMITED', message: 'Chờ' } });
    }
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: true } } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await page.locator('input[autocomplete=current-password]').fill('password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled({ timeout: 5000 });
  expect(calls).toBe(1);
});

test('HTML 429 cancel retains OTP and limits only cancellation', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tmt.local-session.state', JSON.stringify({
    status: 'otp', generation: 'otp', challengeId: 'b'.repeat(32), otpGeneration: 1,
    maskedEmail: 'x***@example.test', expiresAt: new Date(Date.now() + 300000).toISOString(),
    resendAt: new Date(Date.now() - 1000).toISOString(),
  })));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/otp/cancel')) return route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, body: '<html>limit</html>' });
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: true } } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Hủy yêu cầu' }).click();
  await expect(page.getByText(/Dịch vụ tạm thời không khả dụng/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Thử hủy sau/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Xác thực', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('otp');
});

for (const status of [429, 503]) test(`HTML ${status} state errors retain recovery uncertainty and throttle manual reconciliation`, async ({ page }) => {
  const pending = { stage: 'UNCERTAIN', operation: 'verify', revision: 'r', recoveryId: 'd'.repeat(32), generation: 1,
    expiresAt: new Date(Date.now() + 300000).toISOString(), resendAt: new Date().toISOString() };
  await page.addInitScript(value => localStorage.setItem('tmt.password-recovery.state', JSON.stringify(value)), pending);
  let stateCalls = 0;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/recovery/state')) {
      if (!route.request().postDataJSON().recoveryId) return route.fulfill({ json: { success: true, data: { enabled: true } } });
      stateCalls++;
      return route.fulfill({ status, headers: { 'Retry-After': '60' }, body: '<html>unavailable</html>' });
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/forgot-password');
  await expect(page.getByText(/Dịch vụ tạm thời không khả dụng/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Thử kiểm tra sau/ })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.password-recovery.state')))).toEqual(pending);
  await page.reload();
  await expect(page.getByRole('button', { name: /Thử kiểm tra sau/ })).toBeDisabled();
  expect(stateCalls).toBe(1);
});

test('recovery verify wait keeps the challenge and leaves cancel and resend available', async ({ page }) => {
  const metadata = { enabled: true, recoveryId: 'd'.repeat(32), generation: 1, stage: 'CODE',
    expiresAt: new Date(Date.now() + 300000).toISOString(), resendAt: new Date(Date.now() - 1000).toISOString() };
  await page.addInitScript(data => localStorage.setItem('tmt.password-recovery.state', JSON.stringify({
    ...data, revision: 'original',
  })), metadata);
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: {
      success: true, data: route.request().postDataJSON().recoveryId ? metadata : { enabled: true },
    } });
    if (path.endsWith('/recovery/verify')) return route.fulfill(limited);
    if (path.endsWith('/recovery/cancel')) return route.fulfill({ json: { success: true } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/forgot-password');
  await page.getByLabel('Mã khôi phục').fill('123456');
  await page.getByRole('button', { name: 'Xác minh mã' }).click();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Gửi lại mã' })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.password-recovery.state')).generation)).toBe(1);
  await page.getByRole('button', { name: 'Hủy yêu cầu' }).click();
  await expect(page.getByRole('button', { name: 'Gửi mã khôi phục' })).toBeVisible();
});

test('recovery proxy 429 keeps other account and offers retry after refresh', async ({ page }) => {
  let calls = 0;
  await page.addInitScript(() => localStorage.setItem('tmt.local-session.state', JSON.stringify({
    status: 'active', generation: 'existing', sessionId: 'a'.repeat(32), lastActivity: 0,
  })));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: true } } });
    if (path.endsWith('/recovery/request')) {
      calls++;
      return route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, body: 'proxy limit' });
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/forgot-password');
  await page.getByLabel('Email hoặc số điện thoại').fill('user@example.test');
  await page.getByRole('button', { name: 'Gửi mã khôi phục' }).click();
  await expect(page.getByText(/Dịch vụ tạm thời không khả dụng/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('active');
  expect(calls).toBe(1);
});

test('register and expired password honor their own wait', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/register') || path.endsWith('/change-expired-password')) return route.fulfill(limited);
    if (path.endsWith('/session/login')) return route.fulfill({ status: 403, json: {
      success: false, code: 'PASSWORD_CHANGE_REQUIRED', data: { challengeId: 'c'.repeat(32) },
    } });
    if (path.endsWith('/recovery/state')) return route.fulfill({ json: { success: true, data: { enabled: true } } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness('register'));
  const form = page.locator('#session-test');
  await form.locator('[name=full_name]').fill('User');
  await form.locator('[name=email]').fill('user@example.test');
  await form.locator('[name=password]').fill('password');
  await form.locator('[name=confirmPassword]').fill('password');
  await form.getByRole('button', { name: 'Đăng ký', exact: true }).click();
  await expect(form.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  await page.goto('/login');
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await page.locator('input[autocomplete=current-password]').fill('password');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.getByLabel('Mật khẩu mới', { exact: true }).fill('new-password');
  await page.getByLabel('Xác nhận mật khẩu mới').fill('new-password');
  await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
  await expect(page.getByRole('button', { name: /Thử lại sau/ })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('challenge');
});
