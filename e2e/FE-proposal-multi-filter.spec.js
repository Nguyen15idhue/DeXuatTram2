const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

test('approval task reports missing fields, then approves and refreshes the tab badge', async ({ page }) => {
  let open = true;
  let firstAttempt = true;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields: [], allFields: [] };
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [], workScopes: [{ value: 'all', label: 'Tất cả công việc' }] };
    else if (path.endsWith('/admin/proposals/77/status') && route.request().method() === 'PUT') {
      expect(route.request().postDataJSON().status).toBe('GRADING');
      if (firstAttempt) {
        firstAttempt = false;
        await route.fulfill({ status: 400, json: { success: false, message: 'Thông tin chưa đầy đủ', errors: ['Thiếu địa chỉ', 'Thiếu số điện thoại'] } });
        return;
      }
      open = false;
      data = { id: 77, status: 'GRADING' };
    } else if (path.endsWith('/admin/proposal-requests') && open && url.searchParams.get('limit') !== '1') {
      data = [{ id: 3, proposal_id: 77, ma_de_xuat: 'DX-77', owner_id: 8, owner_name: 'NPP',
        request_type: 'ENTRY_APPROVAL', description: 'Duyệt đề xuất', proposal_status: 'PENDING', can_approve: true }];
    } else if (path.includes('/countdown') || path.endsWith('/assistant/status')) data = {};
    await route.fulfill({ json: { success: true, data, pagination: {
      page: 1, limit: 20, total: open && path.endsWith('/admin/proposal-requests') ? 1 : 0, totalPages: 1
    } } });
  });
  await page.goto('/admin/proposals?tab=requests');
  const tab = page.getByRole('tab', { name: /Các đề xuất cần thực hiện/ });
  await expect(tab.locator('.badge')).toHaveText('1');
  await page.getByRole('button', { name: 'Duyệt sang chấm điểm' }).click();
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await expect(page.getByText('Thiếu địa chỉ · Thiếu số điện thoại')).toBeVisible();
  await expect(tab.locator('.badge')).toHaveText('1');
  await page.getByRole('button', { name: 'Duyệt sang chấm điểm' }).click();
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click();
  await expect(page.getByText('Đã duyệt đề xuất sang chấm điểm')).toBeVisible();
  await expect(tab.locator('.badge')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('completing an update task reports API failure and post-save warnings', async ({ page }) => {
  let open = true;
  let attempts = 0;
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields: [], allFields: [] };
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [], workScopes: [{ value: 'all', label: 'Tất cả công việc' }] };
    else if (path.endsWith('/admin/proposal-requests/3/complete')) {
      expect(route.request().postDataJSON().resolution_note).toBe('Đã cập nhật');
      if (++attempts === 1) {
        await route.fulfill({ status: 400, json: { success: false, message: 'Không thể hoàn thành' } });
        return;
      }
      open = false;
      data = { infoCompleted: { confirmed: true, error: 'Đã tạo việc duyệt nhưng không gửi được thông báo' } };
    } else if (path.endsWith('/admin/proposal-requests') && open && url.searchParams.get('limit') !== '1') {
      data = [{ id: 3, proposal_id: 77, ma_de_xuat: 'DX-77', owner_id: 8, owner_name: 'NPP',
        request_type: 'UPDATE_INFO', proposal_status: 'PENDING', can_complete: true }];
    } else if (path.includes('/countdown') || path.endsWith('/assistant/status')) data = {};
    await route.fulfill({ json: { success: true, data, pagination: {
      page: 1, limit: 20, total: open && path.endsWith('/admin/proposal-requests') ? 1 : 0, totalPages: 1
    } } });
  });
  await page.goto('/admin/proposals?tab=requests');
  await page.getByRole('button', { name: 'Đánh dấu đã hoàn thành' }).click();
  await page.getByPlaceholder('VD: Đã hoàn thành theo yêu cầu...').fill('Đã cập nhật');
  await page.getByRole('button', { name: 'Xác nhận hoàn thành' }).click();
  await expect(page.getByText('Không thể hoàn thành')).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận hoàn thành' }).click();
  await expect(page.getByText('Đã hoàn thành yêu cầu; xử lý tiếp theo: Đã tạo việc duyệt nhưng không gửi được thông báo')).toBeVisible();
  await expect(page.getByRole('tab', { name: /Các đề xuất cần thực hiện/ }).locator('.badge')).toHaveCount(0);
});

