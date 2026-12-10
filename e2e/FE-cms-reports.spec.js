const { test, expect } = require('@playwright/test');
const { HEADERS, OBJECTIVE_FAULT_HEADER } = require('../backend/src/modules/reports/services/cmsReportService');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5175' });

const setup = async (page, { role = 'ADMIN', configured = true, runError = false, partial = false, sheetError = false, raw = false, scheduled = false, objectiveFaults = 0, customer = false, customerFail = false, faultSnapshot = null } = {}) => {
  let started = scheduled;
  let statusReads = scheduled ? 2 : 0;
  const posts = [];
  const vehiclePosts = [];
  const customerPosts = [];
  let customerStarted = false;
  const errors = [];
  const cmsRequests = [];
  let rawOnly = false;
  page.on('pageerror', cause => errors.push(cause.message));
  await page.addInitScript(() => localStorage.setItem('token', 'cms-ui-fixture'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data = [];
    if (url.pathname === '/api/auth/me') data = { user: { id: 1, role, full_name: 'CMS Tester', custom_data: {} } };
    if (url.pathname.startsWith('/api/admin/cms-reports')) cmsRequests.push(url.pathname);
    if (url.pathname.endsWith('/cms-reports/status')) {
      if (started) statusReads++;
      const completed = statusReads > 1;
      data = {
        configured, message: configured ? '' : 'Thiếu cấu hình: CMS_API_KEY',
        yesterday: '2026-11-16', today: '2026-11-17', headers: [...HEADERS, OBJECTIVE_FAULT_HEADER],
        schedule: 'Mỗi giờ (Asia/Ho_Chi_Minh) — tổng hợp hôm nay, chốt hôm qua; raw từ hôm qua đến hiện tại',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/cms-fixture/edit',
        ...(faultSnapshot && { faultSnapshot }),
        ...(customer && { customers: { enabled: true, configured: true, tabName: 'Danh_sach_khach_hang',
          run: customerStarted ? { status: customerFail ? 'FAILED' : 'SUCCESS',
            startedAt: '2026-11-17T00:00:00Z', finishedAt: '2026-11-17T00:00:05Z',
            result: customerFail ? null : { total: 3, added: 1, updated: 1, skipped: 1 },
            error: customerFail ? 'Header không khớp' : null } : null } }),
        ...(raw && { raw: { enabled: true, tabName: 'Phien_sac_raw', unmapped: ['Tong_kWh'] } }),
        run: started ? {
          rawOnly,
          from: '2026-11-16', to: '2026-11-16', status: completed ? (sheetError ? 'FAILED' : partial ? 'PARTIAL' : 'SUCCESS') : 'RUNNING',
          processed: completed && !sheetError ? 1 : 0, totalDays: 1,
          phase: completed ? 'Đã kết thúc' : 'Đang xử lý 2026-11-16',
          startedAt: '2026-11-17T00:00:00Z', finishedAt: completed ? '2026-11-17T00:00:05Z' : null,
          rows: completed && !sheetError && !rawOnly ? [[scheduled ? '2026-11-17' : '2026-11-16', '2026-11-17T00:00:00Z',
            10, 5, 15, 12, 3, 20, 10, 30, 2, 2, 2, 30, 15, 3, 3, 3,
            100000, 50000, 150000, 100, '2026-11-17T00:00:05Z',
            'Đã loại 1 phiên FINISHED thiếu thời gian kết thúc khỏi tất cả chỉ số phiên sạc',
            scheduled ? objectiveFaults : null]] : [],
          rawResults: raw && completed ? [{ date: '2026-11-16', count: 32 }] : [],
          errors: !completed ? [] : sheetError
            ? [{ message: 'Ngày báo cáo 2026-10-01 bị trùng tại ô A2 và A4.' }]
            : partial ? [{ date: '2026-11-15', ...(raw && { target: 'raw' }), message: 'CMS dữ liệu thiếu' }] : []
        } : null
      };
    }
    if (url.pathname.endsWith('/cms-reports/vehicles/run')) {
      vehiclePosts.push(route.request().postDataJSON());
      await route.fulfill({ json: { success: true, data: { total: 3, filtered: 2, added: 1, updated: 1, skipped: 0 } } });
      return;
    }
    if (url.pathname.endsWith('/cms-reports/customers/run')) {
      customerPosts.push(route.request().postDataJSON());
      customerStarted = true;
      await route.fulfill({ status: 202, json: { success: true } });
      return;
    }
    if (url.pathname.endsWith('/cms-reports/run')) {
      posts.push(route.request().postDataJSON());
      rawOnly = posts.at(-1).rawOnly === true;
      if (runError) {
        await route.fulfill({ status: 409, json: { success: false, message: 'Đang có lượt thống kê CMS chạy' } });
        return;
      }
      started = true;
      await route.fulfill({ status: 202, json: { success: true, data: { id: 'cms-run' } } });
      return;
    }
    await route.fulfill({ json: { success: true, data } });
  });
  return { posts, vehiclePosts, customerPosts, errors, cmsRequests };
};

