const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('OTP send failure, refresh, resend and verification preserve only safe state', async ({ page }) => {
  const challengeId = 'c'.repeat(32);
  const sessionId = 'a'.repeat(32);
  const requests = [];
  const metadata = generation => ({
    challengeId, generation, maskedEmail: 't***@example.test',
    expiresAt: new Date(Date.now() + 300000).toISOString(),
    resendAt: new Date(Date.now() - 1000).toISOString(),
  });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST') requests.push({ path, body: request.postDataJSON() });
    if (path === '/api/auth/session/login') return route.fulfill({
      status: 503, json: { success: false, code: 'OTP_SEND_FAILED', message: 'Chưa gửi được email', data: metadata(1) },
    });
    if (path === '/api/auth/session/otp/resend') return route.fulfill({
      status: 403, json: { success: false, code: 'OTP_REQUIRED', data: metadata(2) },
    });
    if (path === '/api/auth/session/otp/verify') return route.fulfill({
      json: { success: true, data: { sessionId, accessToken: 'otp-access-secret', expiresIn: 900 } },
    });
    if (path === '/api/auth/me') return route.fulfill({
      json: { success: true, data: { user: { id: 1, full_name: 'OTP User', role: 'CTV' } } },
    });
    return route.fulfill({ json: { success: true } });
  });
  const mount = async () => {
    await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
    await expect(page.getByTestId('session-user')).toHaveText('signed out');
  };
  await page.goto('/login');
  await mount();
  let app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('private-password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(app.getByText('Chưa gửi được email')).toBeVisible();
  await expect(app.getByText(/t\*\*\*@example.test/)).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('private-password');
  await page.reload();
  await mount();
  app = page.locator('#session-test');
  await expect(app.getByRole('heading', { name: 'Xác thực email' })).toBeVisible();
  await app.getByRole('button', { name: 'Gửi lại mã' }).click();
  await expect.poll(async () => JSON.parse(await page.evaluate(() => localStorage.getItem('tmt.local-session.state'))).otpGeneration).toBe(2);
  await expect(app.getByLabel('Tin cậy trình duyệt này')).not.toBeChecked();
  await app.getByLabel('Mã OTP').fill('012345');
  await app.getByLabel('Tin cậy trình duyệt này').check();
  await app.getByRole('button', { name: 'Xác thực', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('OTP User');
  expect(requests.find(call => call.path.endsWith('/otp/verify')).body).toEqual({
    challengeId, generation: 2, code: '012345', trustBrowser: true,
  });
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('otp-access-secret');
});

test('OTP verification can require an expired password change', async ({ page }) => {
  const challengeId = 'e'.repeat(32);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/login')) return route.fulfill({
      status: 403, json: { success: false, code: 'OTP_REQUIRED', data: {
        challengeId, generation: 1, maskedEmail: 't***@example.test',
        expiresAt: new Date(Date.now() + 300000).toISOString(), resendAt: new Date().toISOString(),
      } },
    });
    if (path.endsWith('/otp/verify')) return route.fulfill({
      status: 403, json: { success: false, code: 'PASSWORD_CHANGE_REQUIRED', data: { challengeId } },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await app.getByLabel('Mã OTP').fill('000001');
  await app.getByRole('button', { name: 'Xác thực', exact: true }).click();
  await expect(app.getByRole('heading', { name: 'Đổi mật khẩu hết hạn' })).toBeVisible();
});

test('disabled browser trust is not offered and verification sends false', async ({ page }) => {
  let verifyBody;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/login')) return route.fulfill({
      status: 403, json: { success: false, code: 'OTP_REQUIRED', data: {
        challengeId: 'd'.repeat(32), generation: 1, maskedEmail: 't***@example.test', trustEnabled: false,
        expiresAt: new Date(Date.now() + 300000).toISOString(), resendAt: new Date().toISOString(),
      } },
    });
    if (path.endsWith('/otp/verify')) {
      verifyBody = request.postDataJSON();
      return route.fulfill({
        status: 400, json: { success: false, code: 'OTP_INVALID', message: 'Mã không đúng' },
      });
    }
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(app.getByRole('heading', { name: 'Xác thực email' })).toBeVisible();
  await expect(app.getByLabel('Tin cậy trình duyệt này')).toHaveCount(0);
  await app.getByLabel('Mã OTP').fill('012345');
  await app.getByRole('button', { name: 'Xác thực', exact: true }).click();
  await expect(app.getByText('Mã không đúng')).toBeVisible();
  expect(verifyBody.trustBrowser).toBe(false);
});

test('profile revokes a trusted browser with version and signs out after a 401 logout', async ({ page }) => {
  const browserId = 'f'.repeat(32);
  const sessionId = 'a'.repeat(32);
  let revokeBody;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({
      json: { success: true, data: { sessionId, accessToken: 'access-token', expiresIn: 900 } },
    });
    if (path.endsWith('/auth/me')) return route.fulfill({
      json: { success: true, data: { user: { id: 1, full_name: 'User', email: 'u@example.test', role: 'CTV', status: 'ACTIVE' } } },
    });
    if (path.endsWith('/trusted-browsers')) return route.fulfill({ json: { success: true, data: [{
      id: browserId, user_id: 1, created_at: '2026-01-01T00:00:00Z', verified_at: '2026-01-02T00:00:00Z',
      expires_at: '2027-01-01T00:00:00Z', revoked_at: null, version: 5, current_browser: true, effective_status: 'ACTIVE',
    }] } });
    if (path.endsWith('/revoke')) {
      revokeBody = request.postDataJSON();
      expect(request.headers().authorization).toBe('Bearer access-token');
      return route.fulfill({ json: { success: true } });
    }
    if (path.endsWith('/session/logout')) return route.fulfill({ status: 401, json: { success: false } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/otpTrustedHarness.jsx')).mount());
  const app = page.locator('#otp-trusted-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(app.getByText('Trình duyệt hiện tại')).toBeVisible();
  await app.getByRole('button', { name: 'Quên trình duyệt' }).click();
  await expect(page.getByText('Đây là trình duyệt hiện tại. Bạn sẽ đăng xuất trên các tab.')).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(app.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeVisible();
  expect(revokeBody).toEqual({ expected_version: 5 });
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('tmt.local-session.state'))).status).toBe('signed_out');
});
