const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('local session mode blocks the unfinished app without using legacy credentials', async ({ page }) => {
  const requests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url());
  });
  await page.addInitScript(() => localStorage.setItem('token', 'legacy-test-token'));
  await page.goto('/login');
  await expect(page.getByRole('alert')).toContainText('chưa hoàn tất kết nối frontend');
  await expect(page.getByRole('button', { name: 'Đăng nhập' })).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('legacy-test-token');
});

test('local session mode reports unsupported Web Locks', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  await page.goto('/login');
  await expect(page.getByRole('alert')).toContainText('không hỗ trợ Web Locks');
});
