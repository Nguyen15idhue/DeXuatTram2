const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { PDFDocument } = require(path.resolve(__dirname, '..', 'backend', 'node_modules', 'pdf-lib'));
const PizZip = require('../backend/node_modules/pizzip');
const fs = require('node:fs/promises');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

for (const stage of ['save', 'preview']) {
  test(`save-and-preview surfaces ${stage} failure without pretending the proposal was not saved`, async ({ page }) => {
    let investor = 'Before', previews = 0;
    await page.addInitScript(() => localStorage.setItem('token', 'report-error-fixture'));
    await page.route('**/api/**', async route => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      let data = [];
      if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
      else if (pathname.endsWith('/admin/proposal-reports')) data = [{
        id: 4, ma_de_xuat: 'DX-4', status: 'PROPOSAL_REPORT_CREATING', can_upload: true, custom_data: {},
      }];
      else if (pathname.endsWith('/generation-options')) data = {
        templates: [{ id: 10, name: 'Report', fields: [{ key: 'investor', label: 'Investor', type: 'text', value: investor }], input_fields: [] }],
        draft: { chot_so_luong_tru: [{ mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60' }],
          ngay_du_kien_on: '2027-01-15', revision: 'r', proposal_revision: 'p' },
      };
      else if (pathname.endsWith('/generation-draft')) {
        if (stage === 'save') return route.fulfill({ status: 409, json: { success: false, message: 'Thông tin đề xuất đã thay đổi' } });
        investor = request.postDataJSON().field_edits[0].values.investor;
        data = { changed: true, values: { investor }, revision: 'r', proposal_revision: 'p2',
          chot_so_luong_tru: [{ mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60' }] };
      } else if (pathname.endsWith('/generation-preview')) {
        previews++;
        return route.fulfill({ status: 503, json: { success: false, message: 'Không chuyển được PDF' } });
      } else if (pathname.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [] };
      else if (pathname.endsWith('/assistant/status')) data = {};
      await route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1, limit: 20 } } });
    });
    await page.goto('/admin/proposals/lap-to-trinh?tab=all');
    await page.getByRole('button', { name: 'Xem thử mẫu' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Mẫu BCĐX').selectOption('10');
    await dialog.getByLabel('Investor').fill('After');
    await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
    await expect(dialog.getByText(stage === 'save'
      ? 'Thông tin đề xuất đã thay đổi'
      : 'Đã lưu thông tin đề xuất, trụ chốt và ngày ON. Không chuyển được PDF', { exact: true })).toBeVisible();
    expect(previews).toBe(stage === 'save' ? 0 : 1);
    await expect(dialog.getByRole('button', { name: 'Tải Word (.docx)' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
    await page.getByRole('button', { name: 'Xem thử mẫu' }).click();
    await dialog.getByLabel('Mẫu BCĐX').selectOption('10');
    await expect(dialog.getByLabel('Investor')).toHaveValue(stage === 'save' ? 'Before' : 'After');
  });
}

test('NQ_LK shares typed keys both ways and invalidates only affected previews', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const bytes = Buffer.from(await pdf.save());
  const errors = [];
  const previews = [];
  const saves = [];
  let savedInvestor = 'Default';
  const rows = [
    { mo_hinh: 'NQ', so_luong: 1, loai_tru: 'DC60' },
    { mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60' },
  ];
  const fields = [{ key: 'investor', label: 'Investor', type: 'text', value: 'Default' }];
  const inputs = [
    { key: 'delivery', label: 'Delivery', type: 'date', value: '' },
    { key: 'quantity', label: 'Quantity', type: 'number', value: '99' },
  ];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const req = route.request();
    const name = new URL(req.url()).pathname;
    let data = [];
    if (name.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (name.endsWith('/admin/proposal-reports')) data = [{
      id: 4, ma_de_xuat: 'DX-4', status: 'PROPOSAL_REPORT_CREATING', can_upload: true, custom_data: {},
    }];
    else if (name.endsWith('/generation-options')) data = {
      model: 'NQ_LK', templates: [], documents: [],
      templates_by_model: {
        NQ: [{ id: 21, name: 'NQ', fields, input_fields: [...inputs, { key: 'private_nq', label: 'Private NQ', type: 'text' }] }],
        LK: [{ id: 22, name: 'LK', fields, input_fields: inputs }],
      },
      draft: { chot_so_luong_tru: rows, ngay_du_kien_on: '2026-12-01', revision: 'r', proposal_revision: 'p' },
    };
    else if (name.endsWith('/generation-draft')) {
      const request = req.postDataJSON();
      saves.push(request);
      const investor = request.field_edits[0].values.investor;
      data = { chot_so_luong_tru: rows, revision: 'r', proposal_revision: 'p',
        changed: investor !== savedInvestor, values: { investor } };
      savedInvestor = investor;
    }
    else if (name.endsWith('/generation-preview')) {
      previews.push(req.postDataJSON());
      const zip = new PizZip();
      zip.file('word/document.xml', `<w:t>${req.postDataJSON().report_model}:${savedInvestor}</w:t>`);
      data = { pdf: bytes.toString('base64'), docx: zip.generate({ type: 'nodebuffer' }).toString('base64'),
        proof: 'proof', warnings: [], blocking: [],
        signature_anchors: { anchors: [], candidates: [] } };
    } else if (name.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [] };
    else if (name.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (name.endsWith('/assistant/status')) data = {};
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      success: true, data, pagination: { page: 1, total: 1, totalPages: 1, limit: 20 },
    }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'shared-data-test'));
  await page.goto('/admin/proposals/lap-to-trinh?tab=all');
  await page.getByRole('button', { name: 'Tạo BCĐX tự động' }).click();
  const dialog = page.getByRole('dialog');
  const previewButton = dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true });
  const sendButton = dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' });
  const tabNq = dialog.getByRole('button', { name: 'Nhượng quyền (NQ)', exact: true });
  const tabLk = dialog.getByRole('button', { name: 'Liên kết (LK)', exact: true });
  await dialog.getByLabel('Mẫu BCĐX').selectOption('21');
  await dialog.getByLabel('Investor').fill('Shared investor');
  await dialog.getByLabel('Delivery').fill('2026-12-20');
  await dialog.getByLabel('Quantity').fill('0');
  await previewButton.click();
  await expect.poll(() => previews.length).toBe(1);
  expect(previews[0].inputs.delivery).toBe('2026-12-20');
  expect(saves[0].proposal_revision).toBe('p');
  expect(saves[0].field_edits).toEqual([{ template_id: 21, values: { investor: 'Shared investor' } }]);
  const downloadNq = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Tải Word (.docx)' }).click();
  const nqWord = await downloadNq;
  expect(nqWord.suggestedFilename()).toBe('BCDX_NQ_DX-4.docx');
  expect(new PizZip(await fs.readFile(await nqWord.path())).file('word/document.xml').asText()).toContain('NQ:Shared investor');
  await tabLk.click();
  await dialog.getByLabel('Mẫu BCĐX').selectOption('22');
  await expect(dialog.getByLabel('Investor')).toHaveValue('Shared investor');
  await expect(dialog.getByLabel('Delivery')).toHaveValue('2026-12-20');
  await expect(dialog.getByLabel('Quantity')).toHaveValue('0');
  await previewButton.click();
  await expect(sendButton).toBeEnabled();
  const downloadLk = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Tải Word (.docx)' }).click();
  expect((await downloadLk).suggestedFilename()).toBe('BCDX_LK_DX-4.docx');
  await dialog.getByLabel('Investor').fill('');
  await expect(dialog.getByRole('button', { name: 'Tải Word (.docx)' })).toHaveCount(0);
  await expect(sendButton).toBeDisabled();
  await tabNq.click();
  await expect(dialog.getByLabel('Investor')).toHaveValue('');
  await expect(dialog.locator('[data-proposal-page]')).toHaveCount(0);
  await previewButton.click();
  await tabLk.click();
  await previewButton.click();
  await expect(sendButton).toBeEnabled();
  const beforePrivateChange = previews.length;
  await tabNq.click();
  await dialog.getByLabel('Private NQ').fill('Private');
  await expect(sendButton).toBeDisabled();
  await previewButton.click();
  await expect(sendButton).toBeEnabled();
  expect(previews.length).toBe(beforePrivateChange + 1);
  expect(previews.at(-1).inputs.delivery).toBe('2026-12-20');
  expect(previews.at(-1).inputs.quantity).toBe('0');
  expect(errors).toEqual([]);
});

test('GĐKV chọn, thay, xóa và căn ô ký trên PDF xem thử trước khi gửi duyệt', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  pdf.addPage([600, 800]);
  const bytes = Buffer.from(await pdf.save());
  let submitted;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const req = route.request();
    const name = new URL(req.url()).pathname;
    let data = [];
    if (name.endsWith('/auth/me')) data = { user: { id: 1, role: 'SALES', full_name: 'GĐKV Test' } };
    else if (name.endsWith('/admin/proposal-reports')) data = [{ id: 4, ma_de_xuat: 'DX-4', status: 'PROPOSAL_REPORT_CREATING', can_upload: true, custom_data: {} }];
    else if (name.endsWith('/generation-options')) data = {
      templates: [{ id: 10, name: 'Mẫu', fields: [], input_fields: [
        { key: 'note', label: 'Ghi chú BCĐX', type: 'text', value: '', required: true }
      ] }],
      draft: { chot_so_luong_tru: [{ mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60' }], ngay_du_kien_on: '2026-12-01', revision: 'r' }
    };
    else if (name.endsWith('/generation-draft')) data = { chot_so_luong_tru: [{ mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60' }], revision: 'r' };
    else if (name.endsWith('/generation-preview')) data = {
      pdf: bytes.toString('base64'), proof: 'proof', warnings: [], blocking: [],
      signature_anchors: { anchors: [{ anchor_token: 'sign_gdkv', found: true, user_id: 7, user_name: 'Signer One',
        page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.3, box_height: 0.15 }],
        candidates: [{ id: 7, full_name: 'Signer One' }, { id: 8, full_name: 'Signer Two' }, { id: 9, full_name: 'Signer Three' }] }
    };
    else if (name.endsWith('/generate')) {
      submitted = req.postData();
      data = { id: 4, status: 'PROPOSAL_REPORT_REVIEWING' };
    } else if (name.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [] };
    else if (name.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (name.endsWith('/assistant/status')) data = {};
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data, pagination: { page: 1, total: 1, totalPages: 1, limit: 20 } }) });
  });

  await page.addInitScript(() => localStorage.setItem('token', 'report-preview-test'));
  await page.goto('/admin/proposals/lap-to-trinh?tab=all');
  await page.getByRole('button', { name: 'Xem thử mẫu' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Mẫu BCĐX').selectOption('10');
  await expect(dialog.getByLabel('Ghi chú BCĐX (bắt buộc)')).toBeVisible();
  await expect(dialog.getByLabel('sdt_gdkv (bắt buộc)')).toHaveCount(0);
  await dialog.getByLabel('Ghi chú BCĐX (bắt buộc)').fill('Đã nhập');
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  const overlay = dialog.locator('[data-signer-overlay-id="7"]');
  await expect(overlay).toBeVisible();
  await dialog.getByLabel('Chọn người ký').selectOption('9');
  await dialog.getByRole('button', { name: 'Thêm người ký' }).click();
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await expect(dialog.locator('[data-signer-overlay-id="9"]')).toHaveCount(0);
  await expect(overlay).toBeVisible();
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();
  await page.mouse.move(box.x + 25, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 65, { steps: 5 });
  await page.mouse.up();
  expect(parseFloat(await overlay.evaluate(node => node.style.left))).toBeGreaterThan(10);
  const widthBefore = parseFloat(await overlay.evaluate(node => node.style.width));
  const handle = await overlay.locator('span.cursor-nwse-resize').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 30, handle.y + 20, { steps: 4 });
  await page.mouse.up();
  expect(parseFloat(await overlay.evaluate(node => node.style.width))).toBeGreaterThan(widthBefore);
  await dialog.getByLabel('Chọn người ký').selectOption('8');
  await dialog.getByRole('button', { name: 'Thêm người ký' }).click();
  await expect(dialog.locator('[data-signer-overlay-id="8"]')).toBeVisible();
  await dialog.getByLabel('Trang ký của Signer Two').fill('2');
  await expect(dialog.locator('[data-proposal-overlay-page="2"] [data-signer-overlay-id="8"]')).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Người ký Signer One', exact: true }).selectOption('9');
  await expect(dialog.locator('[data-signer-overlay-id="7"]')).toHaveCount(0);
  await expect(dialog.locator('[data-signer-overlay-id="9"]')).toBeVisible();
  await dialog.getByRole('button', { name: 'Xóa người ký Signer Two' }).click();
  await expect(dialog.locator('[data-signer-overlay-id="8"]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' }).click();
  await page.getByRole('button', { name: 'Gửi duyệt', exact: true }).click();
  await expect.poll(() => submitted).toContain('"user_id":9');
  expect(submitted).not.toContain('"user_id":8');
  expect(submitted).toContain('"anchor_token":null');
  expect(Number(submitted.match(/"pos_x":([0-9.]+)/)[1])).toBeGreaterThan(0.1);
  expect(errors).toEqual([]);
});

test('NQ_LK xem hai PDF từ một nháp và gửi duyệt cùng lúc', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const bytes = Buffer.from(await pdf.save());
  const previews = [];
  const savedDrafts = [];
  let saves = 0;
  let submitted = '';
  let rejectChangedPhone = true;
  const errors = [];
  const rows = [
    { mo_hinh: 'NQ', so_luong: 2, loai_tru: 'DC60' },
    { mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC120' }
  ];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const req = route.request();
    const name = new URL(req.url()).pathname;
    let data = [];
    if (name.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (name.endsWith('/admin/proposal-reports')) data = [{ id: 4, ma_de_xuat: 'DX-4', status: 'PROPOSAL_REPORT_CREATING', can_upload: true, custom_data: {} }];
    else if (name.endsWith('/generation-options')) data = {
      model: 'NQ_LK', templates: [], documents: [],
      templates_by_model: {
        NQ: [{ id: 21, name: 'Mẫu NQ', fields: [{ key: 'ten', label: 'Tên khách', type: 'text', value: 'Cũ' }], input_fields: [] }],
        LK: [{ id: 22, name: 'Mẫu LK', fields: [{ key: 'ten', label: 'Tên khách', type: 'text', value: 'Cũ' }], input_fields: [] }]
      },
      draft: { chot_so_luong_tru: rows, ngay_du_kien_on: '2026-12-01', revision: 'r' }
    };
    else if (name.endsWith('/data-lists/18')) data = {
      columns_config: [{ key: 'ten' }, { key: 'gia' }, { key: 'gia_uu_dai' }],
      rows: [{ data: { ten: 'DC60', gia: 100, gia_uu_dai: 80 } }, { data: { ten: 'DC120', gia: 200, gia_uu_dai: 150 } },
        { data: { ten: 'DC180', gia: 1234567, gia_uu_dai: 900000 } }]
    };
    else if (name.endsWith('/generation-draft')) {
      saves++;
      const request = req.postDataJSON();
      savedDrafts.push(request);
      data = { chot_so_luong_tru: request.chot_so_luong_tru, ngay_du_kien_on: '2026-12-01', revision: 'saved' };
    } else if (name.endsWith('/generation-preview')) {
      const request = req.postDataJSON();
      previews.push(request);
      data = { pdf: bytes.toString('base64'), proof: `proof-${request.report_model}`, warnings: [], blocking: [],
        signature_anchors: { anchors: [], candidates: [] } };
    } else if (name.endsWith('/generate-pair')) {
      if (rejectChangedPhone) {
        rejectChangedPhone = false;
        return route.fulfill({ status: 409, contentType: 'application/json',
          body: JSON.stringify({ success: false, message: 'SĐT GĐKV quản lý hoặc vai trò tài khoản đã thay đổi, vui lòng xem lại PDF' }) });
      }
      submitted = req.postDataBuffer().toString();
      data = { id: 4, status: 'PROPOSAL_REPORT_REVIEWING' };
    } else if (name.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [] };
    else if (name.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (name.endsWith('/assistant/status')) data = {};
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data, pagination: { page: 1, total: 1, totalPages: 1, limit: 20 } }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'report-pair-test'));
  await page.goto('/admin/proposals/lap-to-trinh?tab=all');
  await page.getByRole('button', { name: 'Xem thử mẫu' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Trụ chốt NQ')).toContainText('2 × DC60');
  await expect(dialog.getByLabel('Trụ chốt LK')).toContainText('1 × DC120');
  await dialog.getByRole('button', { name: 'Nhập số lượng trụ chốt' }).click();
  const poleDialog = page.getByRole('dialog').last();
  const nq = poleDialog.getByRole('heading', { name: 'Trụ chốt Nhượng quyền (NQ)' }).locator('..');
  const lk = poleDialog.getByRole('heading', { name: 'Trụ chốt Liên kết (LK)' }).locator('..');
  await expect(nq.getByRole('columnheader', { name: 'Giá niêm yết', exact: true })).toBeVisible();
  await expect(nq.locator('tbody tr').first().locator('td').nth(3)).toHaveText('100 ₫');
  await expect(nq.locator('tbody tr').first().locator('td').nth(4)).toHaveText('80 ₫');
  await nq.getByRole('combobox').selectOption('DC180');
  await expect(nq.locator('tbody tr').first().locator('td').nth(3)).toHaveText('1.234.567 ₫');
  await expect(nq.locator('tbody tr').first().locator('td').nth(4)).toHaveText('900.000 ₫');
  await expect(nq.locator('tbody tr').first().locator('td').nth(5)).toHaveText('1.800.000 ₫');
  await nq.getByRole('combobox').selectOption('DC60');
  await nq.getByRole('spinbutton').fill('3');
  await lk.getByRole('spinbutton').fill('6');
  await expect(nq).toContainText('240');
  await expect(lk).toContainText('1.200');
  await nq.getByRole('button', { name: 'Thêm dòng NQ' }).click();
  await nq.getByRole('spinbutton').last().fill('1');
  await nq.locator('tbody tr').last().getByRole('combobox').selectOption({ label: 'DC60' });
  await expect(nq).toContainText('320');
  await nq.locator('tbody tr').last().getByRole('button', { name: 'Xóa dòng' }).click();
  await expect(nq).toContainText('240');
  await poleDialog.getByRole('button', { name: 'Áp dụng cho bản xem thử' }).click();
  await expect(dialog.getByLabel('Trụ chốt NQ')).toContainText('3 × DC60');
  await expect(dialog.getByLabel('Trụ chốt LK')).toContainText('6 × DC120');
  await dialog.getByLabel('Mẫu BCĐX').selectOption('21');
  await dialog.getByLabel('Tên khách').fill('Tên chung');
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Liên kết (LK)' }).click();
  await dialog.getByLabel('Mẫu BCĐX').selectOption('22');
  await expect(dialog.getByLabel('Tên khách')).toHaveValue('Tên chung');
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeEnabled();
  expect(saves).toBe(2);
  expect(savedDrafts[0].chot_so_luong_tru.map(item => [item.mo_hinh, item.so_luong])).toEqual([['NQ', 3], ['LK', 6]]);
  expect(previews.map(item => [item.report_model, item.saved_draft_revision, item.values.ten]))
    .toEqual([['NQ', 'saved', 'Tên chung'], ['LK', 'saved', 'Tên chung']]);
  await dialog.getByLabel('Tên khách').fill('Tên mới');
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Nhượng quyền (NQ)' }).click();
  await expect(dialog.getByLabel('Tên khách')).toHaveValue('Tên mới');
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await dialog.getByRole('button', { name: 'Liên kết (LK)' }).click();
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeEnabled();
  expect(saves).toBe(4);
  await dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' }).click();
  await expect(page.getByText('Gửi đồng thời hai BCĐX NQ và LK.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Gửi duyệt', exact: true }).click();
  await expect(dialog.getByText('SĐT GĐKV quản lý hoặc vai trò tài khoản đã thay đổi, vui lòng xem lại PDF')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await dialog.getByRole('button', { name: 'Nhượng quyền (NQ)' }).click();
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' }).click();
  await page.getByRole('button', { name: 'Gửi duyệt', exact: true }).click();
  await expect.poll(() => submitted).toContain('"model":"NQ"');
  expect(submitted).toContain('"model":"LK"');
  expect(submitted).toContain('name="file_NQ"');
  expect(submitted).toContain('name="file_LK"');
  expect(errors).toEqual([]);
});

test('NQ_LK xác nhận giữ file cũ chưa phân loại khi lập lại một tài liệu', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const bytes = Buffer.from(await pdf.save());
  const rows = [
    { mo_hinh: 'NQ', so_luong: 1, loai_tru: 'DC60' },
    { mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60' }
  ];
  let submitted = '';
  await page.route('**/api/**', async route => {
    const req = route.request();
    const name = new URL(req.url()).pathname;
    let data = [];
    if (name.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (name.endsWith('/admin/proposal-reports')) data = [{ id: 4, ma_de_xuat: 'DX-4', status: 'PROPOSAL_REPORT_RE_CREATING', can_upload: true, custom_data: {} }];
    else if (name.endsWith('/generation-options')) data = {
      model: 'NQ_LK', templates: [],
      documents: [{ id: 7, report_model: null, source_file: { id: 42, name: 'File cũ.pdf' }, signing_file: { id: 42, name: 'File cũ.pdf', mime_type: 'application/pdf' } }],
      templates_by_model: { NQ: [{ id: 21, name: 'Mẫu NQ', fields: [], input_fields: [] }], LK: [] },
      draft: { chot_so_luong_tru: rows, ngay_du_kien_on: '2026-12-01', revision: 'r' }
    };
    else if (name.endsWith('/generation-draft')) data = { chot_so_luong_tru: rows, ngay_du_kien_on: '2026-12-01', revision: 'saved' };
    else if (name.endsWith('/generation-preview')) data = {
      pdf: bytes.toString('base64'), proof: 'proof-NQ', warnings: [], blocking: [], signature_anchors: { anchors: [], candidates: [] }
    };
    else if (name.endsWith('/generate-pair')) {
      submitted = req.postDataBuffer().toString();
      data = { id: 4, status: 'PROPOSAL_REPORT_REVIEWING' };
    } else if (name.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [] };
    else if (name.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (name.endsWith('/assistant/status')) data = {};
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data, pagination: { page: 1, total: 1, totalPages: 1, limit: 20 } }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'report-pair-retain-test'));
  await page.goto('/admin/proposals/lap-to-trinh?tab=all');
  await page.getByRole('button', { name: 'Xem thử mẫu' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Mẫu BCĐX').selectOption('21');
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await dialog.getByRole('button', { name: 'Liên kết (LK)' }).click();
  await dialog.getByLabel('Tài liệu LK').selectOption('7');
  await expect(dialog.getByText('File giữ lại có thể không khớp trụ hoặc thông tin mới.', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' }).click();
  await expect(page.getByText('File giữ lại có thể không khớp dữ liệu mới.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Gửi duyệt', exact: true }).click();
  await expect.poll(() => submitted).toContain('"retained_document_id":"7"');
  expect(submitted).toContain('"confirm_retained":true');
  expect(submitted).toContain('name="file_NQ"');
  expect(submitted).not.toContain('name="file_LK"');
});

test('NQ_LK chỉ còn trụ NQ yêu cầu xác nhận đổi mô hình', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const bytes = Buffer.from(await pdf.save());
  const rows = [{ mo_hinh: 'NQ', so_luong: 1, loai_tru: 'DC60' }];
  let submitted = '';
  await page.route('**/api/**', async route => {
    const req = route.request();
    const name = new URL(req.url()).pathname;
    let data = [];
    if (name.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
    else if (name.endsWith('/admin/proposal-reports')) data = [{ id: 4, ma_de_xuat: 'DX-4', status: 'PROPOSAL_REPORT_CREATING', can_upload: true, custom_data: {} }];
    else if (name.endsWith('/generation-options')) data = {
      model: 'NQ_LK', templates: [], documents: [],
      templates_by_model: { NQ: [{ id: 21, name: 'Mẫu NQ', fields: [], input_fields: [] }], LK: [] },
      draft: { chot_so_luong_tru: rows, ngay_du_kien_on: '2026-12-01', revision: 'r' }
    };
    else if (name.endsWith('/generation-draft')) data = { chot_so_luong_tru: rows, ngay_du_kien_on: '2026-12-01', revision: 'saved' };
    else if (name.endsWith('/generation-preview')) data = {
      pdf: bytes.toString('base64'), proof: 'proof-NQ', warnings: [], blocking: [], signature_anchors: { anchors: [], candidates: [] }
    };
    else if (name.endsWith('/generate')) {
      submitted = req.postDataBuffer().toString();
      data = { id: 4, status: 'PROPOSAL_REPORT_REVIEWING' };
    } else if (name.endsWith('/filter-options')) data = { owners: [], managers: [], provinces: [], models: [], regions: [] };
    else if (name.endsWith('/views')) data = [{ id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }];
    else if (name.endsWith('/assistant/status')) data = {};
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data, pagination: { page: 1, total: 1, totalPages: 1, limit: 20 } }) });
  });
  await page.addInitScript(() => localStorage.setItem('token', 'report-single-model-test'));
  await page.goto('/admin/proposals/lap-to-trinh?tab=all');
  await page.getByRole('button', { name: 'Xem thử mẫu' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Mẫu BCĐX').selectOption('21');
  await dialog.getByRole('button', { name: 'Lưu và xem thử', exact: true }).click();
  await dialog.getByRole('button', { name: 'Xác nhận gửi duyệt' }).click();
  await expect(page.getByText('Xác nhận đổi mô hình đề xuất thành NQ', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Gửi duyệt', exact: true }).click();
  await expect.poll(() => submitted).toContain('name="confirm_model_change"');
  expect(submitted).toContain('true');
});
