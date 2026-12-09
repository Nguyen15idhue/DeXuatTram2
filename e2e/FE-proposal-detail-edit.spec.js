const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

for (const scenario of ['super', 'disabled', 'invalid-data', 'admin']) {
  test(`detail-edit is restricted and saves supported fields: ${scenario}`, async ({ page }) => {
    let detailReads = 0;
    let writes = 0;
    await page.addInitScript(() => localStorage.setItem('token', 'detail-edit-fixture'));
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/auth/me')) {
        return route.fulfill({ json: { success: true, data: { user: {
          id: 1, role: scenario === 'admin' ? 'ADMIN' : 'SUPER_ADMIN', full_name: 'Fixture'
        } } } });
      }
      if (path.endsWith('/admin/proposals/42/detail-edit')) {
        if (route.request().method() === 'PATCH') {
          writes++;
          expect(route.request().postDataJSON()).toEqual({ changes: { owner_name: 'Liên hệ mới' } });
          return route.fulfill({ json: { success: true, data: { changes: {
            owner_name: { old: 'Chủ trạm', new: 'Liên hệ mới' }
          } } } });
        }
        detailReads++;
        if (scenario === 'disabled') {
          return route.fulfill({ status: 503, json: { success: false, message: 'Chức năng sửa chi tiết chưa được bật' } });
        }
        return route.fulfill({ json: { success: true, data: {
          proposal: { id: 42, owner_name: 'Chủ trạm', status: 'GRADING',
            custom_data: scenario === 'invalid-data' ? '[]' : { ma_de_xuat: 'NQ_HCM_0042', legacy: 'Dữ liệu cũ' } },
          fields: [{ key: 'owner_name', label: 'Tên liên hệ' }, { key: 'ma_de_xuat', label: 'Mã đề xuất' }],
          schema: { columns: [
            { name: 'id', group: 'identity' },
            { name: 'owner_name', group: 'location' },
            { name: 'status', group: 'workflow' }
          ] },
          related: { charging_station: null, requests: [{ id: 1 }], report_documents: [], chairman_files: [],
            signature_configs: [], initial_signature_configs: [], signature_rounds: [], commitments: [],
            deployments: [], warehouse_exports: [], warehouse_imports: [], invoices: [] },
          can_save: true, editable: { fixed: ['owner_name'], dynamic: [] }
        } } });
      }
      return route.fulfill({ json: { success: true, data: [] } });
    });

    await page.goto('/admin/proposals/sua-chi-tiet/42');
    if (scenario === 'admin') {
      await expect(page).not.toHaveURL(/sua-chi-tiet/);
      expect(detailReads).toBe(0);
      return;
    }
    await expect(page.getByRole('heading', { name: 'Sửa chi tiết đề xuất #42' })).toBeVisible();
    await expect(page.getByText('Hiện hỗ trợ sửa từng trường thông thường.', { exact: false })).toBeVisible();
    if (scenario === 'disabled') {
      await expect(page.getByRole('alert')).toContainText('Chức năng sửa chi tiết chưa được bật');
    } else if (scenario === 'invalid-data') {
      await expect(page.getByRole('alert')).toContainText('Dữ liệu động của đề xuất không hợp lệ');
    } else {
      await expect(page.getByText('Chủ trạm')).toBeVisible();
      await expect(page.getByText('NQ_HCM_0042')).toBeVisible();
      await expect(page.getByText('Dữ liệu cũ')).toBeVisible();
      await expect(page.getByText('Yêu cầu: 1')).toBeVisible();
      await page.getByLabel('Trường cần sửa').selectOption('fixed:owner_name');
      await page.getByLabel('Giá trị mới').fill('Liên hệ mới');
      await page.getByRole('button', { name: 'Lưu', exact: true }).click();
      await expect(page.getByText('Đã lưu thông tin đề xuất.')).toBeVisible();
      await expect(page.getByText('Giá trị hiện tại: Liên hệ mới')).toBeVisible();
      expect(writes).toBe(1);
    }
    expect(detailReads).toBe(1);
  });
}
