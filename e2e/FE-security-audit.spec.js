const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5198' });

async function setup(page, role) {
  await page.addInitScript(() => localStorage.setItem('token', 'security-fixture-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, role, full_name: 'Fixture' } } } });
    }
    if (url.pathname === '/api/admin/security-audit/events') {
      return route.fulfill({ json: {
        success: true,
        data: [{ id: 1, user_id: 7, user_name: 'Tài khoản thử', actor_id: null,
          action: 'otp_verify', outcome: 'INVALID', created_at: '2026-12-01T10:00:00.000Z' }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
      } });
    }
    if (url.pathname === '/api/admin/security-audit/metrics') {
      return route.fulfill({ json: { success: true, data: { enabled: false, mode: null, data: [] } } });
    }
    if (url.pathname === '/api/admin/security-audit/alerts') {
      return route.fulfill({ json: { success: true, data: [{
        id: 2, action: 'refresh_reuse', user_id: 7, user_name: 'Tài khoản thử',
        state: 'OPEN', version: 0, created_at: '2026-12-01T10:00:00.000Z',
      }], pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } } });
    }
    if (url.pathname === '/api/admin/security-audit/alerts/2/review') {
      return route.fulfill({ json: { success: true, data: { state: 'ACKNOWLEDGED', version: 1 } } });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
}

test('SUPER_ADMIN sees events, unavailable metrics and applies filters', async ({ page }) => {
  await setup(page, 'SUPER_ADMIN');
  await page.goto('/admin/security-audit');
  await expect(page.getByRole('heading', { name: 'Nhật ký bảo mật' })).toBeVisible();
  await expect(page.getByText('Chống dò chưa bật; không có số liệu để kết luận an toàn.')).toBeVisible();
  await expect(page.getByText('Tài khoản thử (#7)')).toHaveCount(2);
  await expect(page.getByText('Không xác định', { exact: true })).toBeVisible();
  await page.getByLabel('Loại sự kiện').selectOption('otp_verify');
  const request = page.waitForRequest(req => req.url().includes('/security-audit/events?') &&
    new URL(req.url()).searchParams.get('action') === 'otp_verify');
  await page.getByRole('button', { name: 'Áp dụng' }).click();
  expect((await request).headers().authorization).toBe('Bearer security-fixture-token');
  const review = page.waitForRequest(req => req.url().endsWith('/security-audit/alerts/2/review'));
  await page.getByRole('button', { name: 'Tiếp nhận' }).click();
  expect((await review).postDataJSON()).toEqual({ state: 'ACKNOWLEDGED', expected_version: 0 });
});

test('ADMIN cannot enter the security audit page', async ({ page }) => {
  await setup(page, 'ADMIN');
  await page.goto('/admin/security-audit');
  await expect(page.getByRole('heading', { name: 'Nhật ký bảo mật' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Nhật ký bảo mật' })).toHaveCount(0);
});
