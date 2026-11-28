const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

test('grouped task shows both departments and sends the displayed version on completion', async ({ page }) => {
  let versionSent;
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields: [], allFields: [] };
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [], workScopes: [{ value: 'all', label: 'Tất cả công việc' }] };
    else if (path.endsWith('/admin/proposal-requests/7/complete')) {
      versionSent = route.request().postDataJSON().expected_version;
      return route.fulfill({ status: 409, json: { success: false, message: 'Nội dung yêu cầu đã thay đổi; hãy tải lại trước khi hoàn thành' } });
    } else if (path.endsWith('/admin/proposal-requests') && url.searchParams.get('limit') !== '1') {
      data = [{ id: 7, proposal_id: 42, ma_de_xuat: 'DX-42', owner_id: 8, owner_name: 'NPP',
        request_type: 'SUPPLEMENT', proposal_status: 'GRADING', can_complete: true,
        description: 'Quy hoạch: Bổ sung ảnh\n\nBack Office (Pháp lý): Bổ sung hồ sơ',
        grading_supplement_parts: { QH: { reason: 'Bổ sung ảnh' }, PL: { reason: 'Bổ sung hồ sơ' } },
        grading_supplement_version: 2 }];
    }
    await route.fulfill({ json: { success: true, data,
      pagination: { page: 1, limit: 20, total: data.length || 0, totalPages: 1 } } });
  });
  await page.goto('/admin/proposals?tab=requests');
  await expect(page.getByText('Quy hoạch: Bổ sung ảnh Back Office (Pháp lý): Bổ sung hồ sơ')).toBeVisible();
  await page.getByRole('button', { name: 'Đánh dấu đã hoàn thành' }).click();
  await page.getByPlaceholder('VD: Đã hoàn thành theo yêu cầu...').fill('Đã bổ sung');
  await page.getByRole('button', { name: 'Xác nhận hoàn thành' }).click();
  await expect(page.getByText('Nội dung yêu cầu đã thay đổi; hãy tải lại trước khi hoàn thành')).toBeVisible();
  expect(versionSent).toBe(2);
});
