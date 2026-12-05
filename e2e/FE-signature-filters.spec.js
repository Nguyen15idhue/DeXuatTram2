const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

async function setup(page, failOptions = false) {
  const calls = [];
  const errors = [];
  let optionsFailed = failOptions;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data = [];
    let pagination;
    let meta;
    let summary;
    if (url.pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'Filter Fixture' } };
    else if (url.pathname.endsWith('/admin/proposal-signatures/filter-options')) {
      if (optionsFailed) {
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'Fixture options unavailable' }) });
      }
      data = {
        proposers: [{ value: '10', label: 'Người A' }, { value: '11', label: 'Người B' }, { value: '12', label: 'Người chưa có đề xuất' }],
        responsibles: [], salesManagers: [], proposerDepartments: [{ value: 'North', label: 'Trung tâm KD miền Bắc' }],
        responsibleDepartments: [], salesDepartments: [], regions: [{ value: 'Bac', label: 'Miền Bắc' }],
        provinces: ['Hà Nội', 'Cà Mau', ...Array.from({ length: 32 }, (_, i) => `Province ${i + 1}`)]
          .map(value => ({ value, label: value })), models: [
          { value: 'NQ', label: 'Nhượng quyền' }, { value: 'TDT', label: 'Tự đầu tư' },
          { value: 'LK', label: 'Liên kết' }, { value: 'NQ_LK', label: 'Nhượng quyền + Liên kết' }
        ],
        proposalStatuses: [{ value: 'ACTIVE', label: 'Đã ON' }],
        committedPoleTypes: [{ value: 'DC120Kw', label: 'DC120Kw' }, { value: 'DC60Kw', label: 'DC60Kw' }]
      };
    } else if (url.pathname.endsWith('/admin/proposal-signatures')) {
      calls.push(new URLSearchParams(url.searchParams));
      const pageNumber = Number(url.searchParams.get('page'));
      const filtered = url.searchParams.has('chairman_from');
      data = [{ id: 500 + pageNumber, ma_de_xuat: `FILTER-${pageNumber}`, status: 'ACTIVE',
        sign_status: 'CEO_SIGNED', signing_phase: 'CEO_SIGNED', custom_data: {}, proposer_id: 10, proposer_name: 'Người A',
        can_sign: false, pole_total: 5, quantity_source: 'committed' }];
      pagination = { page: pageNumber, limit: 20, total: filtered ? 1 : 21, totalPages: filtered ? 1 : 2 };
      summary = { total: pagination.total, pole_total: filtered ? 5 : 105, pole_nq: 42, pole_lk: 63,
        pole_tdt: 0, fallback_count: 2, invalid_quantity_count: 1, unknown_quantity_count: 1, unknown_date_count: 3 };
      meta = { isSuperAdmin: true, isAdmin: true, isManager: true, can_handle_chairman: true, can_view_chairman_tab: true };
      if (url.searchParams.get('proposer_id') === '12' || url.searchParams.get('province') === 'Cà Mau') {
        data = [];
        pagination = { page: pageNumber, limit: 20, total: 0, totalPages: 0 };
        summary = { ...summary, total: 0, pole_total: 0 };
      }
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data, pagination, meta, summary }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'signature-filter-fixture'));
  return { calls, errors, allowOptions: () => { optionsFailed = false; } };
}

async function select(page, label, option) {
  const button = page.getByRole('button', { name: label, exact: true });
  await button.click();
  await button.locator('..').getByText(option, { exact: true }).click();
  await button.click();
}

