const { test, expect } = require('@playwright/test');

test.use({ baseURL: 'http://127.0.0.1:5192' });

const setup = async (page, canWrite) => {
  const writes = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('token', 'refund-ui-fixture'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname;
    let data = [];
    if (path === '/api/auth/me') {
      data = { user: { id: 1, role: 'ADMIN', department: canWrite ? 'Back Office' : 'Khác' } };
    } else if (path === '/api/admin/refund-policies/models') {
      data = [{ model_id: 1, model_name: 'VF 8', brand_name: 'VinFast', is_active: 1 }];
    } else if (path === '/api/admin/refund-policies' && route.request().method() === 'GET') {
      data = { permissions: { canRead: true, canWrite }, policies: [{
        id: 1, version: 2, policy_status: 'current', start_date: '2027-01-01', end_date: '2027-01-31',
        start_display: '01/01/2027 10:00:00', end_exclusive_display: '01/02/2027 00:00:00',
        rate: '10.0000', max_amount: '123456789012345678',
        models: [{ model_id: 1, brand_name: 'VinFast', model_name: 'VF 8' }]
      }] };
    } else if (path === '/api/admin/refund-policies/1' && route.request().method() === 'PUT') {
      writes.push(route.request().postDataJSON());
      data = 2;
    }
    await route.fulfill({ json: { success: true, data } });
  });
  return { writes, errors };
};

test('sửa chính sách đang chạy cần xác nhận và gửi version', async ({ page }) => {
  const { writes, errors } = await setup(page, true);
  await page.goto('/admin/hoan-tien/cai-dat');
  await expect(page.getByRole('tab', { name: 'Chính sách hoàn tiền hiện tại' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('tbody')).toContainText('123.456.789.012.345.678');
  await page.getByRole('button', { name: 'Sửa', exact: true }).click();
  await page.getByLabel('Tỷ lệ hoàn tiền (%)').fill('12');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByText('Chính sách cũ sẽ kết thúc ngay', { exact: false })).toBeVisible();
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ version: 2, rate: '12', confirm_active_update: true, model_ids: ['1'] });
  await page.getByRole('tab', { name: 'Chính sách hoàn tiền cũ' }).click();
  await expect(page.getByText('Chưa có chính sách.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('ADMIN không thuộc phòng có quyền chỉ xem, không thấy nút ghi', async ({ page }) => {
  const { errors } = await setup(page, false);
  await page.goto('/admin/hoan-tien/cai-dat');
  await expect(page.locator('tbody')).toContainText('VF 8');
  await expect(page.getByRole('button', { name: 'Sửa', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Thêm chính sách' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('ẩn menu hoàn tiền nhưng vẫn truy cập trực tiếp theo quyền hiện có', async ({ page }) => {
  const { errors } = await setup(page, true);
  await page.goto('/admin/hoan-tien/cai-dat');
  await expect(page.getByRole('heading', { name: 'Cài đặt hoàn tiền' })).toBeVisible();
  const sidebar = page.locator('aside');
  await expect(sidebar.getByRole('button', { name: 'Quản lý Đề xuất' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Quản lý hoàn tiền' })).toHaveCount(0);
  await expect(sidebar.locator('a[href^="/admin/hoan-tien"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