test('shows the last in-memory fault snapshot and a failed final refresh warning', async ({ page }) => {
  const { errors } = await setup(page, {
    faultSnapshot: {
      latest: { date: '2026-11-16', fetchedAt: '2026-11-16T15:00:00Z', count: 6 },
      finalRun: { status: 'FAILED', error: 'CMS không khả dụng' },
      warning: { message: 'Kiểm tra Sheet vì lượt cuối ngày thất bại.' },
    },
  });
  await page.goto('/admin/cms-reports');
  await expect(page.getByText(/Lần ghi trụ lỗi gần nhất của backend này/)).toContainText('6 trụ');
  await expect(page.getByRole('alert').filter({ hasText: 'CMS không khả dụng' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Kiểm tra Sheet' })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const customerFail of [false, true]) {
  test(`customer sync works independently of raw and displays ${customerFail ? 'errors' : 'counts'}`, async ({ page }) => {
    const { customerPosts, posts, errors } = await setup(page, { customer: true, customerFail });
    await page.goto('/admin/cms-reports');
    await page.getByRole('button', { name: 'Đồng bộ khách hàng ngay' }).click();
    await expect(page.getByText(customerFail ? 'Header không khớp' : /Tổng 3 khách.*thêm mới 1.*cập nhật 1/)).toBeVisible();
    expect(customerPosts).toEqual([{}]);
    expect(posts).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('vehicle sync uses its own selected date range and shows update counts', async ({ page }) => {
  const { vehiclePosts, errors } = await setup(page);
  await page.goto('/admin/cms-reports');
  await expect(page.getByLabel('Xe từ ngày')).toHaveValue('2026-11-16');
  await page.getByLabel('Xe từ ngày').fill('2026-11-10');
  await page.getByLabel('Xe đến ngày').fill('2026-11-15');
  await page.getByRole('button', { name: 'Đồng bộ danh sách xe', exact: true }).click();
  expect(vehiclePosts).toEqual([{ from: '2026-11-10', to: '2026-11-15', all: false }]);
  await expect(page.getByText('Tổng 3 xe · lọc 2 · thêm mới 1 · cập nhật 1 · không đổi 0')).toBeVisible();
  await expect(page.getByLabel('Ngày báo cáo')).toHaveValue('2026-11-16');
  expect(errors).toEqual([]);
});

test('raw-only button submits the selected range and shows only raw results', async ({ page }) => {
  const { posts, errors } = await setup(page, { raw: true });
  await page.goto('/admin/cms-reports');
  await expect(page.getByText(/Mỗi giờ \(Asia\/Ho_Chi_Minh\)/)).toBeVisible();
  await page.getByLabel('Chế độ lấy dữ liệu').selectOption('range');
  await page.getByLabel('Từ ngày', { exact: true }).fill('2026-11-12');
  await page.getByLabel('Đến ngày', { exact: true }).fill('2026-11-17');
  await page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('chỉ lấy đến ngày hôm qua');
  expect(posts).toEqual([]);
  await page.getByRole('button', { name: 'Chỉ lấy raw data phiên sạc và xuất Google sheet', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet', exact: true })).toBeDisabled();
  await expect(page.getByText('Chỉ dữ liệu raw', { exact: true })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Đã đồng bộ Phien_sac_raw' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Các ngày đã ghi thành công lên Google Sheet')).toHaveCount(0);
  expect(posts).toEqual([{ from: '2026-11-12', to: '2026-11-17', rawOnly: true }]);
  expect(errors).toEqual([]);
});

test('ADMIN sees raw counts and separate raw errors alongside the summary', async ({ page }) => {
  await setup(page, { raw: true, partial: true });
  await page.goto('/admin/cms-reports');
  await page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet' }).click();
  await expect(page.getByText('Các ngày đã ghi thành công lên Google Sheet')).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('table', { name: 'Đã đồng bộ Phien_sac_raw' }).getByRole('cell', { name: '32', exact: true })).toBeVisible();
  await expect(page.getByText('[Raw] 2026-11-15: CMS dữ liệu thiếu', { exact: true })).toBeVisible();
  await expect(page.getByText(/Raw có mã khách hàng và biển số/)).toContainText('số điện thoại');
});

for (const role of ['ADMIN', 'SUPER_ADMIN']) {
  test(`${role} can export a day/range and see progress, warnings and Sheet link`, async ({ page }) => {
    const { posts, errors } = await setup(page, { role });
    await page.goto('/admin/cms-reports');
    await expect(page.getByRole('heading', { name: 'Thống kê phiên sạc CMS', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Mở Google Sheet' })).toHaveAttribute('href', /cms-fixture/);
    await expect(page.getByLabel('Ngày báo cáo', { exact: true })).toHaveValue('2026-11-16');
    await expect(page.getByRole('button', { name: 'Chỉ lấy raw data phiên sạc và xuất Google sheet' })).toBeDisabled();
    if (role === 'SUPER_ADMIN') {
      await page.getByLabel('Chế độ lấy dữ liệu').selectOption('range');
      await page.getByLabel('Từ ngày', { exact: true }).fill('2026-11-10');
      await page.getByLabel('Đến ngày', { exact: true }).fill('2026-11-16');
    }
    const start = page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet' });
    await start.click();
    await expect(start).toBeDisabled();
    await expect(page.getByRole('heading', { name: 'Lượt gần nhất: Thành công' })).toBeVisible({ timeout: 15000 });
    await expect(start).toBeEnabled();
    expect(posts).toEqual([{ from: role === 'SUPER_ADMIN' ? '2026-11-10' : '2026-11-16', to: '2026-11-16' }]);
    await expect(page.getByRole('cell', { name: '2026-11-16', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: /Đã loại 1 phiên FINISHED/ })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Tháng báo cáo' })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: 'Số khách hàng mới' })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: OBJECTIVE_FAULT_HEADER, exact: true })).toBeVisible();
    await expect(page.getByRole('table').getByRole('row').last().getByRole('cell').nth(24)).toHaveText('—');
    expect(errors).toEqual([]);
  });
}

for (const count of [0, 2]) {
  test(`scheduled today displays objective fault count ${count} without hiding zero`, async ({ page }) => {
    const { errors } = await setup(page, { scheduled: true, objectiveFaults: count });
    await page.goto('/admin/cms-reports');
    await expect(page.getByRole('columnheader', { name: OBJECTIVE_FAULT_HEADER, exact: true })).toBeVisible();
    await expect(page.getByRole('table').getByRole('row').last().getByRole('cell').nth(24)).toHaveText(String(count));
    await expect(page.getByText(/Chỉ cập nhật hôm nay; có thêm lượt lấy từ 23:55/)).toBeVisible();
    await expect(page.getByText(/có thêm lượt lấy từ 23:55/)).toContainText('Trạm sạc mất điện do điện lực');
    await expect(page.getByText(/có thêm lượt lấy từ 23:55/)).toContainText('bắt đầu bằng “Lỗi khách quan”');
    expect(errors).toEqual([]);
  });
}

for (const role of ['SALES', 'CTV', 'NPP', 'MKT']) {
  test(`${role} cannot open CMS reporting or see its navigation link`, async ({ page }) => {
    const { cmsRequests, errors } = await setup(page, { role });
    await page.goto('/admin/cms-reports');
    await expect(page).not.toHaveURL(/\/admin\/cms-reports$/);
    await expect(page.getByRole('heading', { name: 'Thống kê phiên sạc CMS', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Thống kê phiên sạc CMS', exact: true })).toHaveCount(0);
    expect(cmsRequests).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('missing configuration disables export and a rejected run is shown explicitly', async ({ page }) => {
  const first = await setup(page, { configured: false });
  await page.goto('/admin/cms-reports');
  await expect(page.getByRole('alert')).toContainText('Thiếu cấu hình: CMS_API_KEY');
  await expect(page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet' })).toBeDisabled();
  expect(first.posts).toEqual([]);
  await page.unroute('**/api/**');
  const second = await setup(page, { runError: true });
  await page.reload();
  await page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet' }).click();
  await expect(page.getByRole('alert')).toContainText('Đang có lượt thống kê CMS chạy');
  expect(second.errors).toEqual([]);
});

test('per-day failures remain visible alongside successful Sheet rows', async ({ page }) => {
  await setup(page, { partial: true });
  await page.goto('/admin/cms-reports');
  await page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet' }).click();
  await expect(page.getByRole('heading', { name: 'Lượt gần nhất: Một phần bị lỗi' })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('alert')).toContainText('2026-11-15: CMS dữ liệu thiếu');
  await expect(page.getByRole('cell', { name: '2026-11-16', exact: true })).toBeVisible();
});

test('a Sheet validation error points to the affected cells before any report is written', async ({ page }) => {
  await setup(page, { sheetError: true });
  await page.goto('/admin/cms-reports');
  await page.getByRole('button', { name: 'Lấy dữ liệu và xuất Google Sheet' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('bị trùng tại ô A2 và A4', { timeout: 10000 });
  await expect(alert).toContainText('Lượt này chưa ghi báo cáo. Hãy xử lý lỗi trên trước khi chạy lại.');
  await expect(page.getByRole('table')).toHaveCount(0);
});