test('request tab badge counts all scoped open tasks and refreshes independently of filters', async ({ page }) => {
  let total = 5;
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields: [], allFields: [] };
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [], workScopes: [{ value: 'all', label: 'Tất cả công việc' }] };
    else if (path.includes('/countdown') || path.endsWith('/assistant/status')) data = {};
    const isCount = path.endsWith('/admin/proposal-requests')
      && url.searchParams.get('work_scope') === 'all'
      && url.searchParams.get('limit') === '1';
    await route.fulfill({ json: { success: true, data, pagination: {
      page: 1, limit: 20, total: isCount ? total : 0, totalPages: 1
    } } });
  });
  await page.goto('/admin/proposals');
  const tab = page.getByRole('tab', { name: /Các đề xuất cần thực hiện/ });
  await expect(tab.locator('.badge')).toHaveText('5');
  await tab.click();
  await expect(page.getByText('0 yêu cầu đang mở')).toBeVisible();
  await expect(tab.locator('.badge')).toHaveText('5');
  total = 7;
  await page.evaluate(() => window.dispatchEvent(new Event('proposal:task-counts-changed')));
  await expect(tab.locator('.badge')).toHaveText('7');
  total = 0;
  await page.evaluate(() => window.dispatchEvent(new Event('proposal:task-counts-changed')));
  await expect(tab.locator('.badge')).toHaveCount(0);
});