test('combines staff, stage and date filters; draft is not sent until apply; URL restores and history is read-only', async ({ page }) => {
  const { calls, errors } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky?tab=history');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await select(page, 'Giai đoạn trình ký', 'Chủ tịch đã phê duyệt');
  await select(page, 'Phòng ban người đề xuất', 'Trung tâm KD miền Bắc');
  await select(page, 'Người đề xuất', 'Người A');
  await page.getByLabel('Ngày upload file chủ tịch lần đầu từ', { exact: true }).fill('01/12/2026');
  await page.getByLabel('Ngày upload file chủ tịch lần đầu đến', { exact: true }).fill('05/12/2026');
  await select(page, 'Loại trụ chốt', 'DC120Kw');
  await expect(page.getByLabel('Tổng số trụ tối thiểu', { exact: true })).toHaveCount(0);
  expect(calls.some(params => params.has('chairman_from'))).toBe(false);
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).get('chairman_from')).toBe('2026-12-01');
  expect(calls.at(-1).get('chairman_to')).toBe('2026-12-05');
  expect(calls.at(-1).getAll('signing_phase')).toEqual(['CEO_SIGNED']);
  expect(calls.at(-1).get('proposer_id')).toBe('10');
  expect(calls.at(-1).get('proposer_department')).toBe('North');
  expect(calls.at(-1).getAll('committed_pole_type')).toEqual(['DC120Kw']);
  expect(calls.at(-1).has('pole_min')).toBe(false);
  await expect(page.getByLabel('Tổng hợp toàn bộ kết quả')).toContainText('Tổng trụ: 5');
  await expect(page.getByRole('button', { name: 'Upload file chủ tịch', exact: true })).toHaveCount(0);
  await page.reload();
  await expect.poll(() => calls.at(-1).get('chairman_from')).toBe('2026-12-01');
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await expect(page.getByLabel('Ngày upload file chủ tịch lần đầu từ', { exact: true })).toHaveValue('01/12/2026');
  await page.getByRole('button', { name: 'Bỏ lọc Loại trụ chốt: DC120Kw', exact: true }).click();
  await expect.poll(() => calls.at(-1).has('committed_pole_type')).toBe(false);
  await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).has('chairman_from')).toBe(false);
  await expect(page).toHaveURL(/\?tab=history$/);
  expect(errors).toEqual([]);
});

