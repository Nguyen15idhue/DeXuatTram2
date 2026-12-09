const { test, expect } = require('@playwright/test');
const { PDFDocument } = require('../backend/node_modules/pdf-lib');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

async function login(page) {
  await page.goto('/login');
  await page.evaluate(async () => {
    const harness = await import('/test/sessionAuthHarness.jsx');
    harness.mountSessionAuthHarness();
  });
  const app = page.locator('#session-test');
  await expect(page.getByTestId('session-user')).toHaveText('signed out');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
  return app;
}

function authRoute(route) {
  const path = new URL(route.request().url()).pathname;
  if (path === '/api/auth/session/login') {
    return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-a', expiresIn: 900 } } });
  }
  if (path === '/api/auth/me') {
    return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Test User', role: 'CTV' } } } });
  }
  if (path === '/api/auth/session/activity') return route.fulfill({ json: { success: true } });
  return null;
}

test('upload and image use the session bearer without leaking it to URLs', async ({ page }) => {
  const calls = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/test/upload' || path === '/api/files/1/image') {
      calls.push({ url: route.request().url(), authorization: route.request().headers().authorization });
      if (path.endsWith('/upload')) return route.fulfill({ json: { success: true, data: { value: 'Đã upload' } } });
      return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX8AAAAASUVORK5CYII=', 'base64') });
    }
    return authRoute(route) || route.fulfill({ status: 404, json: { success: false } });
  });
  const app = await login(page);
  await app.getByRole('button', { name: 'Upload thử' }).click();
  await expect(page.getByTestId('session-request')).toHaveText('Đã upload');
  await app.getByRole('button', { name: 'Xem ảnh thử' }).click();
  await expect(app.getByRole('img', { name: 'Ảnh thử' })).toBeVisible();
  expect(calls).toHaveLength(2);
  expect(calls.every(call => call.authorization === 'Bearer access-a' && !call.url.includes('access-a'))).toBe(true);
});

test('delayed protected data is discarded after account metadata changes', async ({ page }) => {
  let release;
  let received = false;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/test/protected') {
      received = true;
      await new Promise(resolve => { release = resolve; });
      return route.fulfill({ json: { success: true, data: { value: 'Dữ liệu tài khoản A' } } });
    }
    return authRoute(route) || route.fulfill({ status: 404, json: { success: false } });
  });
  const app = await login(page);
  await app.getByRole('button', { name: 'Tải dữ liệu thử' }).click();
  await expect.poll(() => received).toBe(true);
  await page.evaluate(() => localStorage.setItem('tmt.local-session.state', JSON.stringify({
    status: 'active', generation: 'new-account', sessionId: 'b'.repeat(32), lastActivity: 0,
  })));
  release();
  await expect(page.getByTestId('session-request')).toContainText('Phiên đã thay đổi');
  await expect(page.getByTestId('session-request')).not.toContainText('Dữ liệu tài khoản A');
});

test('PDF range requests use session authentication', async ({ page }) => {
  const document = await PDFDocument.create();
  for (let i = 0; i < 600; i++) document.addPage([200, 200]);
  const bytes = Buffer.from(await document.save({ useObjectStreams: false }));
  expect(bytes.length).toBeGreaterThan(65536);
  const ranges = [];
  let refreshCount = 0;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/session/login') {
      return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-a', expiresIn: 31 } } });
    }
    if (path === '/api/auth/session/refresh') {
      refreshCount++;
      return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-b', expiresIn: 900 } } });
    }
    if (path === '/api/files/2/preview') {
      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers().range || '');
      expect(match).not.toBeNull();
      expect(request.headers().authorization).toBe(refreshCount ? 'Bearer access-b' : 'Bearer access-a');
      const begin = Number(match[1]);
      const end = Math.min(Number(match[2]), bytes.length - 1);
      ranges.push([begin, end]);
      if (ranges.length === 1) await new Promise(resolve => setTimeout(resolve, 1500));
      return route.fulfill({
        status: 206,
        headers: { 'content-type': 'application/pdf', 'content-range': `bytes ${begin}-${end}/${bytes.length}` },
        body: bytes.subarray(begin, end + 1),
      });
    }
    return authRoute(route) || route.fulfill({ status: 404, json: { success: false } });
  });
  const app = await login(page);
  await app.getByRole('button', { name: 'Xem PDF thử' }).click();
  await expect(app.getByText('Trang 1 / 600')).toBeVisible({ timeout: 15000 });
  expect(ranges.length).toBeGreaterThan(1);
  expect(refreshCount).toBe(1);
});
