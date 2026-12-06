const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });
const station = {
  id: 501, ma_tram: 'TEST-501', proposal_id: 77, status: 'INSTALLING', sub_status: 'NOT_INSTALLED',
  contract_status: 'NOT', infra_power_status: 'NOT', infra_site_status: 'NOT', payment_status: 'DOING',
  deposit_status: 'RECEIVED', edit_token: 'fixture-token', installation_status: 'DOING',
  proposal: { id: 77, custom_data: {} }, permissions: { back_office: true, setup: true, request_early: true },
  contract_files: [], images: [], timeline: [], deployments: [], can_mark_on_station_active: true,
  fulfillment: { items: [], totals: { committed: 2, remaining: 2 }, needs_review: false }
};
const portion = { id: 11, export_id: 8, export_item_id: 9, quantity: 1, pole_name: 'DC60',
  supplier_name: 'Supplier A', stage: 'INSTALLING', sub_status: 'NOT_INSTALLED', installation_status: 'NOT', installation_version: 2 };
const input = (root, label) => root.locator('.form-control').filter({ hasText: label }).locator('input');
const select = (root, label) => root.locator('.form-control').filter({ hasText: label }).locator('select');

test('general ON table displays the estimated time in its current workflow status', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-06T12:00:00+07:00') });
  await setup(page);
  await page.route('**/api/admin/charging-stations?**', route => route.fulfill({
    json: { success: true, data: [{ ...station, status_started_at: '2026-12-05T11:00:00+07:00', status_started_estimated: true }],
      pagination: { page: 1, total: 1, totalPages: 1 } }
  }));
  await page.goto('/admin/on-tram/thong-tin-chung?tab=all');
  await expect(page.getByRole('row').filter({ hasText: 'TEST-501' })).toContainText('Ước tính: 1 ngày');
});

test('ON workflow tables hide elapsed time only for the specified terminal status labels', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-06T12:00:00+07:00'));
  await setup(page);
  const rows = [
    ['INSTALLING', 'NOT_INSTALLED'],
    ['CONFIGURING', 'NOT_CONFIGURED'],
    ['OPERATING', 'ACTIVE'],
    ['OPERATING', 'CONFIGURING'],
    ['CANCELLED', null]
  ].map(([status, sub_status], index) => ({
    ...station, id: 510 + index, ma_tram: `TIME-${index}`, status, sub_status,
    status_started_at: '2026-12-05T11:00:00+07:00', status_started_estimated: true
  }));
  await page.route('**/api/admin/charging-stations?**', route => route.fulfill({
    json: { success: true, data: rows, pagination: { page: 1, total: rows.length, totalPages: 1 } }
  }));
  for (const stage of ['thong-tin-chung', 'khoi-tao-hop-dong', 'xay-dung-ha-tang', 'lap-tru']) {
    await page.goto(`/admin/on-tram/${stage}?tab=all`);
    for (let index = 0; index < rows.length; index++) {
      const row = page.getByRole('row').filter({ hasText: `TIME-${index}` });
      await expect(row).toBeVisible();
      const elapsed = row.getByText('Ước tính: 1 ngày', { exact: true });
      if (index < 2) await expect(elapsed).toBeVisible();
      else await expect(elapsed).toHaveCount(0);
    }
  }
});

for (const stage of ['thong-tin-chung', 'khoi-tao-hop-dong', 'xay-dung-ha-tang', 'giao-tru', 'lap-tru', 'nghiem-thu', 'on-tram']) {
  test(`exports ON Excel with active filters on ${stage}`, async ({ page }) => {
    await setup(page, 'CTV');
    let queries;
    let listQueries;
    await page.route('**/api/admin/charging-stations?**', route => {
      listQueries = new URL(route.request().url()).searchParams;
      return route.fulfill({ json: { success: true, data: [station], pagination: { page: 1, total: 1, totalPages: 1 }, deliverySummary: { total: 0, poles: [] } } });
    });
    await page.route(/\/api\/admin\/charging-stations\/export\?/, async route => {
      queries = new URL(route.request().url()).searchParams;
      expect(route.request().headers().authorization).toBe('Bearer ui-on-management');
      await route.fulfill({
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers: { 'content-disposition': 'attachment; filename="on-fixture.xlsx"' },
        body: 'mock download'
      });
    });
    await page.goto(`/admin/on-tram/${stage}?tab=completed&model=LK&model=NQ&actual_on_from=2026-11-20&station_status=DELIVERING&delivery_status=PARTIAL&contract_status=DONE&priority=1`);
    await page.getByPlaceholder(/Tìm mã trạm/).fill('Hà Nội');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Xuất Excel', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('on-fixture.xlsx');
    expect(queries.get('stage')).toBe(stage);
    expect(queries.get('tab')).toBe('completed');
    expect(queries.get('search')).toBe('Hà Nội');
    expect(queries.getAll('model')).toEqual(['LK', 'NQ']);
    expect(queries.get('actual_on_from')).toBe('2026-11-20');
    expect(queries.get('delivery_status')).toBe('PARTIAL');
    expect(queries.has('contract_status')).toBe(false);
    expect(queries.has('priority')).toBe(false);
    expect(listQueries.get('stage')).toBe(stage);
    expect(listQueries.get('tab')).toBe('completed');
    expect(listQueries.get('search')).toBe('Hà Nội');
    expect(listQueries.getAll('model')).toEqual(['LK', 'NQ']);
    expect(listQueries.get('actual_on_from')).toBe('2026-11-20');
    expect(listQueries.get('delivery_status')).toBe('PARTIAL');
    expect(listQueries.has('contract_status')).toBe(false);
    expect(listQueries.has('priority')).toBe(false);
  });
}

