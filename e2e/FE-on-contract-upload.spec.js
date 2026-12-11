const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

for (const retry of [false, true]) {
test(`contract modal calculates expiry from the term and uploads multiple files${retry ? ' with retry' : ''}`, async ({ page }) => {
  const errors = [];
  let uploaded = 0;
  let uploadFailed = false;
  const completed = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (pathname.endsWith('/charging-stations')) data = [{
      id: 501, ma_tram: 'ON-501', proposal_id: 77, status: 'ONBOARDING',
      contract_status: 'DOING', can_update_contract: true
    }];
    else if (pathname.endsWith('/files/upload')) {
      if (retry && uploaded === 1 && !uploadFailed) {
        uploadFailed = true;
        return route.fulfill({ status: 500, contentType: 'application/json',
          body: JSON.stringify({ success: false, message: 'Upload interrupted' }) });
      }
      data = { id: 100 + ++uploaded };
    }
    else if (pathname.endsWith('/contract/complete')) {
      completed.push(route.request().postDataJSON());
    }
    else if (pathname.endsWith('/activity')) data = [{
      id: 1, action: 'contract_status_changed', actor_name: 'Back Office lịch sử',
      created_at: '2026-11-16T08:00:00+07:00', reject_reason: 'Đã gửi hợp đồng',
      changed_fields: { contract_status: { old: 'NOT', new: 'DOING' } }
    }];
    await route.fulfill({ contentType: 'application/json',
      body: JSON.stringify({ success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'contract-test'));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Đang ký', exact: true }).click();
  expect(await page.locator('.modal-box').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(1100);
  await expect(page.getByRole('cell', { name: 'Back Office lịch sử', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Đã gửi hợp đồng', exact: true })).toBeVisible();
  await expect(page.locator('#contract-files')).toHaveCount(0);
  await page.getByLabel('Trạng thái hợp đồng', { exact: true }).selectOption('DONE');
  const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }));
  await expect(page.getByRole('textbox', { name: 'Ghi chú', exact: true })).toBeVisible();
  await expect(page.getByLabel('Ngày hiệu lực hợp đồng', { exact: true })).toHaveValue(today.split('-').reverse().join('/'));
  await expect(page.getByLabel('Ngày hết hạn hợp đồng', { exact: true })).toHaveCount(0);
  await page.locator('#contract-files').setInputFiles([
    { name: 'contract.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') }
  ]);
  await page.locator('#contract-files').setInputFiles([
    { name: 'annex.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('mock docx') }
  ]);
  await page.getByLabel('Số hợp đồng', { exact: true }).fill('HD-01');
  await page.getByLabel('Ngày hiệu lực hợp đồng', { exact: true }).fill('29/02/2024');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByText('Vui lòng nhập ngày hiệu lực hợp lệ và thời hạn hợp đồng là số năm nguyên dương')).toBeVisible();
  await page.getByLabel('Thời hạn hợp đồng (năm)', { exact: true }).fill('0');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByText('Vui lòng nhập ngày hiệu lực hợp lệ và thời hạn hợp đồng là số năm nguyên dương')).toBeVisible();
  await page.getByLabel('Thời hạn hợp đồng (năm)', { exact: true }).fill('1.5');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('thời hạn hợp đồng là số năm nguyên dương');
  expect(uploaded).toBe(0);
  await page.getByLabel('Thời hạn hợp đồng (năm)', { exact: true }).fill('1');
  await expect(page.getByText('Ngày hết hạn hợp đồng: 28/02/2025')).toBeVisible();
  await page.getByRole('textbox', { name: 'Ghi chú', exact: true }).fill('Hợp đồng và phụ lục');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  if (retry) {
    await expect(page.getByText('Upload interrupted')).toBeVisible();
    expect(uploaded).toBe(1);
    await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  }
  await expect(page.locator('#contract-files')).toHaveCount(0);
  expect(uploaded).toBe(2);
  expect(completed).toEqual([{
    file_ids: [101, 102], contract_number: 'HD-01', contract_effective_date: '2024-02-29',
    contract_expiry_date: '2025-02-28', contract_note: 'Hợp đồng và phụ lục', expected_status: 'DOING',
    expected_on_days: 90,
    expected_contract: { contract_status: 'DOING', contract_number: '', contract_effective_date: '',
      contract_expiry_date: '', contract_note: '', expected_on_days: '', contract_file_id: '', file_ids: [] }
  }]);
  expect(errors).toEqual([]);
});
}

test('keeps existing files, removes individual entries, and validates the date draft before uploading', async ({ page }) => {
  const completed = [];
  let uploaded = 0;
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (pathname.endsWith('/charging-stations')) data = [{
      id: 501, ma_tram: 'ON-501', status: 'ONBOARDING', contract_status: 'DONE',
      contract_number: 'HD-01', contract_file_id: 11,
      contract_effective_date: '2024-02-29', contract_expiry_date: '2025-02-28',
      contract_files: [{ id: 11, original_name: 'old.pdf' }, { id: 12, original_name: 'remove.pdf' }]
    }];
    else if (pathname.endsWith('/files/upload')) data = { id: 100 + ++uploaded };
    else if (pathname.endsWith('/contract/complete')) completed.push(route.request().postDataJSON());
    else if (pathname.endsWith('/activity')) data = [];
    await route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'contract-files-test'));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Đã ký xong' }).click();
  await page.getByRole('button', { name: 'Bỏ file remove.pdf' }).click();
  for (let i = 0; i < 2; i++) {
    await page.locator('#contract-files').setInputFiles({
      name: 'same.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test')
    });
  }
  await expect(page.getByRole('button', { name: 'Bỏ file same.pdf' })).toHaveCount(2);
  await page.getByRole('button', { name: 'Bỏ file same.pdf' }).first().click();
  const date = page.getByLabel('Ngày hiệu lực hợp đồng', { exact: true });
  await date.fill('29/02/2025');
  await expect(page.getByLabel('Ngày dự kiến ON trạm', { exact: true })).toHaveText('—');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('dd/mm/yyyy');
  expect(uploaded).toBe(0);
  expect(completed).toHaveLength(0);
  await page.getByRole('button', { name: 'Chọn ngày hiệu lực hợp đồng' }).click();
  await page.getByLabel('Lịch chọn ngày hiệu lực hợp đồng', { exact: true }).fill('2024-02-29');
  await expect(date).toHaveValue('29/02/2024');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect.poll(() => completed.length).toBe(1);
  expect(completed[0].file_ids).toEqual([11, 101]);
  expect(completed[0].expected_contract.file_ids).toEqual([11, 12]);
  expect(uploaded).toBe(1);
});

