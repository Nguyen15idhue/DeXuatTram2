const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

const longAddress = `${'Địa chỉ rất dài '.repeat(20)}${'ABC'.repeat(60)}`;
const fields = [
  { id: 1, key: 'ma_de_xuat', field_key: 'ma_de_xuat', label: 'Mã đề xuất', type: 'text', visible: true, sortable: true, width: 120 },
  { id: 2, key: 'owner_name', field_key: 'owner_name', label: 'Tên chủ trạm', type: 'text', visible: true, width: 180 },
  { id: 3, key: 'address', field_key: 'address', label: 'Địa chỉ', type: 'text', visible: true, width: 150 },
  { id: 4, key: 'status', field_key: 'status', label: 'Trạng thái', type: 'select', visible: true, options: [] }
];
const proposal = { id: 1, user_id: 1, ma_de_xuat: 'DX-01', owner_name: 'Chủ trạm', address: longAddress, status: 'APPROVED', custom_data: {} };
const station = {
  id: 501, ma_tram: 'TEST-501', proposal_id: 1, owner_name: 'Chủ trạm', address: longAddress,
  status: 'INSTALLING', sub_status: 'NOT_INSTALLED', contract_status: 'NOT',
  infra_power_status: 'NOT', infra_site_status: 'NOT', payment_status: 'DOING',
  proposal: { id: 1, custom_data: {} }, permissions: {}, fulfillment: { items: [], totals: {} }
};

