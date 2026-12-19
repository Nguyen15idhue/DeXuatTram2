const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

const metadata = (generation, overrides = {}) => ({
  challengeId: 'b'.repeat(32),
  generation,
  maskedEmail: 't***@example.test',
  expiresAt: new Date(Date.now() + 300000).toISOString(),
  resendAt: new Date(Date.now() - 1000).toISOString(),
  ...overrides,
});

const mount = async (page) => {
  await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
};

const fillAndSubmitLogin = async (page) => {
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  return app;
};

test('stale verify cooldown from a previous challenge does not block a new OTP', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('tmt.auth.retry.otp-verify', String(Date.now() + 3600000));
  });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({
      status: 403, json: { success: false, code: 'OTP_REQUIRED', data: metadata(1) },
    });
    if (path.endsWith('/otp/verify')) return route.fulfill({
      json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'otp-access-secret', expiresIn: 900 } },
    });
    if (path.endsWith('/auth/me')) return route.fulfill({
      json: { success: true, data: { user: { id: 1, full_name: 'OTP User', role: 'CTV' } } },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await mount(page);
  const app = await fillAndSubmitLogin(page);
  await expect(app.getByRole('heading', { name: 'Xác thực email' })).toBeVisible();
  await expect(app.getByRole('button', { name: 'Xác thực', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem('tmt.auth.retry.otp-verify'))).toBeNull();
  await expect(app.getByRole('alert')).toHaveCount(0);
});

test('expired OTP disables verify, keeps resend available and warns about the clock', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({
      status: 403, json: {
        success: false, code: 'OTP_REQUIRED',
        data: metadata(1, {
          expiresAt: new Date(Date.now() - 60000).toISOString(),
          resendAt: new Date(Date.now() - 120000).toISOString(),
        }),
      },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await mount(page);
  const app = await fillAndSubmitLogin(page);
  await expect(app.getByText('Mã đã hết hạn')).toBeVisible();
  await expect(app.getByRole('button', { name: 'Xác thực', exact: true })).toBeDisabled();
  await expect(app.getByRole('button', { name: 'Gửi lại mã', exact: true })).toBeEnabled();
  await expect(app.getByRole('alert')).toContainText('Đồng hồ máy tính có thể sai lệch');
});

test('expiry far beyond the five minute window warns about the clock', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({
      status: 403, json: {
        success: false, code: 'OTP_REQUIRED',
        data: metadata(1, { expiresAt: new Date(Date.now() + 2 * 3600000).toISOString() }),
      },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await mount(page);
  const app = await fillAndSubmitLogin(page);
  await expect(app.getByText(/Mã còn hiệu lực \d+ giây/)).toBeVisible();
  await expect(app.getByRole('alert')).toContainText('Đồng hồ máy tính có thể sai lệch');
  await expect(app.getByRole('button', { name: 'Xác thực', exact: true })).toBeEnabled();
});

test('verify shows a loading label while the request is pending', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({
      status: 403, json: { success: false, code: 'OTP_REQUIRED', data: metadata(1) },
    });
    if (path.endsWith('/otp/verify')) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return route.fulfill({
        json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'otp-access-secret', expiresIn: 900 } },
      });
    }
    if (path.endsWith('/auth/me')) return route.fulfill({
      json: { success: true, data: { user: { id: 1, full_name: 'OTP User', role: 'CTV' } } },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await mount(page);
  const app = await fillAndSubmitLogin(page);
  await expect(app.getByRole('heading', { name: 'Xác thực email' })).toBeVisible();
  await app.getByLabel('Mã OTP').fill('012345');
  await app.getByRole('button', { name: 'Xác thực', exact: true }).click();
  const pending = app.getByRole('button', { name: 'Đang xác thực...', exact: true });
  await expect(pending).toBeVisible();
  await expect(pending).toBeDisabled();
  await expect(page.getByTestId('session-user')).toHaveText('OTP User');
});

test('a failed verification keeps the entered OTP for correction', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session/login')) return route.fulfill({
      status: 403, json: { success: false, code: 'OTP_REQUIRED', data: metadata(1) },
    });
    if (path.endsWith('/otp/verify')) return route.fulfill({
      status: 400, json: { success: false, code: 'OTP_INVALID', message: 'Mã không đúng' },
    });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/login');
  await mount(page);
  const app = await fillAndSubmitLogin(page);
  await expect(app.getByRole('heading', { name: 'Xác thực email' })).toBeVisible();
  await app.getByLabel('Mã OTP').fill('012345');
  await app.getByRole('button', { name: 'Xác thực', exact: true }).click();
  await expect(app.getByText('Mã không đúng')).toBeVisible();
  await expect(app.getByLabel('Mã OTP')).toHaveValue('012345');
  await expect(app.getByRole('button', { name: 'Xác thực', exact: true })).toBeEnabled();
});