test('proposal tabs search and combine multiple filters before pagination', async ({ page }) => {
  const errors = [];
  const queries = [];
  page.on('pageerror', error => errors.push(error.message));
  const options = [
    { value: 'PENDING', label: 'Đang đề xuất' },
    { value: 'GRADING', label: 'Đang đánh giá' },
    { value: 'APPROVED', label: 'Đã duyệt BCĐX' },
    { value: 'CANCELLED', label: 'Đã hủy' }
  ];
  const fields = [
    { id: 1, key: 'ma_de_xuat', field_key: 'ma_de_xuat', label: 'Mã đề xuất', type: 'text', visible: true },
    { id: 2, key: 'status', field_key: 'status', label: 'Trạng thái', type: 'select', options, visible: true, filterable: true },
    { id: 3, key: 'mo_hinh_dau_tu', type: 'select', options: [{ value: 'NQ', label: 'Nhượng quyền' }, { value: 'LK', label: 'Liên kết' }] },
    { id: 4, key: 'province', type: 'select', options: [{ value: 'Hà Nội', label: 'Hà Nội' }, { value: 'Đà Nẵng', label: 'Đà Nẵng' }] },
    { id: 5, key: 'vung_mien', type: 'select', options: [{ value: 'Bac', label: 'Miền Bắc' }, { value: 'Nam', label: 'Miền Nam' }] }
  ];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (path.includes('/field-definitions/entity/')) data = fields;
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields, allFields: fields };
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.endsWith('/filter-options')) data = {
      owners: [{ id: 10, name: 'Người A' }, { id: 11, name: 'Người B' }],
      managers: [{ id: 20, name: 'Quản lý A' }, { id: 21, name: 'Quản lý B' }],
      workScopes: [{ value: 'all', label: 'Tất cả công việc' }, { value: 'mine', label: 'Công việc của tôi' }]
    };
    else if (path.endsWith('/admin/proposals') || path.endsWith('/admin/proposal-requests')) {
      queries.push({ path, params: url.searchParams });
      data = path.endsWith('/admin/proposals')
        ? [{ id: 77, ma_de_xuat: 'DX-77', status: 'PENDING', user_id: 1, custom_data: {} }]
        : [{ id: 3, proposal_id: 77, ma_de_xuat: 'DX-77', request_type: 'UPDATE_INFO', proposal_status: 'PENDING' }];
    }
    else if (path.includes('/countdown') || path.endsWith('/assistant/status')) data = {};
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      success: true, data, pagination: { page: Number(url.searchParams.get('page') || 1), total: 45, totalPages: 3, limit: 20 }
    }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test-token'));
  const latest = (suffix) => queries.filter(q => q.path.endsWith(suffix)).at(-1)?.params;
  const choose = async (label, selections) => {
    const control = page.getByRole('button', { name: label, exact: true });
    await control.click();
    const dropdown = control.locator('..');
    for (const [search, option] of selections) {
      await dropdown.getByPlaceholder('Tìm kiếm...').fill(search);
      await dropdown.getByText(option, { exact: true }).click();
    }
    await control.click();
  };

  await page.goto('/admin/proposals');
  await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
  await choose('Tất cả trạng thái', [['danh gia', '2. Đang đánh giá quy hoạch và pháp lý'], ['moi de', '1. Mới đề xuất']]);
  await choose('Tất cả tỉnh/thành', [['ha noi', 'Hà Nội'], ['da nang', 'Đà Nẵng']]);
  await expect.poll(() => latest('/admin/proposals')?.getAll('status')).toEqual(['GRADING', 'PENDING']);
  await expect.poll(() => latest('/admin/proposals')?.getAll('province')).toEqual(['Hà Nội', 'Đà Nẵng']);
  await page.getByRole('button', { name: 'Sau', exact: true }).click();
  await expect.poll(() => latest('/admin/proposals')?.get('page')).toBe('2');
  expect(latest('/admin/proposals').getAll('status')).toEqual(['GRADING', 'PENDING']);
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect.poll(() => latest('/admin/proposals')?.getAll('status')).toEqual([]);

  await page.goto('/admin/proposals?tab=requests');
  await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
  await choose('Tất cả loại yêu cầu', [['cap nhat', 'Yêu cầu cập nhật thông tin'], ['bo sung', 'Yêu cầu bổ sung thông tin']]);
  await choose('Tất cả người phụ trách', [['quan ly a', 'Quản lý A'], ['quan ly b', 'Quản lý B']]);
  await expect.poll(() => latest('/admin/proposal-requests')?.getAll('type')).toEqual(['UPDATE_INFO', 'SUPPLEMENT']);
  await expect.poll(() => latest('/admin/proposal-requests')?.getAll('manager_user_id')).toEqual(['20', '21']);

  await page.goto('/admin/proposals?tab=completed');
  await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
  await choose('Tất cả trạng thái đề xuất', [['duyet', '14. Đã duyệt BCĐX'], ['huy', 'Đã hủy']]);
  await choose('Tất cả mô hình đầu tư', [['nhuong', 'Nhượng quyền'], ['lien ket', 'Liên kết']]);
  await expect.poll(() => latest('/admin/proposals')?.get('statuses')).toBe('APPROVED,CANCELLED');
  await expect.poll(() => latest('/admin/proposals')?.getAll('model')).toEqual(['NQ', 'LK']);
  expect(latest('/admin/proposals').get('signed_approval_only')).toBe('1');
  await choose('Lọc trạng thái quy trình', [['duyet', '14. Đã duyệt BCĐX']]);
  await expect.poll(() => latest('/admin/proposals')?.getAll('status')).toEqual(['APPROVED']);
  expect(latest('/admin/proposals').get('statuses')).toBe('APPROVED,CANCELLED');
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect.poll(() => latest('/admin/proposals')?.getAll('status')).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin/proposals');
  await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
  await choose('Tất cả tỉnh/thành', [['ha noi', 'Hà Nội'], ['da nang', 'Đà Nẵng']]);
  await page.locator('dialog').getByRole('button', { name: 'Áp dụng', exact: true }).click();
  await expect.poll(() => latest('/admin/proposals')?.getAll('province')).toEqual(['Hà Nội', 'Đà Nẵng']);
  expect(errors).toEqual([]);
});

