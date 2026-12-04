const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

const user = { id: 8, role: 'SALES', full_name: 'Back Office', custom_data: { department: 'Back Office' } };
const meta = { isBackOffice: true, isManager: true, can_handle_chairman: true, can_view_chairman_tab: true };

test('approval table opens the BCĐX revision history', async ({ page }) => {
  const requests = [
    { id: 1, description: 'Bổ sung chi phí', status: 'DONE', requested_by_name: 'TGĐ', created_at: '2026-01-01T10:00:00Z' },
    { id: 2, description: 'Sửa thông tin hợp đồng', status: 'OPEN', requested_by_name: 'Back Office', created_at: '2026-01-02T10:00:00Z' }
  ];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data = [];
    if (url.pathname.endsWith('/auth/me')) data = { user };
    else if (url.pathname.endsWith('/admin/proposal-approvals/501')) data = { id: 501, revision_requests: requests };
    else if (url.pathname.endsWith('/admin/proposal-approvals')) data = [{ id: 501, ma_de_xuat: 'TEST-501',
      status: 'PROPOSAL_REPORT_REVIEWING', revision_request_count: 2, latest_revision_description: requests[1].description }];
    return route.fulfill({ json: { success: true, data, meta, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test'));
  await page.goto('/admin/proposals/duyet-bcdx');
  await expect(page.getByText('Sửa thông tin hợp đồng')).toBeVisible();
  await page.getByRole('button', { name: 'Lịch sử yêu cầu cập nhật BCĐX' }).click();
  await expect(page.getByText('Bổ sung chi phí')).toBeVisible();
  await expect(page.getByText('Lần 2', { exact: false })).toBeVisible();
});

test('Back Office can see and update chairman print status', async ({ page }) => {
  let printed = 0;
  let sent;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data = [];
    if (url.pathname.endsWith('/auth/me')) data = { user };
    else if (url.pathname.endsWith('/chairman-print')) {
      sent = route.request().postDataJSON();
      printed = 1;
      data = { printed: true };
    } else if (url.pathname.endsWith('/admin/proposal-signatures')) {
      data = [{ id: 501, ma_de_xuat: 'TEST-501', status: 'SIGNATURE_PENDING', sign_status: 'DONE',
        back_office_note: 'Kiểm tra tổng chi phí', chairman_printed: printed,
        signature_round_id: 17, signature_round_version: printed ? 3 : 2 }];
    }
    return route.fulfill({ json: { success: true, data, meta, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test'));
  await page.goto('/admin/proposals/trinh-ky?tab=chairman');
  await expect(page.getByText('Kiểm tra tổng chi phí')).toBeVisible();
  await page.getByRole('button', { name: 'Chưa in và trình ký chủ tịch' }).click();
  await expect(page.getByRole('button', { name: 'Đã in và trình ký chủ tịch' })).toBeVisible();
  expect(sent).toEqual({ printed: true, expected_round_id: 17, expected_version: 2 });
});

test('chairman file editor stages replacement and protects the last file', async ({ page }) => {
  let payload;
  const detail = { id: 501, ma_de_xuat: 'TEST-501', status: 'ACTIVE', signed_file_id: 11,
    back_office_note: 'Đã kiểm tra', sign_status: 'CEO_SIGNED', can_manage_chairman_files: true,
    chairman_files: [{ id: 11, original_name: 'old.pdf', mime_type: 'application/pdf' }],
    documents: [], signers: [], initial_signatures: [], report_files: [], layout_files: [], custom_data: {},
    progress: { requests: [], activity: [] }, fieldDefinitions: [] };
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data = [];
    if (url.pathname.endsWith('/auth/me')) data = { user };
    else if (url.pathname.endsWith('/admin/proposal-signatures/501/chairman-files') && route.request().method() === 'PUT') {
      payload = route.request().postDataJSON();
      detail.chairman_files = [{ id: 12, original_name: 'new.pdf', mime_type: 'application/pdf' }];
      data = { chairman_files: detail.chairman_files };
    } else if (url.pathname.endsWith('/files/upload')) data = { id: 12, original_name: 'new.pdf', mime_type: 'application/pdf' };
    else if (url.pathname.endsWith('/admin/proposal-signatures/501')) data = detail;
    return route.fulfill({ json: { success: true, data, meta } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test'));
  await page.goto('/admin/proposals/trinh-ky/501');
  await expect(page.getByText('Đã kiểm tra')).toBeVisible();
  await page.getByRole('button', { name: 'Thêm / thay thế / xóa file' }).click();
  const dialog = page.locator('.modal-box').filter({ hasText: 'Quản lý file BCĐX chủ tịch đã ký' });
  await expect(dialog.getByRole('button', { name: 'Xóa', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Thay thế' }).click();
  await dialog.locator('input[type=file]').setInputFiles({ name: 'new.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  await dialog.getByRole('button', { name: 'Dùng file này' }).click();
  await dialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect.poll(() => payload).toEqual({ files: [12], expected_files: [11], replacements: [{ old_id: 11, new_id: 12 }] });
  await expect(page.getByText('new.pdf')).toBeVisible();
});
