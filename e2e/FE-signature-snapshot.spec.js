const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { PDFDocument } = require(path.resolve(__dirname, '..', 'backend', 'node_modules', 'pdf-lib'));

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

for (const missing of [false, true]) {
  test(`signed overlay ${missing ? 'explicitly reports missing historical image' : 'renders preserved historical image without offering to sign again'}`, async ({ page }) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]);
    const pdfBytes = Buffer.from(await pdf.save());
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const signer = {
      id: 21, user_id: 1, document_id: 11, status: 'SIGNED', signature_id: 99,
      full_name: 'Historical Signer', signed_at: '2026-11-11T00:00:00Z',
      page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.5, box_height: 0.25
    };
    const file = { id: 101, original_name: 'historical.pdf', mime_type: 'application/pdf' };
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      const apiPath = url.pathname;
      if (apiPath.includes('/signature-image/')) {
        return route.fulfill(missing
          ? { status: 404, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'Missing image' }) }
          : { contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
      }

      if (apiPath.endsWith('/files/101/preview')) {
        return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
      }
      let data = [];
      if (apiPath.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
      else if (apiPath.endsWith('/admin/proposal-signatures/501')) data = {
        id: 501, ma_de_xuat: 'TEST-SNAPSHOT', status: 'SIGNATURE_PENDING', owner_name: 'Test',
        signer_total: 1, signer_signed: 1, has_signature: false, can_sign: false, signers: [signer],
        report_files: [file], documents: [{ id: 11, conversion_status: 'READY', signing_file: file,
          source_file: file, signers: [signer], can_sign: false }]
      };
      else if (apiPath.endsWith('/assistant/status')) data = {};
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    });
    await page.addInitScript(() => localStorage.setItem('token', 'snapshot-ui-test'));
    await page.goto('/admin/proposals/ky-bcdx/501');
    const overlay = page.locator('[data-signer-overlay-id="21"]');
    await expect(overlay).toBeVisible({ timeout: 20000 });
    if (missing) {
      await expect(overlay.getByRole('alert')).toHaveText('Không tải được ảnh chữ ký đã ký');
    } else {
      const image = overlay.getByRole('img', { name: 'Chữ ký Historical Signer' });
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
    }
    await expect(overlay.getByText('Chờ ký', { exact: true })).toHaveCount(0);
    await expect(overlay.getByRole('button', { name: 'Ký ngay' })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

for (const scenario of ['primary', 'initial', 'failure']) {
  test(`signature detail signs and refreshes or reports failure: ${scenario}`, async ({ page }) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 800]);
    const pdfBytes = Buffer.from(await pdf.save());
    const errors = [];
    let signed = false, posts = 0, detailCalls = 0;
    page.on('pageerror', error => errors.push(error.message));
    const file = { id: 101, original_name: 'fixture.pdf', mime_type: 'application/pdf' };
    await page.route('**/api/**', async route => {
      const request = route.request();
      const apiPath = new URL(request.url()).pathname;
      if (apiPath.endsWith('/files/101/preview')) return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
      if (apiPath.includes('/signature-image/') || apiPath.includes('/initial-signature-image/')) {
        return route.fulfill({ contentType: 'image/png',
          body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
      }
      if (apiPath.endsWith('/501/sign') || apiPath.endsWith('/501/sign-initials')) {
        posts++;
        expect(request.postDataJSON()).toEqual({ document_id: 11 });
        if (scenario === 'failure') return route.fulfill({ status: 500, json: { success: false, message: 'Không thể lưu chữ ký' } });
        signed = true;
        return route.fulfill({ json: { success: true, data: {} } });
      }
      let data = [];
      if (apiPath.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'UI Test' } };
      else if (apiPath.endsWith('/admin/proposal-signatures/501')) {
        detailCalls++;
        const status = signed ? 'SIGNED' : 'PENDING';
        const signer = { id: 21, user_id: 1, document_id: 11, status, signature_id: signed ? 99 : null,
          full_name: 'UI Test', signed_at: signed ? '2026-11-11T00:00:00Z' : null,
          page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.5, box_height: 0.25 };
        const initial = { ...signer, id: 22, positions: [{ id: 1, page: 1, pos_x: 0.1, pos_y: 0.6, box_width: 0.2, box_height: 0.1 }] };
        const isInitial = scenario === 'initial';
        const document = { id: 11, conversion_status: 'READY', signing_file: file, source_file: file,
          signers: isInitial ? [] : [signer], initial_signatures: isInitial ? [initial] : [],
          my_config: isInitial ? null : signer, my_initial_config: isInitial ? initial : null,
          can_sign: !isInitial && !signed, can_sign_initial: isInitial && !signed };
        data = { id: 501, ma_de_xuat: 'TEST', status: 'SIGNATURE_PENDING', custom_data: {},
          has_signature: true, signers: document.signers, initial_signatures: document.initial_signatures,
          signer_total: 1, signer_signed: signed ? 1 : 0, initial_signature_total: isInitial ? 1 : 0,
          initial_signature_signed: isInitial && signed ? 1 : 0, documents: [document], report_files: [file] };
      }
      return route.fulfill({ json: { success: true, data } });
    });
    await page.addInitScript(() => localStorage.setItem('token', 'signature-ui-test'));
    await page.goto('/admin/proposals/trinh-ky/501');
    const button = scenario === 'initial'
      ? page.getByRole('button', { name: /Ký nháy \(/ })
      : page.getByRole('button', { name: 'Ký ngay' });
    await button.click({ timeout: 20000 });
    if (scenario === 'failure') {
      await expect(page.getByText('Không thể lưu chữ ký')).toBeVisible();
      expect(signed).toBe(false);
    } else {
      await expect.poll(() => detailCalls).toBeGreaterThan(1);
      await expect(page.getByText(scenario === 'initial' ? /Đã ký nháy/ : /Đã ký /).first()).toBeVisible();
    }
    expect(posts).toBe(1);
    expect(errors).toEqual([]);
  });
}
