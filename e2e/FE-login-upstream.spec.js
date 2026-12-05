const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

test('login shows upstream and network errors and permits retry', async ({ page }) => {
  let mode = 'gateway';
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/auth/login')) {
      if (mode === 'gateway') return route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' });
      if (mode === 'network') return route.abort('failed');
      return route.fulfill({ status: 401, json: { success: false, message: 'Thông tin đăng nhập không đúng' } });
    }
    return route.fulfill({ json: { success: true, data: {} } });
  });
  await page.goto('/login');
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('fixture@example.invalid');
  await page.locator('input[type="password"]').fill('fixture-password');
  const submit = page.getByRole('button', { name: 'Đăng nhập' });
  await submit.click();
  await expect(page.getByText('Không nhận được phản hồi hợp lệ từ server (HTTP 502). Vui lòng thử lại sau.')).toBeVisible();
  await expect(submit).toBeEnabled();
  mode = 'network';
  await submit.click();
  await expect(page.getByText('Không kết nối được server. Vui lòng thử lại sau.')).toBeVisible();
  await expect(submit).toBeEnabled();
  mode = 'invalid';
  await submit.click();
  await expect(page.getByText('Thông tin đăng nhập không đúng')).toBeVisible();
  await expect(submit).toBeEnabled();
  expect(errors).toEqual([]);
});