test('detailed ON filters validate draft, persist in URL and update the list', async ({ page }) => {
  const { errors } = await setup(page, 'ADMIN');
  let listQuery;
  await page.route('**/api/admin/charging-stations?**', route => {
    listQuery = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { success: true, data: [station], pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/admin/on-tram/on-tram?tab=all');
  await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
  await page.getByRole('button', { name: 'Mô hình đầu tư', exact: true }).click();
  await page.getByText('Liên kết', { exact: true }).click();
  await page.getByRole('button', { name: 'Mô hình đầu tư', exact: true }).click();
  await page.getByLabel('Ngày ON thực tế từ', { exact: true }).fill('31/02/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect(page.getByRole('alert')).toContainText('ngày hợp lệ');
  await page.getByLabel('Ngày ON thực tế từ', { exact: true }).fill('20/11/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect.poll(() => listQuery?.get('actual_on_from')).toBe('2026-11-20');
  expect(listQuery.getAll('model')).toEqual(['LK']);
  await expect(page).toHaveURL(/model=LK/);
  await page.reload();
  await expect(page.getByRole('button', { name: /Bộ lọc chi tiết \(2\)/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('delivery export date filters list and Excel and shows totals by catalog pole', async ({ page }) => {
  const { errors } = await setup(page, 'ADMIN');
  let listQuery, exportQuery;
  await page.route('**/api/admin/charging-stations?**', route => {
    listQuery = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { success: true, data: [station], pagination: { page: 1, total: 30, totalPages: 2 },
      deliverySummary: { total: 5, poles: [
        { pole_id: 1, name: 'Loại A', charging_type: 'DC', power_kw: 60, quantity: 2 },
        { pole_id: 2, name: 'Loại B', charging_type: 'DC', power_kw: 60, quantity: 3 }
      ] } } });
  });
  await page.route(/\/api\/admin\/charging-stations\/export\?/, route => {
    exportQuery = new URL(route.request().url()).searchParams;
    return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      headers: { 'content-disposition': 'attachment; filename="on.xlsx"' }, body: 'mock download' });
  });
  await page.goto('/admin/on-tram/giao-tru?tab=all');
  const summary = page.getByRole('region', { name: 'Thống kê trụ xuất kho' });
  await expect(summary).toContainText('Tổng số trụ trên phiếu xuất: 5');
  await expect(summary).toContainText('Loại A (DC 60 kW): 2 trụ');
  await expect(summary).toContainText('Loại B (DC 60 kW): 3 trụ');
  await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
  await page.getByLabel('Ngày xuất kho từ', { exact: true }).fill('31/02/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect(page.getByRole('alert')).toContainText('ngày hợp lệ');
  await page.getByLabel('Ngày xuất kho từ', { exact: true }).fill('15/11/2026');
  await page.getByLabel('Ngày xuất kho đến', { exact: true }).fill('16/11/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect.poll(() => listQuery?.get('export_date_from')).toBe('2026-11-15');
  expect(listQuery.get('export_date_to')).toBe('2026-11-16');
  await expect(page).toHaveURL(/export_date_from=2026-11-15/);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Xuất Excel', exact: true }).click();
  await download;
  expect(exportQuery.get('export_date_from')).toBe('2026-11-15');
  expect(exportQuery.get('export_date_to')).toBe('2026-11-16');
  await page.reload();
  await expect(summary).toContainText('Loại B');
  await page.goto('/admin/on-tram/on-tram?tab=all&export_date_from=2026-11-15');
  await expect.poll(() => new URL(page.url()).searchParams.has('export_date_from')).toBe(false);
  await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
  await expect(page.getByLabel('Ngày xuất kho từ', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('ON progress filters follow selected workflow states and clean obsolete URL filters', async ({ page }) => {
  const { errors } = await setup(page, 'ADMIN');
  let listQuery;
  await page.route('**/api/admin/charging-stations?**', route => {
    listQuery = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { success: true, data: [station], pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.goto('/admin/on-tram/on-tram?tab=all&proposal_status=ACTIVE&priority=1&lead_link=yes&proposal_updated_from=2026-11-01&delivery_status=PARTIAL');
  await expect.poll(() => new URL(page.url()).searchParams.has('delivery_status')).toBe(false);
  for (const key of ['proposal_status', 'priority', 'lead_link', 'proposal_updated_from', 'delivery_status']) {
    expect(new URL(page.url()).searchParams.has(key)).toBe(false);
    expect(listQuery.has(key)).toBe(false);
  }
  await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
  for (const label of ['Trạng thái đề xuất', 'Loại ưu tiên', 'Liên kết Lead', 'Hợp đồng', 'Hạ tầng điện',
    'Hạ tầng mặt bằng', 'Tài chính', 'Giao trụ', 'Lắp trụ', 'Nghiệm thu', 'ON trạm']) {
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveCount(0);
  }
  await expect(page.getByLabel('Ngày cập nhật đề xuất từ', { exact: true })).toHaveCount(0);
  for (const label of ['Ngày tạo đề xuất', 'Ngày tạo ON trạm', 'Ngày cập nhật ON trạm',
    'Ngày hiệu lực hợp đồng', 'Ngày dự kiến ON', 'Ngày ON thực tế']) {
    for (const bound of ['từ', 'đến']) await expect(page.getByLabel(`${label} ${bound}`, { exact: true })).toBeVisible();
  }

  const workflow = page.getByRole('button', { name: 'Trạng thái quy trình ON', exact: true });
  await workflow.click();
  await page.getByText('1. Đang hoàn thiện thủ tục', { exact: true }).click();
  await workflow.click();
  for (const label of ['Hợp đồng', 'Hạ tầng điện', 'Hạ tầng mặt bằng', 'Tài chính']) {
    await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Giao trụ', exact: true })).toHaveCount(0);
  await workflow.click();
  await page.getByText('2. Đang giao hàng', { exact: true }).click();
  await workflow.click();
  const contract = page.getByRole('button', { name: 'Hợp đồng', exact: true });
  const delivery = page.getByRole('button', { name: 'Giao trụ', exact: true });
  await expect(contract).toBeVisible();
  await expect(delivery).toBeVisible();
  await contract.click();
  await page.getByText('Đã ký hợp đồng', { exact: true }).click();
  await contract.click();
  await delivery.click();
  await page.getByText('Đã giao một phần', { exact: true }).click();
  await delivery.click();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect.poll(() => listQuery.get('delivery_status')).toBe('PARTIAL');
  expect(listQuery.getAll('station_status')).toEqual(['ONBOARDING', 'DELIVERING']);
  expect(listQuery.get('contract_status')).toBe('DONE');

  await workflow.click();
  await page.getByText('1. Đang hoàn thiện thủ tục', { exact: true }).click();
  await workflow.click();
  await expect(contract).toHaveCount(0);
  await expect(delivery).toBeVisible();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect.poll(() => listQuery.getAll('station_status')).toEqual(['DELIVERING']);
  expect(listQuery.has('contract_status')).toBe(false);
  expect(listQuery.get('delivery_status')).toBe('PARTIAL');
  expect(new URL(page.url()).searchParams.has('contract_status')).toBe(false);
  expect(errors).toEqual([]);
});

test('remaining ON workflow stages expose only their matching progress filter', async ({ page }) => {
  await setup(page, 'ADMIN');
  for (const [status, shown] of [['INSTALLING', 'Lắp trụ'], ['ACCEPTANCE', 'Nghiệm thu'],
    ['CONFIGURING', 'ON trạm'], ['OPERATING', 'ON trạm'], ['CANCELLED', null]]) {
    await page.goto(`/admin/on-tram/giao-tru?tab=all&station_status=${status}`);
    await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
    for (const label of ['Hợp đồng', 'Hạ tầng điện', 'Hạ tầng mặt bằng', 'Tài chính', 'Giao trụ',
      'Lắp trụ', 'Nghiệm thu', 'ON trạm']) {
      const field = page.getByRole('button', { name: label, exact: true });
      if (label === shown) await expect(field).toBeVisible();
      else await expect(field).toHaveCount(0);
    }
  }
});

test('ON integration filter remains available while either configuration or operation is selected', async ({ page }) => {
  await setup(page, 'ADMIN');
  await page.goto('/admin/on-tram/on-tram?tab=all&station_status=CONFIGURING&station_status=OPERATING&on_status=DOING');
  await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
  await expect(page.getByRole('button', { name: 'ON trạm', exact: true })).toBeVisible();
  const workflow = page.getByRole('button', { name: 'Trạng thái quy trình ON', exact: true });
  await workflow.click();
  await page.getByText('5. Đang cấu hình', { exact: true }).click();
  await workflow.click();
  await expect(page.getByRole('button', { name: 'ON trạm', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect.poll(() => new URL(page.url()).searchParams.getAll('station_status')).toEqual(['OPERATING']);
  expect(new URL(page.url()).searchParams.get('on_status')).toBe('DOING');
});

test('filter catalog failure is visible and can be retried', async ({ page }) => {
  await setup(page, 'ADMIN');
  let attempts = 0;
  await page.route('**/api/admin/charging-stations/filter-options', route => {
    attempts++;
    return route.fulfill({ json: attempts === 1 ? { success: false, message: 'Danh mục lỗi' }
      : { success: true, data: { people: [], provinces: [], regions: [], departments: [],
        models: [{ value: 'LK', label: 'Liên kết' }], proposalStatuses: [] } } });
  });
  await page.goto('/admin/on-tram/thong-tin-chung');
  await page.getByRole('button', { name: /Bộ lọc chi tiết/ }).click();
  await expect(page.getByRole('alert')).toContainText('Danh mục lỗi');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mô hình đầu tư', exact: true }).click();
  await expect(page.getByText('Liên kết', { exact: true })).toBeVisible();
});

test('admin can cancel queued ON Sheet jobs with confirmation even when Sheet is disabled', async ({ page }) => {
  await setup(page, 'ADMIN');
  let requests = 0;
  const queue = { pending: 0, processing: 0, failed: 65, cancelled: 0, done: 5 };
  await page.route('**/api/admin/on-station-sheet-sync/**', async route => {
    if (route.request().url().endsWith('/cancel')) {
      expect(route.request().method()).toBe('POST');
      requests++;
      queue.failed = 0;
      queue.cancelled = 65;
      return route.fulfill({ json: { success: true, data: { cancelled: 65 }, message: 'Đã hủy 65 mục đồng bộ' } });
    }
    return route.fulfill({ json: { success: true, data: { configured: false, queue } } });
  });
  await page.goto('/admin/on-tram/thong-tin-chung');
  await expect(page.getByRole('button', { name: 'Đồng bộ Sheet trạm ON', exact: true })).toBeDisabled();
  const cancel = page.getByRole('button', { name: 'Hủy đồng bộ đang chờ', exact: true });
  await cancel.click();
  await expect(page.getByText('Hiện có 65 mục đang chờ hoặc thất bại.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
  expect(requests).toBe(0);
  await cancel.click();
  await page.getByRole('button', { name: 'Xác nhận hủy đồng bộ', exact: true }).click();
  await expect(page.getByText('Đã hủy đồng bộ: 65', { exact: true })).toBeVisible();
  await expect(page.getByText('Có 65 mục đồng bộ chưa thành công.', { exact: true })).toHaveCount(0);
  await expect(cancel).toHaveCount(0);
  expect(requests).toBe(1);
});

async function setup(page, role = 'SUPER_ADMIN', department = 'Phòng Setup và Vận hành') {
  const errors = [];
  const mutations = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    let data = {};
    if (request.method() !== 'GET') {
      mutations.push({ path: pathname, data: request.postDataJSON() });
      data = station;
    } else if (pathname.endsWith('/auth/me')) {
      data = { user: { id: 1, full_name: 'UI Fixture', role, custom_data: { department } } };
    } else if (pathname.endsWith('/users/options/all')) data = [];
    else if (pathname.endsWith('/charging-stations/filter-options')) data = {
      people: [{ value: '4', label: 'Người đề xuất' }],
      departments: [{ value: 'Kinh doanh', label: 'Kinh doanh' }],
      provinces: [{ value: 'Hà Nội', label: 'Hà Nội' }],
      regions: [{ value: 'Bac', label: 'Miền Bắc' }],
      models: [{ value: 'LK', label: 'Liên kết' }, { value: 'NQ', label: 'Nhượng quyền' }],
      proposalStatuses: [{ value: 'ACTIVE', label: 'Đã ON' }]
    };
    else if (pathname.endsWith('/shipping-carriers')) data = [{ id: 1, name: 'Carrier A', active: 1, used: 0 }];
    else if (pathname.endsWith('/501/deployments')) data = [portion];
    else if (pathname.endsWith('/501/fulfillment')) data = {
      items: [{ id: 1, commitment_id: 1, pole_id: 1, name: 'DC60', committed_quantity: 2, remaining_quantity: 2 }],
      pole_requirements: [{ pole_id: 1, name: 'DC60', committed_quantity: 2, remaining_quantity: 2 }],
      shipping_options: [
        { id: '1:1', pole_id: 1, supplier_id: 1, supplier_name: 'Supplier A', stock_quantity: 5, remaining_quantity: 2 },
        { id: '1:2', pole_id: 1, supplier_id: 2, supplier_name: 'Supplier B', stock_quantity: 3, remaining_quantity: 2 }
      ],
      shipments: [{ id: 8, carrier: 'Carrier A', transport_status: 'SHIPPING', items: [{ id: 9, name: 'DC60', quantity: 2, received_quantity: 0 }] }],
      totals: { committed: 2, remaining: 2 }
    };
    else if (pathname.endsWith('/charging-stations/501')) data = station;
    else if (pathname.endsWith('/charging-stations')) data = [station];
    else if (pathname.endsWith('/activity')) data = [{
      id: 1, action: 'installation_updated', actor_name: 'Setup lịch sử',
      created_at: '2026-11-16T08:00:00+07:00', reject_reason: 'Đã bắt đầu lắp',
      pole_name: 'DC60', export_id: 8, changed_fields: { installation_status: { old: 'NOT', new: 'DOING' } }
    }];
    else if (/\/warehouse\/|\/suppliers/.test(pathname)) data = [];
    if (role === 'SALES' && pathname.endsWith('/charging-stations/501')) data = { ...station, permissions: { setup: true } };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data,
      pagination: { page: 1, total: 1, totalPages: 1 }, deliverySummary: { total: 0, poles: [] } }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'ui-on-management'));
  return { errors, mutations };
}

for (const role of ['ADMIN', 'SALES']) {
  test(`Back Office ${role} can access ON management actions`, async ({ page }) => {
    const { errors } = await setup(page, role, 'Back Office');
    await page.goto('/admin/on-tram/thong-tin-chung');
    await page.getByRole('button', { name: 'Thao tác khác TEST-501' }).click();
    await expect(page.getByRole('menuitem', { name: 'Sửa', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Xóa ON trạm', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Sửa', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sửa ON trạm · TEST-501' })).toBeVisible();
    await page.goto('/admin/on-tram/nghiem-thu');
    await expect(page.getByRole('button', { name: 'Nghiệm thu hàng loạt' })).toBeVisible();
    await page.goto('/admin/on-tram/giao-tru');
    await expect(page.getByRole('button', { name: 'Đổi trạng thái', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('ordinary ADMIN does not receive ON management actions', async ({ page }) => {
  await setup(page, 'ADMIN', 'Phòng khác');
  await page.goto('/admin/on-tram/nghiem-thu');
  await expect(page.getByRole('button', { name: 'Nghiệm thu hàng loạt' })).toHaveCount(0);
  await page.goto('/admin/on-tram/giao-tru');
  await expect(page.getByRole('button', { name: 'Đổi trạng thái', exact: true })).toHaveCount(0);
});

test('all ON list stages show proposal context without changing nested tables', async ({ page }) => {
  const { errors } = await setup(page);
  const record = {
    ...station, mo_hinh_dau_tu: 'NQ', chot_so_luong_tru: [{ mo_hinh: 'NQ', so_luong: 2, loai_tru: 'DC60' }],
    province: 'Hà Nội', latitude: 0, longitude: 106.25,
    user_id: 3, user_name: 'Tài khoản tạo', nguoi_de_xuat: { id: 4, label: 'Người đề xuất' },
    owner_department: 'Kinh doanh', nguoi_phu_trach: { id: 5, label: 'Phụ trách' },
    nguoi_giao_phu_trach: { id: 6, label: 'Giám đốc' }
  };
  await page.route('**/api/admin/charging-stations?**', route => route.fulfill({ json: {
    success: true, data: [record], pagination: { page: 1, total: 1, totalPages: 1 }, deliverySummary: { total: 0, poles: [] }
  } }));
  for (const stage of ['thong-tin-chung', 'khoi-tao-hop-dong', 'xay-dung-ha-tang', 'giao-tru', 'lap-tru', 'nghiem-thu', 'on-tram']) {
    await page.goto(`/admin/on-tram/${stage}?tab=all`);
    const table = page.locator('table').first();
    for (const label of ['Mô hình đầu tư', 'Quy mô trụ chốt', 'Tỉnh/Thành phố', 'Vĩ độ', 'Kinh độ',
      'Người đề xuất', 'Phòng ban đề xuất', 'Người phụ trách', 'Giám đốc TTKD']) {
      await expect(table.getByRole('columnheader', { name: label, exact: true })).toHaveCount(1);
    }
    const row = table.locator('tbody tr').first();
    for (const value of ['Nhượng quyền', 'DC60', 'Hà Nội', '106.25', 'Người đề xuất', 'Kinh doanh', 'Phụ trách', 'Giám đốc']) {
      await expect(row.getByText(value, { exact: false }).first()).toBeVisible();
    }
    await expect(row.getByText('0', { exact: true }).first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('contract completion calculates expected ON date and validates nonnegative integer days', async ({ page }) => {
  const { errors, mutations } = await setup(page);
  await page.route('**/api/admin/charging-stations?**', route => route.fulfill({ json: {
    success: true, data: [{ ...station, contract_file_id: 12, contract_effective_date: '2028-02-28' }],
    pagination: { page: 1, total: 1, totalPages: 1 }
  } }));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Chưa ký', exact: true }).click();
  const modal = page.locator('.modal-box').filter({ has: page.getByRole('heading', { name: 'Cập nhật hợp đồng — TEST-501' }) });
  const days = modal.getByRole('spinbutton', { name: 'Số ngày dự kiến ON trạm' });
  const date = modal.getByLabel('Ngày dự kiến ON trạm', { exact: true });
  await expect(days).toHaveCount(0);
  await modal.getByLabel('Trạng thái hợp đồng', { exact: true }).selectOption('DONE');
  await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(modal.getByRole('alert')).toContainText('số hợp đồng');
  expect(mutations).toEqual([]);
  await modal.getByLabel('Số hợp đồng', { exact: true }).fill('HD-01');
  await expect(days).toHaveValue('90');
  await expect(date).toHaveText('28/05/2028');
  await modal.getByLabel('Thời hạn hợp đồng (năm)', { exact: true }).fill('1');
  await days.fill('1');
  await expect(date).toHaveText('29/02/2028');
  await modal.getByLabel('Ngày hiệu lực hợp đồng', { exact: true }).fill('2027-12-31');
  await expect(date).toHaveText('01/01/2028');
  for (const invalid of ['', '-1', '1.5', '999999999999999999']) {
    await days.fill(invalid);
    await expect(date).toHaveText('—');
    await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('số nguyên không âm');
    expect(mutations).toEqual([]);
  }
  await days.fill('0');
  await expect(date).toHaveText('31/12/2027');
  await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(modal).toBeHidden();
  expect(mutations).toHaveLength(1);
  expect(mutations[0].data).toMatchObject({
    file_ids: [12], contract_number: 'HD-01', contract_effective_date: '2027-12-31', contract_expiry_date: '2028-12-31',
    expected_on_days: 0, expected_status: 'NOT'
  });
  expect(errors).toEqual([]);
});

test('contract modal retains saved expected ON days and resets unsaved edits on reopen', async ({ page }) => {
  const { errors, mutations } = await setup(page);
  await page.route('**/api/admin/charging-stations?**', route => route.fulfill({ json: {
    success: true, data: [{ ...station, contract_status: 'DONE', contract_file_id: 12,
      contract_number: 'OLD-01', contract_effective_date: '2026-11-22', contract_expiry_date: '2027-11-22', expected_on_days: 30 }],
    pagination: { page: 1, total: 1, totalPages: 1 }
  } }));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  const open = page.getByRole('button', { name: 'Hợp đồng: Đã ký xong', exact: true });
  await open.click();
  const modal = page.locator('.modal-box').filter({ has: page.getByRole('heading', { name: 'Cập nhật hợp đồng — TEST-501' }) });
  const days = modal.getByRole('spinbutton', { name: 'Số ngày dự kiến ON trạm' });
  await expect(modal.getByLabel('Số hợp đồng', { exact: true })).toHaveValue('OLD-01');
  await expect(days).toHaveValue('30');
  await expect(modal.getByLabel('Ngày dự kiến ON trạm', { exact: true })).toHaveText('22/12/2026');
  await days.fill('7');
  await modal.getByRole('button', { name: 'Hủy', exact: true }).click();
  await open.click();
  await expect(days).toHaveValue('30');
  await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(modal).toBeHidden();
  expect(mutations[0].data.expected_on_days).toBe(30);
  expect(errors).toEqual([]);
});

for (const width of [1366, 390]) {
  test(`overview opens full edit page and saves one audited payload at ${width}px`, async ({ page }) => {
    const { errors, mutations } = await setup(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/admin/on-tram/thong-tin-chung');
    await page.getByRole('button', { name: 'Thao tác khác TEST-501' }).click();
    await page.getByRole('menuitem', { name: 'Sửa', exact: true }).click();
    await expect(page).toHaveURL(/\/501\/edit$/);
    await expect(page.getByRole('heading', { name: 'Sửa ON trạm · TEST-501' })).toBeVisible();
    await expect(page.getByText('Trạng thái quy trình: 3. Đang lắp đặt', { exact: true })).toBeVisible();
    await expect(input(page, 'Mã trạm trên CMS')).toBeVisible();
    await select(page, 'Trạng thái hợp đồng').selectOption('DONE');
    await page.locator('label').filter({ hasText: /^Lý do điều chỉnh/ }).locator('textarea').fill('Điều chỉnh hồ sơ');
    await page.getByRole('button', { name: 'Lưu thông tin', exact: true }).click();
    await expect(page).toHaveURL(/\/thong-tin-chung\/501$/);
    const saved = mutations.find(item => item.path.endsWith('/charging-stations/501'));
    expect(saved.data.contract_status).toBe('DONE');
    expect(saved.data.expected_token).toBe('fixture-token');
    expect(saved.data).not.toHaveProperty('id');
    expect(saved.data).not.toHaveProperty('ma_tram');
    expect(errors).toEqual([]);
  });
}

test('overview status modal exposes all statuses and requires CMS/date for ON', async ({ page }) => {
  const { errors, mutations } = await setup(page);
  await page.goto('/admin/on-tram/thong-tin-chung');
  await expect(page.getByText('3. Đang lắp đặt', { exact: true })).toBeVisible();
  await expect(page.getByText('Chưa lắp đặt', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Thao tác khác TEST-501' }).click();
  await page.getByRole('menuitem', { name: 'Đổi trạng thái', exact: true }).click();
  const modal = page.locator('.modal-box').filter({ has: page.getByRole('heading', { name: 'Đổi trạng thái ON trạm' }) });
  await expect(modal.locator('select option')).toHaveText([
    'Chọn trạng thái', '1. Đang hoàn thiện thủ tục', '2. Đang giao hàng', '3. Đang lắp đặt',
    '4. Đang nghiệm thu', '5. Đang cấu hình', '6. Đang hoạt động', 'Đã hủy'
  ]);
  await modal.locator('select').selectOption('OPERATING');
  await modal.locator('textarea').fill('Hoàn tất bằng ghi đè');
  await expect(modal.getByRole('button', { name: 'Xác nhận', exact: true })).toBeDisabled();
  await input(modal, 'Mã trạm trên CMS').fill('CMS-TEST');
  await input(modal, 'Ngày ON thực tế').fill('2026-11-13');
  await modal.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(modal).toBeHidden();
  expect(mutations.find(item => item.path.endsWith('/status')).data).toMatchObject({
    to_status: 'OPERATING', expected_token: 'fixture-token', cms_station_code: 'CMS-TEST', on_date: '2026-11-13'
  });
  expect(errors).toEqual([]);
});

test('detail history numbers workflow codes without numbering substatuses or rewriting saved text', async ({ page }) => {
  const { errors } = await setup(page);
  await page.route('**/api/admin/charging-stations/501', route => route.fulfill({ json: {
    success: true, data: { ...station, timeline: [
      { id: 1, action: 'status_changed', from_status: 'INSTALLING', to_status: 'CONFIGURING',
        changed_fields: { status: { old: 'INSTALLING', new: 'CONFIGURING' },
          sub_status: { old: 'NOT_CONFIGURED', new: 'CONFIGURING' } } },
      { id: 2, action: 'status_changed', from_status: 'ONBOARDING', to_status: 'DELIVERING' },
      { id: 3, action: 'updated', changed_fields: { note: { label: 'Ghi chú', old: null, new: 'Đang lắp đặt' } } }
    ] }
  } }));
  await page.goto('/admin/on-tram/thong-tin-chung/501');
  await expect(page.getByText('3. Đang lắp đặt', { exact: true })).toBeVisible();
  await expect(page.getByText('Chưa lắp đặt', { exact: true })).toBeVisible();
  await expect(page.getByText('Trạng thái quy trình: 3. Đang lắp đặt → 5. Đang cấu hình', { exact: false })).toBeVisible();
  await expect(page.getByText('Trạng thái chi tiết: Chưa cấu hình → Đang cấu hình', { exact: false })).toBeVisible();
  await expect(page.getByText('Trạng thái quy trình: 1. Đang hoàn thiện thủ tục → 2. Đang giao hàng', { exact: true })).toBeVisible();
  await expect(page.getByText('Ghi chú: — → Đang lắp đặt', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('shipping groups poles with supplier/carrier selectors and accepts future export dates', async ({ page }) => {
  const { errors, mutations } = await setup(page);
  await page.goto('/admin/on-tram/giao-tru');
  await page.getByRole('button', { name: 'Các phần trụ / thao tác' }).click();
  await expect(page.getByRole('button', { name: 'Đã nhận đơn', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Xuất trụ theo số lượng', exact: true }).click();
  const modal = page.locator('body > .modal').filter({ has: page.getByRole('heading', { name: 'Tạo phiếu xuất kho', exact: true }) });
  await input(modal, 'Số lượng').fill('1');
  await select(modal, 'Nhà cung cấp').selectOption('2');
  await select(modal, 'Đơn vị vận chuyển').selectOption('1');
  await input(modal, 'Ngày xuất kho').fill('2027-01-01');
  await modal.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  await expect(modal).toBeHidden();
  const payload = mutations.find(item => item.path.endsWith('/shipments')).data;
  expect(payload).toMatchObject({ carrier_id: '1', export_date: '2027-01-01',
    items: [{ pole_id: 1, supplier_id: 2, quantity: 1 }] });
  expect(payload.request_id).toBeTruthy();
  expect(errors).toEqual([]);
});

for (const role of ['SUPER_ADMIN', 'SALES']) {
  test(`installation badge opens received portions with status/note and saves for ${role}`, async ({ page }) => {
    const { errors, mutations } = await setup(page, role);
    await page.goto('/admin/on-tram/lap-tru');
    await expect(page.getByRole('columnheader', { name: 'Trạng thái quy trình', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Trạng thái lắp trụ', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Các phần trụ / thao tác' })).toHaveCount(0);
    await page.getByRole('button', { name: /Đang lắp trụ/ }).click();
    const modal = page.locator('body > .modal').filter({ has: page.getByRole('heading', { name: 'Lắp trụ · TEST-501' }) });
    await expect(modal.getByText('DC60 · Supplier A · 1 trụ', { exact: true })).toBeVisible();
    await expect(modal.getByRole('cell', { name: 'Setup lịch sử', exact: true })).toBeVisible();
    await expect(modal.getByRole('cell', { name: 'Đã bắt đầu lắp', exact: true })).toBeVisible();
    expect(await modal.evaluate(element => {
      const history = element.querySelector('section[aria-label="Lịch sử thay đổi trạng thái"]');
      const buttons = [...element.querySelectorAll('button')].filter(button => ['Hủy', 'Lưu'].includes(button.textContent.trim()));
      return history === history.parentElement.lastElementChild && buttons.length === 2
        && buttons.every(button => button.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    expect(await modal.locator('.modal-box').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(1000);
    const status = modal.getByLabel('Trạng thái phần 11');
    await expect(status.locator('option[value=DONE]')).not.toBeDisabled();
    await status.selectOption('DOING');
    await input(modal, 'Ghi chú').fill('Đang triển khai');
    await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(modal).toBeHidden();
    expect(mutations.find(item => item.path.endsWith('/installation')).data.items).toEqual([
      { id: 11, status: 'DOING', note: 'Đang triển khai', expected_version: 2 }
    ]);
    expect(errors).toEqual([]);
  });
}

test('SUPER_ADMIN manages carriers without exposing an unsupported Excel export', async ({ page }) => {
  const { errors, mutations } = await setup(page);
  await page.goto('/admin/kho?tab=carriers');
  await expect(page.getByRole('tab', { name: 'Đơn vị vận chuyển', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xuất Excel', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Thêm đơn vị vận chuyển', exact: true }).click();
  const modal = page.locator('.modal-box').filter({ has: page.getByRole('heading', { name: 'Thêm đơn vị vận chuyển', exact: true }) });
  await input(modal, 'Tên đơn vị vận chuyển').fill('Carrier B');
  await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(modal).toBeHidden();
  expect(mutations.find(item => item.path.endsWith('/shipping-carriers')).data).toMatchObject({ name: 'Carrier B', active: true });
  expect(errors).toEqual([]);
});