test('proposal exports use the applied filters for all export formats', async ({ page }) => {
  const lists = [];
  const exports = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const fields = [
    { key: 'owner_name', field_key: 'owner_name', label: 'Tên liên hệ', type: 'text', visible: true, filterable: true },
    { key: 'status', field_key: 'status', label: 'Trạng thái', type: 'select', visible: true, filterable: true,
      options: [{ value: 'PENDING', label: 'Mới đề xuất' }, { value: 'GRADING', label: 'Đang đánh giá' }] },
    { key: 'province', type: 'select', options: [{ value: 'Hà Nội', label: 'Hà Nội' }, { value: 'Đà Nẵng', label: 'Đà Nẵng' }] }
  ];
  await page.addInitScript(() => localStorage.setItem('token', 'ui-test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.includes('/admin/excel/export/station_proposals')) {
      exports.push(url);
      return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'test workbook' });
    }
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (path.includes('/field-definitions/entity/')) data = fields;
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields, allFields: fields };
    else if (path.endsWith('/admin/excel/views')) data = [
      { id: 8, name: 'Bộ cột A', usage: 'table' }, { id: 9, name: 'Bộ cột B', usage: 'excel_full' }
    ];
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [] };
    else if (path.endsWith('/admin/proposals/duplicates')) data = {
      duplicate_proposal_ids: [], duplicate_station_ids: [], pairs: []
    };
    else if (path.endsWith('/admin/proposals')) {
      lists.push(url);
      if (url.searchParams.get('search') === 'FAIL') {
        return route.fulfill({ status: 500, json: { success: false, message: 'Không thể tải danh sách' } });
      }
      data = [{ id: 77, owner_name: 'Khach', status: 'PENDING', user_id: 1, custom_data: {} }];
    } else if (path.includes('/countdown') || path.endsWith('/assistant/status')) data = {};
    return route.fulfill({ json: { success: true, data, pagination: { page: 1, limit: 20, total: 45, totalPages: 3 } } });
  });
  await page.goto('/admin/proposals');
  const exportButton = page.getByRole('button', { name: 'Export', exact: true });
  await expect(exportButton).toBeEnabled();
  await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
  const province = page.getByRole('button', { name: 'Tất cả tỉnh/thành', exact: true });
  await province.click();
  await province.locator('..').getByText('Hà Nội', { exact: true }).click();
  await province.locator('..').getByText('Đà Nẵng', { exact: true }).click();
  await province.click();
  const search = page.getByPlaceholder('Tìm theo tên, địa chỉ, SĐT, mã đề xuất...');
  await search.fill('DX-77');
  await expect(exportButton).toBeDisabled();
  await expect.poll(() => lists.at(-1)?.searchParams.get('search')).toBe('DX-77');
  const column = page.getByPlaceholder('Lọc toàn bộ...').first();
  await column.fill('Khach');
  await expect(exportButton).toBeDisabled();
  await expect.poll(() => lists.at(-1)?.searchParams.get('filters')).toBe('{"owner_name":"Khach"}');
  await expect(exportButton).toBeEnabled();

  const expected = new URLSearchParams(lists.at(-1).search);
  ['page', 'limit', 'prioritize_workflow'].forEach(key => expected.delete(key));
  const chooseExport = async (label, check) => {
    await exportButton.click();
    const count = exports.length;
    await page.getByRole('button', { name: label }).click();
    await expect.poll(() => exports.length).toBeGreaterThan(count);
    const actual = new URLSearchParams(exports[count].search);
    check(actual, exports[count].pathname);
    ['layout', 'viewIds', 'token'].forEach(key => actual.delete(key));
    expect(actual.toString()).toBe(expected.toString());
  };
  await chooseExport(/Theo form/, params => expect(params.get('layout')).toBe('form'));
  await chooseExport(/Theo mô hình đầu tư/, (_, path) => expect(path).toContain('/by-model'));
  await chooseExport(/Bộ cột A/, params => expect(params.get('viewIds')).toBe('8'));
  await chooseExport(/Tất cả bộ cột/, params => expect(params.get('viewIds')).toBe('8,9'));

  await column.fill('Chưa áp dụng');
  await expect(exportButton).toBeDisabled();
  await page.getByRole('tab', { name: /Các đề xuất cần thực hiện/ }).click();
  await page.getByRole('tab', { name: /Tất cả đề xuất/ }).click();
  await expect(exportButton).toBeEnabled();
  expect(lists.at(-1).searchParams.has('filters')).toBe(false);
  await column.fill('Chờ kiểm tra trùng');
  await page.getByRole('button', { name: 'Check trùng' }).click();
  await expect(page.getByText('Tìm thấy 0 cặp trùng')).toBeVisible();
  await expect(exportButton).toBeEnabled();
  expect(lists.at(-1).searchParams.has('filters')).toBe(false);
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect(column).toBeVisible();
  await search.fill('FAIL');
  await expect(exportButton).toBeDisabled();
  await expect(page.getByText('Không thể tải danh sách')).toBeVisible();
  await expect(exportButton).toBeDisabled();
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect(exportButton).toBeEnabled();
  expect(lists.at(-1).searchParams.has('search')).toBe(false);
  expect(errors).toEqual([]);
});