test('invalid dates do not trigger requests, calendar sets Vietnamese text, mobile filters are usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { calls, errors } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky?tab=history');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await page.getByLabel('Ngày tạo đề xuất từ', { exact: true }).fill('31/02/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('ngày hợp lệ');
  expect(calls.some(params => params.has('created_from'))).toBe(false);
  await page.getByRole('button', { name: 'Chọn ngày tạo đề xuất từ', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByLabel('Lịch ngày tạo đề xuất từ', { exact: true }).evaluate(input => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '2026-12-01');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByLabel('Ngày tạo đề xuất từ', { exact: true })).toHaveValue('01/12/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).get('created_from')).toBe('2026-12-01');
  expect(errors).toEqual([]);
});

test('option errors are explicit and retryable, totals do not depend on the current page', async ({ page }) => {
  const { calls, errors, allowOptions } = await setup(page, true);
  await page.goto('/admin/proposals/trinh-ky?tab=history');
  await expect(page.getByRole('alert')).toContainText('lựa chọn bộ lọc');
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await expect(page.getByRole('button', { name: 'Lọc mô hình', exact: true })).toHaveAttribute('tabindex', '-1');
  await expect(page.getByRole('button', { name: 'Mô hình đầu tư', exact: true })).toHaveAttribute('tabindex', '-1');
  allowOptions();
  await page.getByRole('button', { name: 'Thử lại', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('Tổng hợp toàn bộ kết quả')).toContainText('Tổng trụ: 105');
  await page.getByRole('button', { name: 'Sau', exact: true }).click();
  await expect.poll(() => calls.at(-1).get('page')).toBe('2');
  await expect(page.getByLabel('Tổng hợp toàn bộ kết quả')).toContainText('Tổng trụ: 105');
  expect(errors).toEqual([]);
});

test('full catalogs remain selectable with no matching proposals and both signing dates reach the API', async ({ page }) => {
  const { calls, errors } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky?tab=history');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await select(page, 'Người đề xuất', 'Người chưa có đề xuất');
  await select(page, 'Tỉnh/thành', 'Cà Mau');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect(page.getByLabel('Tổng hợp toàn bộ kết quả')).toContainText('Tổng trụ: 0');
  await expect(page.getByText('FILTER-1', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tỉnh/thành', exact: true }).click();
  await expect(page.getByText('Province 32', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Tỉnh/thành', exact: true }).click();
  await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).click();
  await page.getByLabel('Ngày hoàn tất ký từ', { exact: true }).fill('03/11/2026');
  await page.getByLabel('Ngày hoàn tất ký đến', { exact: true }).fill('03/11/2026');
  await page.getByLabel('Ngày upload file chủ tịch lần đầu từ', { exact: true }).fill('01/12/2026');
  await page.getByLabel('Ngày upload file chủ tịch lần đầu đến', { exact: true }).fill('01/12/2026');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).get('signing_from')).toBe('2026-11-03');
  expect(calls.at(-1).get('signing_to')).toBe('2026-11-03');
  expect(calls.at(-1).get('chairman_from')).toBe('2026-12-01');
  expect(calls.at(-1).get('chairman_to')).toBe('2026-12-01');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('old quantity URL filters are removed and multiple committed pole types persist after reload', async ({ page }) => {
  const { calls, errors } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky?tab=history&mo_hinh=NQ_LK&pole_min=999&nq_max=2&quantity_source=proposed');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\?tab=history&mo_hinh=NQ_LK$/);
  expect(calls.every(params => !params.has('pole_min') && !params.has('nq_max') && !params.has('quantity_source'))).toBe(true);
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await expect(page.getByText('Mô hình và loại trụ', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nguồn số lượng trụ', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /tối thiểu|tối đa/ })).toHaveCount(0);
  await select(page, 'Loại trụ chốt', 'DC120Kw');
  await select(page, 'Loại trụ chốt', 'DC60Kw');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).getAll('committed_pole_type')).toEqual(['DC120Kw', 'DC60Kw']);
  expect(calls.at(-1).getAll('mo_hinh')).toEqual(['NQ_LK']);
  await page.reload();
  await expect.poll(() => calls.at(-1).getAll('committed_pole_type')).toEqual(['DC120Kw', 'DC60Kw']);
  await expect(page.getByLabel('Bộ lọc đang áp dụng')).toContainText('Loại trụ chốt: DC60Kw');
  expect(errors).toEqual([]);
});

test('advanced investment model applies together with committed pole types and stays in sync', async ({ page }) => {
  const { calls, errors } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky?tab=history');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await select(page, 'Mô hình đầu tư', 'Nhượng quyền');
  await select(page, 'Mô hình đầu tư', 'Liên kết');
  await select(page, 'Loại trụ chốt', 'DC120Kw');
  await page.getByLabel('Ngày tạo đề xuất từ', { exact: true }).fill('01/01/2026');
  expect(calls.at(-1).has('mo_hinh')).toBe(false);
  expect(calls.at(-1).has('committed_pole_type')).toBe(false);
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).getAll('mo_hinh')).toEqual(['NQ', 'LK']);
  expect(calls.at(-1).getAll('committed_pole_type')).toEqual(['DC120Kw']);
  expect(calls.at(-1).get('created_from')).toBe('2026-01-01');
  await expect(page.getByRole('button', { name: 'Lọc mô hình', exact: true })).toContainText('Đã chọn 2');
  await expect(page.getByRole('button', { name: /Bộ lọc nâng cao/ })).toContainText('(3)');
  await expect(page.getByLabel('Bộ lọc đang áp dụng')).toContainText('Mô hình: Nhượng quyền');
  await expect(page.getByRole('button', { name: 'Bỏ lọc Mô hình: Nhượng quyền', exact: true })).toHaveCount(1);
  await page.reload();
  await expect.poll(() => calls.at(-1).getAll('mo_hinh')).toEqual(['NQ', 'LK']);
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await expect(page.getByRole('button', { name: 'Mô hình đầu tư', exact: true })).toContainText('Đã chọn 2');
  await page.getByRole('button', { name: 'Bỏ lọc Mô hình: Nhượng quyền', exact: true }).click();
  await expect.poll(() => calls.at(-1).getAll('mo_hinh')).toEqual(['LK']);
  await expect(page.getByRole('button', { name: 'Mô hình đầu tư', exact: true })).toContainText('Đã chọn 1');
  await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).has('mo_hinh')).toBe(false);
  await expect(page.getByRole('button', { name: 'Mô hình đầu tư', exact: true })).toContainText('Tất cả');
  expect(errors).toEqual([]);
});

test('quick model changes update the advanced model draft without losing other draft fields', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { calls, errors } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky?tab=history');
  await expect(page.getByText('FILTER-1', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Bộ lọc nâng cao/ }).click();
  await select(page, 'Mô hình đầu tư', 'Liên kết');
  await select(page, 'Loại trụ chốt', 'DC60Kw');
  await select(page, 'Lọc mô hình', 'Nhượng quyền');
  await expect.poll(() => calls.at(-1).getAll('mo_hinh')).toEqual(['NQ']);
  expect(calls.at(-1).has('committed_pole_type')).toBe(false);
  await page.getByRole('button', { name: 'Mô hình đầu tư', exact: true }).click();
  const dropdown = page.getByRole('button', { name: 'Mô hình đầu tư', exact: true }).locator('..');
  await expect(dropdown.getByText('Nhượng quyền', { exact: true }).locator('..').locator('..').locator('input')).toBeChecked();
  await expect(dropdown.getByText('Liên kết', { exact: true }).locator('..').locator('..').locator('input')).not.toBeChecked();
  await page.getByRole('button', { name: 'Mô hình đầu tư', exact: true }).click();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect.poll(() => calls.at(-1).getAll('committed_pole_type')).toEqual(['DC60Kw']);
  expect(calls.at(-1).getAll('mo_hinh')).toEqual(['NQ']);
  expect(errors).toEqual([]);
});
