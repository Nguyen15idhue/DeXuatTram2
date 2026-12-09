const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5188' });

for (const revoked of [true, false]) {
  test(`leaving recovery rechecks the existing session (${revoked ? 'revoked' : 'different account'})`, async ({ page }) => {
    let refreshes = 0;
    await page.addInitScript(() => localStorage.setItem('tmt.local-session.state', JSON.stringify({
      status: 'active', generation: 'existing', sessionId: 'a'.repeat(32), lastActivity: 0,
    })));
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/session/recovery/state') return route.fulfill({ json: { success: true, data: { enabled: true } } });
      if (path === '/api/auth/session/refresh') {
        refreshes++;
        return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'fixture-token', expiresIn: 900 } } });
      }

      if (path === '/api/auth/me') return route.fulfill(revoked
        ? { status: 401, json: { success: false, code: 'SESSION_INVALID' } }
        : { json: { success: true, data: { user: { id: 2, role: 'CTV', full_name: 'Other User' } } } });
      return route.fulfill({ status: 404, json: { success: false } });
    });
    await page.goto('/forgot-password');
    await expect(page.getByLabel('Email hoặc số điện thoại')).toBeVisible();
    expect(refreshes).toBe(0);
    await page.getByRole('link', { name: 'Về đăng nhập' }).click();
    await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status))
      .toBe(revoked ? 'signed_out' : 'active');
    await expect.poll(() => refreshes).toBe(1);
    if (revoked) await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
  });
}

test('a session already loaded before recovery is checked again on exit', async ({ page }) => {
  let revoked = false;
  let profileChecks = 0;
  await page.addInitScript(() => localStorage.setItem('tmt.local-session.state', JSON.stringify({
    status: 'active', generation: 'existing', sessionId: 'b'.repeat(32), lastActivity: 0,
  })));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/recovery/state') return route.fulfill({ json: { success: true, data: { enabled: true } } });
    if (path === '/api/auth/session/refresh') return route.fulfill({ json: {
      success: true, data: { sessionId: 'b'.repeat(32), accessToken: 'fixture-token', expiresIn: 900 },
    } });
    if (path === '/api/auth/me') {
      profileChecks++;
      return route.fulfill(revoked
        ? { status: 401, json: { success: false, code: 'SESSION_INVALID' } }
        : { json: { success: true, data: { user: { id: 2, role: 'CTV', full_name: 'Fixture' } } } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await page.goto('/login');
  await expect.poll(() => profileChecks).toBe(1);
  await page.evaluate(() => {
    history.pushState({}, '', '/forgot-password');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByLabel('Email hoặc số điện thoại')).toBeVisible();
  revoked = true;
  await page.getByRole('link', { name: 'Về đăng nhập' }).click();
  await expect.poll(() => profileChecks).toBeGreaterThan(1);
  await expect.poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('signed_out');
});
