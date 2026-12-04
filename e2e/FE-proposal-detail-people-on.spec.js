const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

test('grading detail shows user names and opens only authorized profiles', async ({ page }) => {
  const requests = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('token', 'proposal-people-test'));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 3, role: 'NPP' } };
    else if (path.endsWith('/proposal-grading/101')) data = {
      proposal: { id: 101, status: 'GRADING', user_id: 3, user_name: 'Người đề xuất',
        nguoi_de_xuat: { id: 3, label: 'Người đề xuất' },
        sales_quan_ly: { id: 2, label: 'Quản lý' }, nguoi_phu_trach: { id: 99 }, custom_data: {} },
      fieldDefinitions: [
        { key: 'nguoi_de_xuat', label: 'Người đề xuất', type: 'user', status: 'active' },
        { key: 'sales_quan_ly', label: 'Người quản lý', type: 'user', status: 'active' },
        { key: 'nguoi_phu_trach', label: 'Người phụ trách', type: 'user', status: 'active' }
      ],
      userDetailAccess: { 3: true, 2: false }, permissions: {}, progress: { requests: [], activity: [] }
    };
    else if (path.endsWith('/admin/users/3')) data = { id: 3, full_name: 'Người đề xuất', role: 'NPP' };
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/admin/proposals/danh-gia-quy-hoach/101');
  await expect(page.getByRole('button', { name: 'Người đề xuất', exact: true })).toBeVisible();
  await expect(page.getByText('Quản lý', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Quản lý', exact: true })).toHaveCount(0);
  await expect(page.getByText('User #99', { exact: true })).toBeVisible();
  await expect(page.getByText('{"id":', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Người đề xuất', exact: true }).click();
  await expect.poll(() => requests.includes('/api/admin/users/3')).toBe(true);
  expect(errors).toEqual([]);
});

for (const [pagePath, apiPath] of [
  ['/admin/proposals/yeu-cau-cham-diem-lai/101', '/proposal-reviews/101'],
  ['/admin/proposals/danh-gia-layout/101', '/proposal-layouts/101'],
  ['/admin/proposals/lap-to-trinh/101', '/proposal-reports/101'],
  ['/admin/proposals/duyet-bcdx/101', '/proposal-approvals/101']
]) {
  test(`${pagePath} displays people with account access enforced`, async ({ page }) => {
    const userRequests = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const fields = [
      { key: 'nguoi_phu_trach', label: 'Người phụ trách', type: 'user', status: 'active' },
      { key: 'sales_quan_ly', label: 'Người quản lý', type: 'user', status: 'active' },
      { key: 'nguoi_de_xuat', label: 'Người đề xuất', type: 'user', status: 'active' }
    ];
    const access = { 2: false, 3: true };
    const proposal = { id: 101, status: 'PROPOSAL_REPORT_REVIEWING', ma_de_xuat: 'DX-101',
      nguoi_phu_trach: { id: 3, label: 'Nhân viên phụ trách' },
      sales_quan_ly: { id: 2, label: 'Quản lý cấp trên' },
      nguoi_de_xuat: '{"id":99}', custom_data: {}, userDetailAccess: access,
      progress: { requests: [], activity: [] }, permissions: {}, revision_requests: [] };
    await page.addInitScript(() => localStorage.setItem('token', 'proposal-people-test'));
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      let data = [];
      if (path.endsWith('/auth/me')) data = { user: { id: 3, role: 'ADMIN', custom_data: { department: 'Back Office' } } };
      else if (path.endsWith('/field-definitions/entity/station_proposals')) data = fields;
      else if (path.endsWith('/proposal-reports/101/documents')) data = { documents: [] };
      else if (path.endsWith('/signature-config')) data = { documents: [] };
      else if (path.endsWith('/admin/users/3')) { userRequests.push(path); data = { id: 3, full_name: 'Nhân viên phụ trách', role: 'SALES' }; }
      else if (path.endsWith(apiPath)) {
        data = apiPath.includes('approvals') ? proposal : {
          proposal, fieldDefinitions: fields, userDetailAccess: access,
          progress: proposal.progress, requests: [], permissions: {}
        };
      }
      await route.fulfill({ json: { success: true, data } });
    });
    await page.goto(pagePath);
    await expect(page.getByRole('button', { name: 'Nhân viên phụ trách', exact: true })).toBeVisible();
    await expect(page.getByText('Quản lý cấp trên', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Quản lý cấp trên', exact: true })).toHaveCount(0);
    await expect(page.getByText('User #99', { exact: true })).toBeVisible();
    await expect(page.getByText('{"id":', { exact: false })).toHaveCount(0);
    await page.getByRole('button', { name: 'Nhân viên phụ trách', exact: true }).click();
    await expect.poll(() => userRequests.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
}

for (const state of ['available', 'missing', 'forbidden']) {
  test(`proposal detail formats money and shows ON state: ${state}`, async ({ page }) => {
    const errors = [];
    const writes = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('token', 'proposal-on-test'));
    await page.route('**/api/**', async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (!['GET', 'HEAD'].includes(request.method())) writes.push(path);
      let data = [];
      const station = { id: 50, proposal_id: 101, ma_tram: 'ON-50', status: 'ONBOARDING',
        contract_status: 'DOING', contract_number: 'HD-01', infra_power_status: 'DONE',
        fulfillment: { items: [], shipments: [], pole_requirements: [] },
        deployments: [{ id: 11, pole_name: 'DC60', supplier_name: 'Nhà cung cấp',
          quantity: 1, stage: 'INSTALLING', sub_status: 'NOT_INSTALLED', installation_status: 'NOT' }],
        proposal: { id: 101 }, timeline: [] };
      if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
      else if (path.endsWith('/admin/proposals/101/charging-station')) {
        if (state === 'forbidden') return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền xem ON trạm này' } });
        data = state === 'available' ? station : null;
      } else if (path.endsWith('/admin/proposals/101')) data = {
        id: 101, status: 'PENDING', user_id: 1, investment_cost: '1234567.89',
        dat_coc: 1000000, owner_phone: '0123456789', mo_hinh_dau_tu: 'NQ_LK',
        chi_phi_lk: [{ loai_chi_phi: 'Vận chuyển', so_tien: '1234567.89' }],
        custom_data: {}, progress: { requests: [], activity: [] }, permissions: {}
      };
      else if (path.endsWith('/field-definitions/entity/station_proposals')) data = [
        { key: 'investment_cost', label: 'Chi phí đầu tư', type: 'number', status: 'active' },
        { key: 'dat_coc', label: 'Đặt cọc', type: 'number', status: 'active' },
        { key: 'owner_phone', label: 'SĐT', type: 'phone', status: 'active' },
        { key: 'chi_phi_lk', label: 'Chi phí liên kết', type: 'table', status: 'active',
          source_config: { columns: [{ key: 'loai_chi_phi', label: 'Loại', column_type: 'text' },
            { key: 'so_tien', label: 'Số tiền', column_type: 'number', footer_formula: 'SUM' }] } }
      ];
      else if (path.endsWith('/charging-stations/50')) data = station;
      else if (path.endsWith('/charging-stations/50/fulfillment')) data = station.fulfillment;
      else if (path.endsWith('/charging-stations/50/deployments')) data = station.deployments;
      await route.fulfill({ json: { success: true, data } });
    });
    await page.goto('/admin/proposals/chi-tiet/101');
    await expect(page.getByText('1.234.567,89', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('1.000.000', { exact: true })).toBeVisible();
    await expect(page.getByText('0123456789', { exact: true })).toBeVisible();
    const table = page.locator('section').filter({ has: page.getByText('Chi phí liên kết', { exact: true }) }).locator('table');
    await expect(table.locator('tbody')).toContainText('1.234.567,89');
    await expect(table.locator('tfoot')).toContainText('1.234.567,89');
    if (state === 'available') {
      const on = page.getByRole('region', { name: 'Thông tin ON trạm' });
      await expect(on).toContainText('ON-50');
      await expect(on).toContainText('HD-01');
      await expect(on).toContainText('DC60');
      await expect(on.getByRole('heading', { name: 'Nhật ký hoạt động trạm sạc' })).toBeVisible();
      await expect(on.getByRole('button', { name: 'Xuất trụ theo số lượng' })).toHaveCount(0);
      await expect(on.getByRole('button', { name: 'Cập nhật ON trạm' })).toHaveCount(0);
      await expect(on.getByRole('link', { name: 'Xem trang ON trạm' })).toHaveAttribute('href', '/admin/on-tram/thong-tin-chung/50');
    } else {
      await expect(page.getByRole('region', { name: 'Thông tin ON trạm' })).toHaveCount(0);
      if (state === 'forbidden') await expect(page.getByRole('alert')).toContainText('Không có quyền xem ON trạm');
    }
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}