test('offers a native calendar fallback if the picker API is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'contract-calendar-test');
    HTMLInputElement.prototype.showPicker = undefined;
  });
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (pathname.endsWith('/charging-stations')) data = [{
      id: 501, ma_tram: 'ON-501', status: 'ONBOARDING', contract_status: 'DONE',
      contract_number: 'HD-01', contract_file_id: 11
    }];
    else if (pathname.endsWith('/activity')) data = [];
    await route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Đã ký xong' }).click();
  await page.getByRole('button', { name: 'Chọn ngày hiệu lực hợp đồng' }).click();
  const calendar = page.getByLabel('Lịch chọn ngày hiệu lực hợp đồng', { exact: true });
  await expect(calendar).toBeVisible();
  await calendar.fill('2028-02-29');
  await expect(page.getByLabel('Ngày hiệu lực hợp đồng', { exact: true })).toHaveValue('29/02/2028');
});

test('removing an uploaded draft file after a failed upload excludes it from retry', async ({ page }) => {
  let attempts = 0;
  const completed = [];
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (pathname.endsWith('/charging-stations')) data = [{
      id: 501, ma_tram: 'ON-501', status: 'ONBOARDING', contract_status: 'DONE',
      contract_number: 'HD-01', contract_file_id: 11,
      contract_effective_date: '2024-02-29', contract_expiry_date: '2025-02-28'
    }];
    else if (pathname.endsWith('/files/upload')) {
      attempts++;
      if (attempts === 2) return route.fulfill({ json: { success: false, message: 'Upload interrupted' } });
      data = { id: 100 + attempts };
    } else if (pathname.endsWith('/contract/complete')) completed.push(route.request().postDataJSON());
    else if (pathname.endsWith('/activity')) data = [];
    await route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'contract-upload-retry'));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Đã ký xong' }).click();
  await page.locator('#contract-files').setInputFiles([
    { name: 'first.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') },
    { name: 'second.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') }
  ]);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Upload interrupted');
  await page.getByRole('button', { name: 'Bỏ file first.pdf' }).click();
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect.poll(() => completed.length).toBe(1);
  expect(completed[0].file_ids).toEqual([11, 103]);
  expect(attempts).toBe(3);
});

