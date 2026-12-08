const { test, expect } = require('@playwright/test');
const { PDFDocument } = require('../backend/node_modules/pdf-lib');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173', channel: 'chromium' });

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXV0AAAAASUVORK5CYII=', 'base64');
const signedFiles = [
  { id: 101, original_name: 'signed.png', mime_type: 'image/png' },
  { id: 102, original_name: 'signed.pdf', mime_type: 'application/pdf' },
  { id: 103, original_name: 'signed.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
];

async function setup(page, { legacy = false, missing = false, zipError = false, printing = false, printError = false } = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const pdfBytes = Buffer.from(await pdf.save());
  const requests = [];
  const fileRequests = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('token', 'signature-fixture'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    requests.push(pathname);
    if (/\/api\/files\/\d+\/(?:download|preview|image)$/.test(pathname)) {
      fileRequests.push({ url: request.url(), authorization: request.headers().authorization });
    }
    if (pathname.endsWith('/signed-document')) {
      requests.push(new URL(request.url()).search);
      if (printError) return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền in BCĐX' } });
      return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
    }
    if (pathname.endsWith('/download-all-files')) {
      if (zipError) return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền tải ZIP' } });
      return route.fulfill({ contentType: 'application/zip',
        headers: { 'Content-Disposition': 'attachment; filename="proposal-files.zip"' }, body: Buffer.from('PK fixture') });
    }
    if (pathname === '/api/files/101' && missing) {
      return route.fulfill({ status: 404, json: { success: false, message: 'Không tìm thấy file' } });
    }
    if (pathname === '/api/files/101') return route.fulfill({ json: { success: true, data: signedFiles[0] } });
    if (pathname === '/api/files/101/download') return route.fulfill({ contentType: 'image/png', body: png });
    if (/\/api\/files\/(102|103|201|202)\/preview$/.test(pathname)) {
      return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
    }
    let data = [];
    if (pathname.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'Tester' } };
    else if (pathname === '/api/admin/proposals/501') data = {
      id: 501, status: 'APPROVED', signed_file_id: 101, ma_de_xuat: 'DX-501', user_id: 1, custom_data: {}
    };
    else if (pathname === '/api/admin/proposal-signatures/501') data = {
      id: 501, status: 'APPROVED', signed_file_id: 101, ma_de_xuat: 'DX-501',
      sign_status: 'CEO_SIGNED', signer_total: 0, signer_signed: 0, signers: [],
      documents: printing ? [201, 202].map((id, index) => ({
        id, conversion_status: 'READY', report_model: index ? 'LK' : 'NQ',
        source_file: { id, original_name: `${index ? 'LK' : 'NQ'}.pdf`, mime_type: 'application/pdf' },
        signing_file: { id, original_name: `${index ? 'LK' : 'NQ'}.pdf`, mime_type: 'application/pdf' },
        signers: [], initial_signatures: [],
      })) : [],
      report_files: [], custom_data: {}, chairman_files: legacy ? [] : signedFiles
    };
    await route.fulfill({ json: { success: true, data } });
  });
  return { requests, fileRequests, errors };
}

test('proposal detail previews all chairman files using actual metadata', async ({ page }) => {
  const { requests, fileRequests, errors } = await setup(page);
  await page.goto('/admin/proposals/chi-tiet/501');
  await page.getByRole('button', { name: 'signed.png' }).click();
  await expect(page.getByRole('button', { name: 'Phóng to ảnh' })).toBeVisible();
  await page.locator('.legacy-modal').getByRole('button', { name: '✕', exact: true }).click();
  await page.getByRole('button', { name: 'signed.pdf' }).click();
  await expect(page.locator('iframe[title="signed.pdf"]')).toHaveAttribute('src', /^blob:/);
  await page.locator('.legacy-modal').getByRole('button', { name: '✕', exact: true }).click();
  await page.getByRole('button', { name: 'signed.docx' }).click();
  await expect(page.getByLabel('Trình xem PDF')).toBeVisible();
  await expect(page.locator('[data-pdf-page="1"]')).toBeVisible();
  await expect.poll(() => requests.includes('/api/files/103/preview')).toBe(true);
  await page.locator('.legacy-modal').getByRole('button', { name: '✕', exact: true }).click();
  expect(errors).toEqual([]);
  expect(fileRequests.length).toBeGreaterThanOrEqual(3);
  for (const request of fileRequests) {
    expect(request.authorization).toBe('Bearer signature-fixture');
    expect(new URL(request.url).searchParams.has('token')).toBe(false);
  }
});

test('printing targets the selected NQ/LK document without downloading a file', async ({ page }) => {
  const { requests, errors } = await setup(page, { printing: true });
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.goto('/admin/proposals/trinh-ky/501');
  await page.getByRole('combobox', { name: 'Tài liệu cần ký' }).selectOption('202');
  await page.getByRole('button', { name: 'In BCĐX', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'In BCĐX', exact: true });
  await expect(dialog.getByTitle('PDF in BCĐX')).toHaveAttribute('src', /^blob:/);
  await expect(dialog.getByRole('link', { name: 'Mở PDF để in' })).toHaveAttribute('href', /^blob:/);
  expect(requests).toContain('?document_id=202&format=pdf');
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(downloads).toBe(0);
  expect(errors).toEqual([]);
});

test('printing surfaces authorization errors instead of opening an empty print view', async ({ page }) => {
  await setup(page, { printing: true, printError: true });
  await page.goto('/admin/proposals/trinh-ky/501');
  await page.getByRole('button', { name: 'In BCĐX', exact: true }).click();
  await expect(page.getByText('Không có quyền in BCĐX')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'In BCĐX', exact: true })).toHaveCount(0);
});

test('legacy signed file resolves metadata before preview', async ({ page }) => {
  const { requests } = await setup(page, { legacy: true });
  await page.goto('/admin/proposals/chi-tiet/501');
  await page.getByRole('button', { name: 'signed.png' }).click();
  await expect(page.getByRole('button', { name: 'Phóng to ảnh' })).toBeVisible();
  expect(requests).toContain('/api/files/101');
});

test('legacy signed file metadata errors are visible', async ({ page }) => {
  await setup(page, { legacy: true, missing: true });
  await page.goto('/admin/proposals/chi-tiet/501');
  await expect(page.getByText('Không tìm thấy file', { exact: true })).toBeVisible();
});

test('signing detail downloads proposal ZIP and surfaces API errors', async ({ page }) => {
  const { requests } = await setup(page);
  await page.goto('/admin/proposals/trinh-ky/501');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải toàn bộ file (ZIP)' }).click();
  expect((await download).suggestedFilename()).toBe('proposal-files.zip');
  expect(requests).toContain('/api/admin/proposal-signatures/501/download-all-files');
});

test('signing detail shows ZIP download errors', async ({ page }) => {
  await setup(page, { zipError: true });
  await page.goto('/admin/proposals/trinh-ky/501');
  await page.getByRole('button', { name: 'Tải toàn bộ file (ZIP)' }).click();
  await expect(page.getByText('Không có quyền tải ZIP')).toBeVisible();
});
