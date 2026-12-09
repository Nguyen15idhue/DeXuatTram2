const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('profile password change requires a different password and signs out after success', async ({ page }) => {
  let changes = 0;
  await page.addInitScript(() => {
    localStorage.setItem('token', 'test-token');
    localStorage.setItem('remember_until', String(Date.now() + 86400000));
  });

  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Tester', role: 'CTV', status: 'ACTIVE' } } } });
    }
    if (path === '/api/auth/profile' && request.method() === 'PUT') {
      changes++;
      expect(request.postDataJSON()).toEqual({ current_password: 'old-password', new_password: 'new-password' });
      return route.fulfill({ json: { success: true, data: {} } });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await page.getByPlaceholder('Nhập mật khẩu hiện tại').fill('old-password');
  await page.getByPlaceholder('Ít nhất 6 ký tự').fill('old-password');
  await page.getByPlaceholder('Nhập lại mật khẩu mới').fill('old-password');
  await page.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(page.getByText('Mật khẩu mới phải khác mật khẩu hiện tại')).toBeVisible();
  expect(changes).toBe(0);
  await page.getByPlaceholder('Ít nhất 6 ký tự').fill('new-password');
  await page.getByPlaceholder('Nhập lại mật khẩu mới').fill('new-password');
  await page.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('status')).toContainText('Đổi mật khẩu thành công. Vui lòng đăng nhập lại.');
  expect(changes).toBe(1);
  expect(await page.evaluate(() => [localStorage.getItem('token'), localStorage.getItem('remember_until')])).toEqual([null, null]);
});

test('admin can reset another account and must sign in again after changing their own password', async ({ page }) => {
  const users = [
    { id: 1, full_name: 'Admin Test', email: 'admin@example.test', role: 'SUPER_ADMIN', status: 'ACTIVE', parent_id: null },
    { id: 2, full_name: 'Other Test', email: 'other@example.test', role: 'CTV', status: 'ACTIVE', parent_id: null },
  ];
  const changes = [];
  await page.addInitScript(() => localStorage.setItem('token', 'test-token'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let data = [];
    if (path === '/api/auth/me') data = { user: users[0] };
    else if (path === '/api/admin/users') data = users;
    else if (path === '/api/views') data = [{ id: 7 }];
    else if (path.startsWith('/api/dynamic/users/view/')) {
      data = { fields: [{ key: 'full_name', field_key: 'full_name', label: 'Họ tên', visible: true, type: 'text' }], view: {} };
    } else if (/^\/api\/admin\/users\/\d+\/password$/.test(path) && request.method() === 'PATCH') {
      changes.push({ path, body: request.postDataJSON() });
      data = {};
    }
    return route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/admin/users');
  const otherRow = page.getByRole('row').filter({ hasText: 'Other Test' });
  await otherRow.getByRole('button', { name: 'Đổi MK' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.locator('input').nth(0).fill('new-password');
  await dialog.locator('input').nth(1).fill('new-password');
  await dialog.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(dialog).toBeHidden();
  expect(changes[0]).toEqual({ path: '/api/admin/users/2/password', body: { password: 'new-password' } });
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('test-token');

  const ownRow = page.getByRole('row').filter({ hasText: 'Admin Test' });
  await ownRow.getByRole('button', { name: 'Đổi MK' }).click();
  dialog = page.getByRole('dialog');
  await dialog.locator('input').nth(0).fill('old-password');
  await dialog.locator('input').nth(1).fill('new-password');
  await dialog.locator('input').nth(2).fill('new-password');
  await dialog.getByRole('button', { name: 'Đổi mật khẩu' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('status')).toContainText('Vui lòng đăng nhập lại');
  expect(changes[1]).toEqual({ path: '/api/admin/users/1/password', body: { password: 'new-password', old_password: 'old-password' } });
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
});
