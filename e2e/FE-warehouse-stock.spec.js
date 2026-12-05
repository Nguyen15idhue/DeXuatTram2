const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5175' });

const setup = async (page, { role = 'ADMIN', conflict = false, saveError = false, readError = false, supplierPages = false, supplierPageError = false } = {}) => {
  const errors = [];
  const writes = [];
  const warehouseRequests = [];
  const suppliers = [{ id: 1, name: 'Supplier A' }, { id: 2, name: 'Supplier B' }];
  const poles = {
    1: [
      { id: 11, charging_pole_id: 120, name: 'Model 120', charging_type: 'DC', power_kw: '120.00', quantity: 5 },
      { id: 12, charging_pole_id: 7, name: 'Model 7', charging_type: 'AC', power_kw: '7.00', quantity: 3 },
      { id: 13, charging_pole_id: 22, name: 'Model 22', charging_type: 'AC', power_kw: '22.00', quantity: 8 }
    ],
    2: [{ id: 14, charging_pole_id: 22, name: 'Model 22 B', charging_type: 'AC', power_kw: '22.00', quantity: 4 }]
  };
  page.on('pageerror', cause => errors.push(cause.message));
  await page.addInitScript(() => localStorage.setItem('token', 'warehouse-ui-fixture'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/admin/warehouse/imports' || path === '/api/admin/warehouse/exports') {
      warehouseRequests.push({ path, params: url.searchParams });
      return route.fulfill({ json: { success: true, data: [], summary: [], pagination: { page: 1, total: 0, totalPages: 0 } } });
    }
    let data = [];
    if (path === '/api/auth/me') {
      data = { user: { id: 1, role, full_name: 'Warehouse Tester', department: 'Back Office', custom_data: { department: 'Back Office' } } };
    } else if (path === '/api/admin/suppliers') {
      const currentPage = Number(url.searchParams.get('page') || 1);
      if (supplierPageError && currentPage === 2) {
        return route.fulfill({ status: 500, json: { success: false, message: 'Không tải được trang nhà cung cấp' } });
      }
      data = supplierPages ? [suppliers[currentPage - 1]] : suppliers;
      return route.fulfill({ json: { success: true, data, pagination: {
        page: currentPage, limit: 200, total: suppliers.length, totalPages: supplierPages ? 2 : 1
      } } });
    } else if (/\/suppliers\/\d+\/poles$/.test(path)) {
      const id = Number(path.split('/').at(-2));
      if (readError && id === 2) {
        await route.fulfill({ status: 500, json: { success: false, message: 'Không tải được tồn kho nhà cung cấp' } });
        return;
      }
      data = poles[id];
    } else if (/\/warehouse\/stock\/\d+\/\d+$/.test(path)) {
      const body = route.request().postDataJSON();
      const [, supplierId, poleId] = /stock\/(\d+)\/(\d+)$/.exec(path);
      writes.push({ supplierId: Number(supplierId), poleId: Number(poleId), body });
      const row = poles[supplierId].find(pole => pole.charging_pole_id === Number(poleId));
      if (conflict) {
        row.quantity = 14;
        await route.fulfill({ status: 409, json: { success: false, code: 'STOCK_CONFLICT', message: 'Số lượng tồn đã thay đổi. Vui lòng tải lại dữ liệu trước khi chỉnh sửa.' } });
        return;
      }
      if (saveError) {
        await route.fulfill({ status: 500, json: { success: false, message: 'Không lưu được tồn kho' } });
        return;
      }
      row.quantity = body.quantity;
      data = { quantity: body.quantity };
    }
    await route.fulfill({ json: { success: true, data } });
  });
  return { errors, writes, warehouseRequests };
};