test('reports a conflict and asks the user to reload before retrying', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (pathname.endsWith('/charging-stations')) data = [{
      id: 501, ma_tram: 'ON-501', status: 'ONBOARDING', contract_status: 'DONE',
      contract_number: 'HD-01', contract_file_id: 11,
      contract_effective_date: '2024-02-29', contract_expiry_date: '2025-02-28'
    }];
    else if (pathname.endsWith('/contract/complete')) {
      return route.fulfill({ status: 409, json: { success: false, message: 'Hợp đồng đã thay đổi' } });
    } else if (pathname.endsWith('/activity')) data = [];
    await route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'contract-conflict-test'));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Đã ký xong' }).click();
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Hợp đồng đã thay đổi');
  await expect(page.getByRole('alert')).toContainText('tải lại trang');
});

test('preserves a non-whole-year legacy expiry unless a new term is entered', async ({ page }) => {
  const completed = [];
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (pathname.endsWith('/charging-stations')) data = [{
      id: 501, ma_tram: 'ON-501', status: 'ONBOARDING', contract_status: 'DONE',
      contract_effective_date: '2024-03-01', contract_expiry_date: '2025-09-01',
      contract_file_id: 101, contract_number: 'HD-01'
    }];
    else if (pathname.endsWith('/contract/complete')) completed.push(route.request().postDataJSON());
    else if (pathname.endsWith('/activity')) data = [];
    await route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'contract-legacy-test'));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong');
  await page.getByRole('button', { name: 'Hợp đồng: Đã ký xong' }).click();
  await expect(page.getByText('Thời hạn cũ không tròn năm; giữ ngày hết hạn 2025-09-01 nếu để trống.')).toBeVisible();
  await page.getByLabel('Ngày hiệu lực hợp đồng', { exact: true }).fill('02/03/2024');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('thời hạn hợp đồng là số năm nguyên dương');
  expect(completed).toHaveLength(0);
  await page.getByLabel('Ngày hiệu lực hợp đồng', { exact: true }).fill('01/03/2024');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect.poll(() => completed.length).toBe(1);
  expect(completed[0].contract_expiry_date).toBe('2025-09-01');
  await page.getByRole('button', { name: 'Hợp đồng: Đã ký xong' }).click();
  await page.getByLabel('Thời hạn hợp đồng (năm)').fill('2');
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect.poll(() => completed.length).toBe(2);
  expect(completed[1].contract_expiry_date).toBe('2026-03-01');
});

test('contract detail displays every attachment and saved dates and note', async ({ page }) => {
  const errors = [];
  const fileRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/files/101/preview') {
      fileRequests.push({ url: route.request().url(), authorization: route.request().headers().authorization });
      return route.fulfill({ contentType: 'application/pdf', body: Buffer.from('%PDF-1.4 test') });
    }
    let data = {};
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (pathname.endsWith('/charging-stations/501')) data = {
      id: 501, ma_tram: 'ON-501', proposal_id: 77, status: 'ONBOARDING', contract_status: 'DONE',
      contract_effective_date: '2026-11-12', contract_expiry_date: '2027-11-12',
      contract_note: 'Hợp đồng và phụ lục',
      contract_files: [
        { id: 101, original_name: 'contract.pdf', mime_type: 'application/pdf' },
        { id: 102, original_name: 'annex.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
      ]
    };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'contract-detail-test'));
  await page.goto('/admin/on-tram/khoi-tao-hop-dong/501');
  await expect(page.getByRole('button', { name: 'contract.pdf', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'annex.docx', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'contract.pdf', exact: true }).click();
  await expect(page.locator('iframe[title="contract.pdf"]')).toHaveAttribute('src', /^blob:/);
  expect(fileRequests.length).toBeGreaterThan(0);
  for (const request of fileRequests) {
    expect(request.authorization).toBe('Bearer contract-detail-test');
    expect(new URL(request.url).searchParams.has('token')).toBe(false);
  }
  await expect(page.locator('div').filter({ has: page.locator('dt', { hasText: 'Ngày hiệu lực hợp đồng' }) }).filter({ hasText: '12/11/2026' }).last()).toBeVisible();
  await expect(page.getByText('12/11/2027', { exact: true })).toBeVisible();
  await expect(page.getByText('Hợp đồng và phụ lục', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