async function setup(page, legacy = false, currentUser = () => 1, role = 'SUPER_ADMIN') {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: currentUser(), role, full_name: 'UI Test' } };
    else if (path.includes('/field-definitions/entity/')) data = fields;
    else if (path.includes('/dynamic/station_proposals/view/')) data = { fields, allFields: fields };
    else if (path.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (path.endsWith('/admin/proposals')) data = [proposal];
    else if (path.endsWith('/admin/proposal-requests')) data = [{ ...proposal, proposal_status: 'APPROVED', description: 'Cần bổ sung' }];
    else if (path.endsWith('/charging-stations')) data = [station];
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [], workScopes: [] };
    else if (path.endsWith('/admin/lifecycle-config')) data = { rules: [] };
    await route.fulfill({ json: { success: true, data, meta: { isAdmin: true, isSuperAdmin: true }, pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(({ legacy }) => {
    localStorage.setItem('token', 'personal-table-test');
    if (legacy && !localStorage.getItem('legacy-seeded')) {
      localStorage.setItem('legacy-seeded', '1');
      localStorage.setItem('tmt.userTablePrefs.1.proposals.completed', JSON.stringify({
        hiddenColumnKeys: ['status'], columnWidths: { address: 90 }, frozenColumns: 1
      }));
    }
  }, { legacy });
  return errors;
}

test('proposal preferences migrate, persist across tabs, resize and reset', async ({ page }) => {
  const errors = await setup(page, true);
  await page.goto('/admin/proposals?tab=completed');
  const table = page.locator('table.personal-table');
  await expect(table.getByText('DX-01', { exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Trạng thái Quy trình' })).toHaveCount(0);
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('1');
  await page.getByLabel('Cột đóng băng').selectOption('0');
  await expect(table.locator('thead th.dt-frozen')).toHaveCount(0);
  await page.getByLabel('Cột đóng băng').selectOption('1');
  await expect(table.locator('thead th.dt-frozen').first()).toBeVisible();
  expect(await table.getByRole('columnheader', { name: 'Địa chỉ chi tiết' }).evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThanOrEqual(120);
  const address = table.locator('tbody tr').first().getByText(longAddress, { exact: true });
  await expect(address).toBeVisible();
  const addressStyle = await address.evaluate(el => {
    const css = getComputedStyle(el);
    return { textOverflow: css.textOverflow, whiteSpace: css.whiteSpace, height: el.scrollHeight, width: el.clientWidth, scrollWidth: el.scrollWidth };
  });
  expect(addressStyle.textOverflow).not.toBe('ellipsis');
  expect(addressStyle.whiteSpace).not.toBe('nowrap');
  expect(addressStyle.height).toBeGreaterThan(30);
  expect(addressStyle.scrollWidth).toBeLessThanOrEqual(addressStyle.width + 1);

  const header = table.getByRole('columnheader', { name: 'Địa chỉ chi tiết' });
  const box = await header.boundingBox();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 46, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmt.userTablePrefs.v1.1.proposals.general')).widths.address)).toBeGreaterThan(160);
  const savedWidth = await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.userTablePrefs.v1.1.proposals.general')).widths.address);
  await table.getByRole('separator', { name: 'Chỉnh độ rộng Địa chỉ chi tiết' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmt.userTablePrefs.v1.1.proposals.general')).widths.address)).toBeGreaterThan(savedWidth);
  await page.reload();
  await expect.poll(() => page.locator('table.personal-table').getByRole('columnheader', { name: 'Địa chỉ chi tiết' }).evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(160);
  await page.locator('.personal-table-settings summary').click();

  await page.getByLabel('Cột đóng băng').selectOption('2');
  await page.getByRole('button', { name: 'Chọn cột hiển thị' }).click();
  await page.getByText('Mã đề xuất', { exact: true }).last().click();
  await expect(table.getByRole('columnheader', { name: /Mã đề xuất/ })).toHaveCount(0);
  await page.goto('/admin/proposals?tab=requests');
  await expect(page.locator('table.personal-table')).toBeVisible();
  await expect(page.locator('table.personal-table').getByRole('columnheader', { name: /Mã đề xuất/ })).toHaveCount(0);
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('2');
  await page.getByRole('button', { name: 'Khôi phục mặc định' }).click();
  await expect(page.locator('table.personal-table').getByRole('columnheader', { name: /Mã đề xuất/ })).toBeVisible();
  await page.goto('/admin/proposals?tab=completed');
  await expect(page.locator('table.personal-table').getByRole('columnheader', { name: /Mã đề xuất/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('every proposal workflow list exposes page-specific configuration across tabs', async ({ page }) => {
  test.setTimeout(90000);
  const errors = await setup(page);
  for (const stage of ['danh-gia-quy-hoach', 'yeu-cau-cham-diem-lai', 'danh-gia-layout', 'lap-to-trinh', 'duyet-bcdx', 'trinh-ky']) {
    await page.goto(`/admin/proposals/${stage}?tab=all`);
    await expect(page.locator('table.personal-table')).toBeVisible();
    await page.locator('.personal-table-settings summary').click();
    await expect(page.getByLabel('Cột đóng băng')).toHaveValue('3');
    await page.getByLabel('Cột đóng băng').selectOption('1');
    await page.goto(`/admin/proposals/${stage}?tab=pending`);
    await expect(page.locator('table.personal-table')).toBeVisible();
    await page.locator('.personal-table-settings summary').click();
    await expect(page.getByLabel('Cột đóng băng')).toHaveValue('1');
  }
  expect(errors).toEqual([]);
});

test('ON lists use page-specific settings and preserve full text', async ({ page }) => {
  test.setTimeout(90000);
  const errors = await setup(page);
  for (const stage of ['thong-tin-chung', 'khoi-tao-hop-dong', 'xay-dung-ha-tang', 'giao-tru', 'lap-tru', 'nghiem-thu', 'on-tram']) {
    await page.goto(`/admin/on-tram/${stage}?tab=all`);
    const table = page.locator('table.personal-table');
    await expect(table.getByText('TEST-501', { exact: true })).toBeVisible();
    const cell = table.getByText(longAddress, { exact: true }).first();
    await expect(cell).toBeVisible();
    expect(await cell.evaluate(el => getComputedStyle(el).textOverflow)).not.toBe('ellipsis');
    const widths = await table.locator('thead tr').first().locator('th:not(.personal-index)').evaluateAll(cells => cells.map(el => el.getBoundingClientRect().width));
    expect(widths.every(width => width >= 119.5)).toBe(true);
    await expect(page.locator('.personal-table-settings summary')).toBeVisible();
  }
  await page.goto('/admin/on-tram/khoi-tao-hop-dong?tab=all');
  await page.locator('.personal-table-settings summary').click();
  await page.getByLabel('Cột đóng băng').selectOption('1');
  await page.goto('/admin/on-tram/khoi-tao-hop-dong?tab=completed');
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('1');
  await page.goto('/admin/on-tram/xay-dung-ha-tang?tab=all');
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('3');
  expect(errors).toEqual([]);
});

test('preferences remain separate by user and mobile keeps scrollable area', async ({ page }) => {
  let userId = 1;
  const errors = await setup(page, false, () => userId);
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.locator('.personal-table-settings summary').click();
  await page.getByLabel('Cột đóng băng').selectOption('1');
  userId = 2;
  await page.reload();
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('3');
  await page.getByLabel('Cột đóng băng').selectOption('5');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Màn hình hẹp: tạm giảm số cột đóng băng để có thể cuộn bảng.')).toBeVisible();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('5');
  expect(await page.locator('table.personal-table').evaluate(table => {
    const wrap = table.parentElement;
    return wrap.scrollWidth > wrap.clientWidth &&
      [...table.querySelectorAll('thead tr:first-child .dt-frozen')]
        .every(cell => cell.getBoundingClientRect().right <= wrap.getBoundingClientRect().right - 79);
  })).toBe(true);
  const handle = page.getByRole('separator', { name: 'Chỉnh độ rộng Mã trạm' });
  const handleBox = await handle.boundingBox();
  await handle.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 7, button: 0, clientX: handleBox.x });
  await page.evaluate(x => {
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'touch', pointerId: 7, clientX: x + 40 }));
    window.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', pointerId: 7, clientX: x + 40 }));
  }, handleBox.x);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tmt.userTablePrefs.v1.2.on.contract')).widths.ma_tram)).toBeGreaterThan(150);
  userId = 1;
  await page.reload();
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('1');
  expect(errors).toEqual([]);
});

test('storage errors are shown and corrupted settings can be reset', async ({ page }) => {
  const errors = await setup(page);
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('tmt.userTablePrefs.v1.')) throw new Error('Bộ nhớ không khả dụng');
      return original.call(this, key, value);
    };
  });
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.locator('.personal-table-settings summary').click();
  await page.getByLabel('Cột đóng băng').selectOption('1');
  await expect(page.getByRole('alert')).toContainText('Không lưu được cấu hình bảng');
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('3');
  expect(errors).toEqual([]);
});

test('corrupted settings can be reset without reimporting old preferences', async ({ page }) => {
  const errors = await setup(page, true);
  await page.addInitScript(() => {
    if (!localStorage.getItem('corrupt-seeded')) {
      localStorage.setItem('corrupt-seeded', '1');
      localStorage.setItem('tmt.userTablePrefs.v1.1.proposals.general', '{broken');
    }
  });
  await page.goto('/admin/proposals?tab=completed');
  await expect(page.getByRole('alert')).toContainText('Không đọc được cấu hình bảng');
  await page.locator('.personal-table-settings summary').click();
  await page.getByRole('button', { name: 'Khôi phục mặc định' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('3');
  expect(errors).toEqual([]);
});

test('legacy preference with no hidden columns keeps all selected', async ({ page }) => {
  const errors = await setup(page, true);
  await page.addInitScript(() => {
    localStorage.setItem('legacy-seeded', '1');
    localStorage.setItem('tmt.userTablePrefs.1.proposals.completed', JSON.stringify({
      hiddenColumnKeys: [], columnWidths: {}, frozenColumns: 0
    }));
  });
  await page.goto('/admin/proposals?tab=completed');
  await expect(page.locator('table.personal-table').getByRole('columnheader', { name: 'Trạng thái Quy trình' })).toBeVisible();
  await page.locator('.personal-table-settings summary').click();
  await expect(page.getByLabel('Cột đóng băng')).toHaveValue('0');
  expect(errors).toEqual([]);
});

test('proposal selection mode preserves batch actions and clears selection when exited', async ({ page }) => {
  test.setTimeout(60000);
  const errors = await setup(page);
  const deleted = [];
  let exported;
  await page.route('**/api/admin/proposals?**', route => route.fulfill({ json: {
    success: true,
    data: [proposal, { ...proposal, id: 2, ma_de_xuat: 'DX-02' }],
    pagination: { page: 1, limit: 20, total: 2, totalPages: 1 }
  } }));
  await page.route('**/api/admin/proposals/reports', route => {
    exported = route.request().postDataJSON().proposalIds;
    return route.fulfill({ contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', body: 'fixture' });
  });
  await page.route('**/api/admin/proposals/duplicates?**', route => route.fulfill({ json: {
    success: true, data: { pairs: [], duplicate_proposal_ids: [], duplicate_station_ids: [] }
  } }));
  await page.route(/\/api\/admin\/proposals\/[12]$/, route => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deleted.push(Number(new URL(route.request().url()).pathname.split('/').pop()));
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/admin/proposals');
  const table = page.locator('table.personal-table');
  await expect(table.getByText('DX-01', { exact: true })).toBeVisible();
  await expect(table.locator('input[type="checkbox"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chọn đề xuất', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Thoát chọn' })).toHaveAttribute('aria-pressed', 'true');
  await expect(table.locator('tbody input[type="checkbox"]')).toHaveCount(2);
  await table.locator('tbody input[type="checkbox"]').first().check();
  await expect(page.getByText('Đã chọn: 1 đề xuất')).toBeVisible();
  await page.getByTitle('Thao tác', { exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Xuất báo cáo đề xuất/ }).click();
  await download;
  expect(exported).toEqual([1]);

  await page.getByRole('button', { name: 'Thoát chọn' }).click();
  await expect(table.locator('input[type="checkbox"]')).toHaveCount(0);
  await expect(page.getByText('Đã chọn: 1 đề xuất')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chọn đề xuất', exact: true }).click();
  await expect(table.locator('tbody input[type="checkbox"]:checked')).toHaveCount(0);
  await table.locator('thead input[type="checkbox"]').check();
  await expect(page.getByText('Đã chọn: 2 đề xuất')).toBeVisible();
  await page.getByRole('button', { name: 'Bỏ chọn', exact: true }).click();
  await expect(table.locator('tbody input[type="checkbox"]:checked')).toHaveCount(0);
  await table.locator('thead input[type="checkbox"]').check();
  await page.getByRole('tab', { name: /Các đề xuất đã hoàn thành/ }).click();
  await page.getByRole('tab', { name: 'Tất cả đề xuất' }).click();
  await expect(page.getByRole('button', { name: 'Chọn đề xuất', exact: true })).toBeVisible();
  await expect(table.locator('input[type="checkbox"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chọn đề xuất', exact: true }).click();
  await expect(table.locator('tbody input[type="checkbox"]:checked')).toHaveCount(0);
  await table.locator('thead input[type="checkbox"]').check();
  await page.getByRole('button', { name: 'Check trùng', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Thoát chọn' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click();
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await page.getByRole('button', { name: 'Chọn đề xuất', exact: true }).click();
  await expect(table.locator('tbody input[type="checkbox"]:checked')).toHaveCount(0);
  await table.locator('thead input[type="checkbox"]').check();
  await page.getByRole('button', { name: 'Xóa (2)', exact: true }).click();
  await page.getByRole('button', { name: 'Xóa', exact: true }).click();
  await expect.poll(() => deleted).toEqual([1, 2]);
  await expect(table.locator('tbody input[type="checkbox"]:checked')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('NPP cannot enter proposal selection mode', async ({ page }) => {
  const errors = await setup(page, false, () => 1, 'NPP');
  await page.goto('/admin/proposals');
  const table = page.locator('table.personal-table');
  await expect(table.getByText('DX-01', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chọn đề xuất', exact: true })).toHaveCount(0);
  await expect(table.locator('input[type="checkbox"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