for (const tab of ['imports', 'exports']) {
  for (const mobile of [false, true]) {
    test(`${tab} date filters accept Vietnamese dates and preserve ISO API values${mobile ? ' on mobile' : ''}`, async ({ page }) => {
      if (mobile) await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(() => { HTMLInputElement.prototype.showPicker = undefined; });
      const { errors, warehouseRequests } = await setup(page);
      await page.goto(`/admin/kho?tab=${tab}`);
      await expect.poll(() => warehouseRequests.length).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
      const from = page.getByLabel('Từ ngày', { exact: true });
      const to = page.getByLabel('Đến ngày', { exact: true });
      await expect(from).toHaveAttribute('placeholder', 'dd/mm/yyyy');
      await from.fill('29/02/2024');
      await to.fill('05/12/2026');
      await expect.poll(() => warehouseRequests.at(-1).params.get('date_to')).toBe('2026-12-05');
      expect(warehouseRequests.at(-1).params.get('date_from')).toBe('2024-02-29');
      await page.getByRole('combobox').first().selectOption('1');
      await expect.poll(() => warehouseRequests.at(-1).params.get('supplier_id')).toBe('1');
      if (tab === 'exports') {
        await page.getByRole('combobox').nth(1).selectOption('PROJECT');
        await expect.poll(() => warehouseRequests.at(-1).params.get('destination_type')).toBe('PROJECT');
      }
      expect(warehouseRequests.at(-1).params.get('date_from')).toBe('2024-02-29');
      expect(warehouseRequests.at(-1).params.get('date_to')).toBe('2026-12-05');
      await from.fill('31/02/2024');
      await expect(page.getByRole('alert')).toContainText('Nhập ngày hợp lệ theo dd/mm/yyyy');
      await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
      await expect(from).toBeVisible();
      expect(warehouseRequests.at(-1).params.get('date_from')).toBe('2024-02-29');
      await page.getByRole('button', { name: 'Chọn từ ngày', exact: true }).click();
      await page.getByLabel('Lịch từ ngày', { exact: true }).fill('2025-03-04');
      await expect(from).toHaveValue('04/03/2025');
      await expect.poll(() => warehouseRequests.at(-1).params.get('date_from')).toBe('2025-03-04');
      await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
      await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
      await expect(from).toHaveValue('04/03/2025');
      await expect(to).toHaveValue('05/12/2026');
      await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
      await expect.poll(() => warehouseRequests.at(-1).params.has('date_from')).toBe(false);
      expect(warehouseRequests.at(-1).params.has('date_to')).toBe(false);
      expect(errors).toEqual([]);
    });
  }
}

for (const tab of ['imports', 'exports']) {
  test(`${tab} summary covers all filtered pages and reports errors`, async ({ page }) => {
    const { errors } = await setup(page);
    await page.route(`**/api/admin/warehouse/${tab}?*`, async route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('search') === 'error') {
        return route.fulfill({ status: 500, json: { success: false, message: 'Lỗi thống kê kho' } });
      }
      if (params.get('search') === 'invalid') {
        return route.fulfill({ json: { success: true, data: [], summary: [{ charging_type: 'DC', power_kw: '60', quantity: null }] } });
      }
      const summary = params.get('search') === 'empty' ? []
        : params.has('supplier_id') ? [{ charging_type: 'DC', power_kw: '60.00', quantity: '5' }]
        : [{ charging_type: 'AC', power_kw: '30.00', quantity: '3' }, { charging_type: 'DC', power_kw: '60.00', quantity: '12' }];
      return route.fulfill({ json: { success: true, data: [], summary, pagination: {
        page: Number(params.get('page')), limit: 20, total: 21, totalPages: 2
      } } });
    });
    await page.goto(`/admin/kho?tab=${tab}`);
    const summary = page.getByRole('region', { name: 'Thống kê số trụ theo bộ lọc' });
    await expect(summary).toContainText('AC 30 kW: 3 trụ');
    await expect(summary).toContainText('DC 60 kW: 12 trụ');
    if (tab === 'exports') await expect(summary).toContainText('chưa trừ trụ đã hoàn');
    await page.getByRole('button', { name: 'Sau', exact: true }).click();
    await expect(summary).toContainText('DC 60 kW: 12 trụ');
    await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
    await page.getByRole('combobox').first().selectOption('1');
    await expect(summary).toContainText('DC 60 kW: 5 trụ');
    await expect(summary).toContainText('chỉ tính trụ của nhà cung cấp đã chọn');
    await expect(summary).not.toContainText('AC 30 kW');
    const search = page.getByPlaceholder(tab === 'imports'
      ? 'Tìm phiếu nhập theo mã, trạm, người nhập, NCC hoặc ngày'
      : 'Tìm phiếu xuất theo mã, nơi nhận, NCC hoặc ngày');
    await search.fill('empty');
    await expect(summary).toContainText('Không có trụ phù hợp');
    await search.fill('error');
    await expect(page.getByText('Lỗi thống kê kho')).toBeVisible();
    await expect(summary).toHaveCount(0);
    await search.fill('invalid');
    await expect(page.getByText('Dữ liệu thống kê số trụ không hợp lệ')).toBeVisible();
    await expect(summary).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('a slower previous warehouse response cannot replace newer filtered statistics', async ({ page }) => {
  const { errors } = await setup(page);
  let slowStarted = false;
  await page.route('**/api/admin/warehouse/imports?*', async route => {
    const search = new URL(route.request().url()).searchParams.get('search');
    if (search === 'slow') {
      slowStarted = true;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    await route.fulfill({ json: { success: true, data: [], pagination: { page: 1, total: 0, totalPages: 0 },
      summary: [{ charging_type: 'DC', power_kw: '60', quantity: search === 'slow' ? '1' : '5' }] } });
  });
  await page.goto('/admin/kho?tab=imports');
  const summary = page.getByRole('region', { name: 'Thống kê số trụ theo bộ lọc' });
  await expect(summary).toContainText('5 trụ');
  const search = page.getByPlaceholder('Tìm phiếu nhập theo mã, trạm, người nhập, NCC hoặc ngày');
  await search.fill('slow');
  await expect.poll(() => slowStarted).toBe(true);
  await search.fill('fast');
  await expect(summary).toContainText('5 trụ');
  await page.waitForTimeout(2100);
  await expect(summary).toContainText('5 trụ');
  expect(errors).toEqual([]);
});

test('warehouse defaults to stock and preserves explicitly selected tabs', async ({ page }) => {
  const { errors } = await setup(page);
  const stock = page.getByRole('tab', { name: 'Tồn kho', exact: true });
  const poles = page.getByRole('tab', { name: 'Loại trụ sạc', exact: true });
  await page.goto('/admin/kho?filter=example');
  await expect(stock).toHaveClass(/tab-active/);
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await poles.click();
  await expect(poles).toHaveClass(/tab-active/);
  await expect(page).toHaveURL(/filter=example.*tab=poles/);
  await page.reload();
  await expect(poles).toHaveClass(/tab-active/);
  await stock.click();
  await expect(stock).toHaveClass(/tab-active/);
  await expect(page).toHaveURL(/filter=example.*tab=stock/);
  await page.goto('/admin/kho?tab=invalid');
  await expect(stock).toHaveClass(/tab-active/);
  await page.goto('/admin/kho?tab=suppliers');
  await expect(page.getByRole('tab', { name: 'Nhà cung cấp', exact: true })).toHaveClass(/tab-active/);
  expect(errors).toEqual([]);
});

test('stock groups sort by numeric power and a detail link handles decimal power correctly', async ({ page }) => {
  const { errors } = await setup(page);
  await page.goto('/admin/kho?tab=stock');
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.locator('tbody tr td:nth-child(3)')).toHaveText(['7', '22', '120']);
  await page.locator('tbody tr').first().getByRole('button', { name: 'Chi tiết', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Chi tiết tồn kho: AC 7kW' })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('tbody')).toContainText('Model 7');
  expect(errors).toEqual([]);
});

test('stock total sums all filtered groups and loads every supplier page', async ({ page }) => {
  const { errors } = await setup(page, { supplierPages: true });
  await page.goto('/admin/kho?tab=stock');
  const total = page.locator('tfoot tr').filter({ hasText: 'Tổng số trụ tồn kho' });
  await expect(total).toContainText('20');
  await page.getByPlaceholder('Tìm kiếm và lọc tồn kho').fill('22');
  await expect(total).toContainText('12');
  await page.getByPlaceholder('Tìm kiếm và lọc tồn kho').fill('không tìm thấy');
  await expect(total.locator('td').first()).toHaveText('0');
  await page.getByPlaceholder('Tìm kiếm và lọc tồn kho').fill('');
  await page.getByRole('button', { name: 'Bộ lọc' }).click();
  await page.getByRole('combobox').selectOption('2');
  await expect(total.locator('td').first()).toHaveText('4');
  await page.getByRole('button', { name: 'Chi tiết', exact: true }).click();
  await expect(page.getByText('Tổng tồn:', { exact: false })).toHaveText('Tổng tồn: 4');
  expect(errors).toEqual([]);
});

test('stock total is hidden when a supplier page cannot be loaded', async ({ page }) => {
  const { errors } = await setup(page, { supplierPages: true, supplierPageError: true });
  await page.goto('/admin/kho?tab=stock');
  await expect(page.getByText('Không tải được trang nhà cung cấp')).toBeVisible();
  await expect(page.locator('tfoot')).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const role of ['ADMIN', 'SUPER_ADMIN']) {
  test(`${role} can adjust zero and positive stock with refreshed totals and stable order`, async ({ page }) => {
    const { errors, writes } = await setup(page, { role });
    await page.goto('/admin/kho/ton-kho');
    await expect(page.locator('tbody tr td:nth-child(5)')).toHaveText(['7', '22', '22', '120']);
    const row = page.locator('tbody tr').filter({ has: page.getByRole('cell', { name: 'Model 22', exact: true }) });
    for (const [quantity, expected, total] of [[0, 8, 12], [10, 0, 22]]) {
      await row.getByRole('button', { name: 'Sửa tồn kho', exact: true }).click();
      const modal = page.locator('.modal-box');
      await expect(modal.getByRole('button', { name: 'Đóng', exact: true })).toBeVisible();
      await page.getByRole('spinbutton', { name: 'Số lượng tồn mới' }).fill(String(quantity));
      await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
      await expect(modal).toHaveCount(0);
      await expect(row.locator('td').nth(5)).toHaveText(String(quantity));
      await expect(page.getByText('Tổng tồn:', { exact: false })).toHaveText(`Tổng tồn: ${total}`);
      expect(writes.at(-1)).toEqual({ supplierId: 1, poleId: 22, body: { quantity, expected_quantity: expected } });
      await expect(page.locator('tbody tr td:nth-child(5)')).toHaveText(['7', '22', '22', '120']);
    }
    expect(errors).toEqual([]);
  });
}

test('Back Office SALES can view stock but cannot adjust it', async ({ page }) => {
  const { errors, writes } = await setup(page, { role: 'SALES' });
  await page.goto('/admin/kho/ton-kho');
  await expect(page.locator('tbody tr')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Sửa tồn kho', exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('invalid input and cancel never send an inventory write', async ({ page }) => {
  const { errors, writes } = await setup(page);
  await page.goto('/admin/kho/ton-kho?type=AC&power=22');
  await page.getByRole('button', { name: 'Sửa tồn kho', exact: true }).first().click();
  const modal = page.locator('.modal-box');
  for (const value of ['', '-1', '1.5', '2147483648']) {
    await page.getByRole('spinbutton', { name: 'Số lượng tồn mới' }).fill(value);
    await modal.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('Số lượng tồn phải là số nguyên');
  }
  await modal.getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('stale stock is reported and reloaded before the next edit', async ({ page }) => {
  const { errors, writes } = await setup(page, { conflict: true });
  await page.goto('/admin/kho/ton-kho?type=AC&power=22');
  await page.getByRole('button', { name: 'Sửa tồn kho', exact: true }).first().click();
  await page.getByRole('spinbutton', { name: 'Số lượng tồn mới' }).fill('2');
  await page.locator('.modal-box').getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.locator('.modal-box')).toHaveCount(0);
  await expect(page.getByText(/Số lượng tồn đã thay đổi/)).toBeVisible();
  await expect(page.locator('tbody tr').first().locator('td').nth(5)).toHaveText('14');
  await page.getByRole('button', { name: 'Sửa tồn kho', exact: true }).first().click();
  await expect(page.getByRole('spinbutton', { name: 'Số lượng tồn mới' })).toHaveValue('14');
  expect(writes).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('failed save keeps the dialog open and does not display a success', async ({ page }) => {
  const { errors } = await setup(page, { saveError: true });
  await page.goto('/admin/kho/ton-kho?type=AC&power=22');
  await page.getByRole('button', { name: 'Sửa tồn kho', exact: true }).first().click();
  await page.getByRole('spinbutton', { name: 'Số lượng tồn mới' }).fill('2');
  await page.locator('.modal-box').getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.locator('.modal-box').getByRole('alert')).toHaveText('Không lưu được tồn kho');
  await expect(page.getByText('Đã cập nhật tồn kho', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('failed supplier reads show an error instead of partial stock totals', async ({ page }) => {
  const { errors } = await setup(page, { readError: true });
  await page.goto('/admin/kho/ton-kho');
  await expect(page.getByRole('alert')).toContainText('Không tải được tồn kho nhà cung cấp');
  await expect(page.getByText('Tổng tồn:', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sửa tồn kho', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
