const { test, expect } = require('@playwright/test');
const { PDFDocument } = require('../backend/node_modules/pdf-lib');
const JSZip = require('../backend/node_modules/jszip');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5191' });

async function mount(page, module, props) {
  await page.evaluate(async ({ module, props }) => {
    const main = await (await fetch('/src/main.jsx')).text();
    const reactUrl = main.match(/from "([^"]+\/react\.js\?[^"]+)"/)[1];
    const domUrl = main.match(/from "([^"]+\/react-dom_client\.js\?[^"]+)"/)[1];
    const React = (await import(reactUrl)).default;
    const { createRoot } = (await import(domUrl)).default;
    const { default: AuthContext } = await import('/src/features/identity/AuthContext.jsx');
    const { default: Component } = await import(module);
    const container = document.createElement('div');
    container.style.height = '600px';
    document.body.appendChild(container);
    createRoot(container).render(React.createElement(AuthContext.Provider, { value: { token: 'test-token' } },
      React.createElement(Component, props)));
  }, { module, props });
}

test('finance evidence opens with Bearer authentication', async ({ page }) => {
  const fileRequests = [];
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  const pdfBytes = Buffer.from(await pdf.save());
  await page.addInitScript(() => localStorage.setItem('token', 'finance-test'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/files/11/download') {
      fileRequests.push({ url: request.url(), auth: request.headers().authorization });
      return route.fulfill({ contentType: 'application/pdf', body: pdfBytes });
    }
    let data = [];
    if (pathname === '/api/auth/me') data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    if (pathname === '/api/admin/charging-finance/stations') data = [{ id: 501, ma_tram: 'ON-501', proposal_id: 77, status: 'OPERATING', sub_status: 'ACTIVE', payment_status: 'NOT', permissions: { finance: true } }];
    if (pathname === '/api/admin/charging-finance/invoices') data = [{ id: 1, evidence_file_id: 11, evidence_file_name: 'proof.pdf' }];
    return route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.goto('/admin/tai-chinh?tab=all');
  await page.getByRole('button', { name: 'Thanh toán', exact: true }).click();
  const popupPromise = page.waitForEvent('popup');
  const downloadPromise = popupPromise.then(popup => popup.waitForEvent('download'));
  await page.getByRole('button', { name: 'proof.pdf' }).click();
  const popup = await popupPromise;
  const download = await downloadPromise;
  expect(download.url()).toMatch(/^blob:/);
  expect(await download.failure()).toBeNull();
  expect(fileRequests).toHaveLength(1);
  expect(fileRequests[0].auth).toBe('Bearer finance-test');
  expect(new URL(fileRequests[0].url).searchParams.has('token')).toBe(false);
  await popup.close();
});

test('warehouse supplier logo is loaded with Bearer authentication', async ({ page }) => {
  const fileRequests = [];
  await page.addInitScript(() => localStorage.setItem('token', 'warehouse-test'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/files/12/image') {
      fileRequests.push({ url: request.url(), auth: request.headers().authorization });
      return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
    }
    let data = [];
    if (pathname === '/api/auth/me') data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    if (pathname === '/api/admin/suppliers') data = [{ id: 1, name: 'Supplier', logo: 12 }];
    return route.fulfill({ json: { success: true, data, pagination: { page: 1, total: 1, totalPages: 1 } } });
  });
  await page.goto('/admin/kho?tab=suppliers');
  await expect(page.getByAltText('logo')).toHaveAttribute('src', /^blob:/);
  expect(fileRequests.length).toBeGreaterThan(0);
  for (const request of fileRequests) {
    expect(request.auth).toBe('Bearer warehouse-test');
    expect(new URL(request.url).searchParams.has('token')).toBe(false);
  }
});

test('image removes old query token and sends bearer only to API', async ({ page }) => {
  const requests = [];
  await page.route('**/api/**', async route => {
    const req = route.request();
    if (new URL(req.url()).pathname === '/api/files/8/image') {
      requests.push({ url: req.url(), auth: req.headers().authorization });
      return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  await mount(page, '/src/components/common/AuthenticatedImage.jsx', { src: '/api/files/8/image?token=old-secret', alt: 'Ảnh thử' });
  await expect(page.getByAltText('Ảnh thử')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].auth).toBe('Bearer test-token');
  expect(new URL(requests[0].url).searchParams.has('token')).toBe(false);
  expect(await page.getByAltText('Ảnh thử').getAttribute('src')).toMatch(/^blob:/);
});

test('PDF viewer opens a Bearer-loaded blob in the native viewer', async ({ page }) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([300, 400]);
  const bytes = Buffer.from(await pdf.save());
  const requests = [];
  await page.route('**/api/**', async route => {
    const req = route.request();
    if (new URL(req.url()).pathname === '/api/files/9/preview') {
      requests.push({ url: req.url(), auth: req.headers().authorization });
      return route.fulfill({ contentType: 'application/pdf', body: bytes });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  await mount(page, '/src/components/dynamic/FileViewer.jsx', {
    file: { id: 9, original_name: 'test.pdf', mime_type: 'application/pdf' }, inline: true, inlineHeight: '500px',
  });
  await expect(page.locator('iframe[title="test.pdf"]')).toHaveAttribute('src', /^blob:/);
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    expect(request.auth).toBe('Bearer test-token');
    expect(new URL(request.url).searchParams.has('token')).toBe(false);
  }
});

test('Excel file link asks for login and opens only with current account authorization', async ({ page }) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 400]);
    const bytes = Buffer.from(await pdf.save());
    const fileRequests = [];
    await page.route('**/api/**', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/auth/login') {
        return route.fulfill({ json: { success: true, data: { token: 'test-token', user: { id: 1, role: 'SUPER_ADMIN' } } } });
      }
      if (url.pathname === '/api/auth/me') {
        return route.fulfill({ json: { success: true, data: { user: { id: 1, role: 'SUPER_ADMIN' } } } });
      }
      if (url.pathname === '/api/files/9') {
        fileRequests.push({ url: req.url(), auth: req.headers().authorization });
        return route.fulfill({ json: { success: true, data: { id: 9, original_name: 'test.pdf', mime_type: 'application/pdf' } } });
      }
      if (url.pathname === '/api/files/9/preview') {
        fileRequests.push({ url: req.url(), auth: req.headers().authorization });
        return route.fulfill({ contentType: 'application/pdf', body: bytes });
      }
      return route.fulfill({ json: { success: true, data: [] } });
    });

    await page.goto('/xem-tep/9');
    await page.getByRole('link', { name: 'Đăng nhập' }).click();
    await page.getByPlaceholder('email@example.com hoặc 0912345678').fill('tester@example.com');
    await page.getByPlaceholder('••••••••').fill('password');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();
    await expect(page).toHaveURL(/\/xem-tep\/9$/);
    await expect(page.locator('iframe[title="test.pdf"]')).toHaveAttribute('src', /^blob:/);
    expect(fileRequests.length).toBeGreaterThan(0);
    for (const request of fileRequests) {
      expect(request.auth).toBe('Bearer test-token');
      expect(new URL(request.url).searchParams.has('token')).toBe(false);
    }
});

test('Excel file link shows access denied without loading file contents', async ({ page }) => {
  const contentRequests = [];
  await page.addInitScript(() => localStorage.setItem('token', 'test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 2, role: 'CTV' } } } });
    }
    if (url.pathname === '/api/files/9') {
      return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền xem file' } });
    }
    if (url.pathname.startsWith('/api/files/9/')) contentRequests.push(url.pathname);
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/xem-tep/9');
  await expect(page.getByRole('alert')).toContainText('Không có quyền xem file');
  expect(contentRequests).toEqual([]);
});

test('old unknown API origins are blocked and external URLs never receive the Bearer token', async ({ page }) => {
  const externalRequests = [];
  await page.route('https://outside.example/**', async route => {
    externalRequests.push({ url: route.request().url(), auth: route.request().headers().authorization });
    await route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
  });
  await page.goto('/login');
  await mount(page, '/src/components/common/AuthenticatedImage.jsx', {
    src: 'https://outside.example/api/files/8/image?token=old-secret', alt: 'Ảnh cũ'
  });
  await expect(page.getByRole('alert')).toContainText('Không thể xác minh nguồn');
  expect(externalRequests).toEqual([]);

  await mount(page, '/src/components/common/AuthenticatedImage.jsx', {
    src: 'https://outside.example/public/photo.png', alt: 'Ảnh ngoài'
  });
  await expect(page.getByAltText('Ảnh ngoài')).toBeVisible();
  await expect.poll(() => externalRequests.length).toBe(1);
  expect(externalRequests[0].auth).toBeUndefined();
});

test('ZIP contains all selected files even when their names collide', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const id = new URL(route.request().url()).pathname.match(/\/api\/files\/(\d+)\/download$/)?.[1];
    if (id) return route.fulfill({ contentType: 'text/plain', body: `file-${id}` });
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  await mount(page, '/src/components/dynamic/FileListPopup.jsx', { files: [
    { id: 1, original_name: 'same.txt' },
    { id: 2, original_name: 'same.txt' },
    { id: 3, original_name: 'same_2.txt' },
  ] });
  await page.getByLabel('Chọn tất cả (3 file)').check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Tải xuống 3 file' }).click()
  ]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const zip = await JSZip.loadAsync(Buffer.concat(chunks));
  const files = Object.values(zip.files).filter(file => !file.dir);
  expect(files).toHaveLength(3);
  expect((await Promise.all(files.map(file => file.async('string')))).sort()).toEqual(['file-1', 'file-2', 'file-3']);
  expect(new Set(files.map(file => file.name.toLowerCase())).size).toBe(3);
});

test('ZIP fails visibly instead of downloading a partial archive', async ({ page }) => {
  let downloads = 0;
  page.on('download', () => downloads++);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/files/1/download') return route.fulfill({ body: 'ok' });
    if (path === '/api/files/2/download') return route.fulfill({ status: 403, body: 'denied' });
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  await mount(page, '/src/components/dynamic/FileListPopup.jsx', { files: [
    { id: 1, original_name: 'one.txt' }, { id: 2, original_name: 'two.txt' }
  ] });
  await page.getByLabel('Chọn tất cả (2 file)').check();
  await page.getByRole('button', { name: 'Tải xuống 2 file' }).click();
  await expect(page.getByRole('alert')).toContainText('Không thể tải tệp 2');
  expect(downloads).toBe(0);
});

test('file list opens a tab before fetching and reports popup blocking', async ({ page }) => {
  await page.route('**/api/**', async route => {
    if (new URL(route.request().url()).pathname === '/api/files/1/download') {
      await new Promise(resolve => setTimeout(resolve, 300));
      return route.fulfill({ contentType: 'text/plain', body: 'example' });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  await mount(page, '/src/components/dynamic/FileListPopup.jsx', {
    files: [{ id: 1, original_name: 'one.txt', mime_type: 'text/plain' }]
  });
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Tab mới' }).click()
  ]);
  await expect.poll(() => popup.url()).toMatch(/^blob:/);
  await popup.close();
  await page.evaluate(() => { window.open = () => null; });
  await page.getByRole('button', { name: 'Tab mới' }).click();
  await expect(page.getByRole('alert')).toContainText('đã chặn tab mới');
});

test('switching files cancels the previous request without showing its error', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/files/1/download') {
      await new Promise(resolve => setTimeout(resolve, 600));
      try { await route.fulfill({ contentType: 'text/plain', body: 'old content' }); } catch { /* request aborted */ }
      return;
    }
    if (path === '/api/files/2/download') return route.fulfill({ contentType: 'text/plain', body: 'new content' });
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  const firstRequest = page.waitForRequest('**/api/files/1/download');
  await page.evaluate(async () => {
    const main = await (await fetch('/src/main.jsx')).text();
    const React = (await import(main.match(/from "([^"]+\/react\.js\?[^"]+)"/)[1])).default;
    const { createRoot } = (await import(main.match(/from "([^"]+\/react-dom_client\.js\?[^"]+)"/)[1])).default;
    const { default: AuthContext } = await import('/src/features/identity/AuthContext.jsx');
    const { default: FileViewer } = await import('/src/components/dynamic/FileViewer.jsx');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    window.showTestFile = id => root.render(React.createElement(AuthContext.Provider, { value: { token: 'test-token' } },
      React.createElement(FileViewer, { inline: true, file: { id, original_name: `${id}.txt`, mime_type: 'text/plain' } })));
    window.showTestFile(1);
  });
  await firstRequest;
  await page.evaluate(() => window.showTestFile(2));
  await expect(page.getByText('new content')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByText('new content')).toBeVisible();
  await expect(page.getByText('Không thể đọc nội dung file')).toHaveCount(0);
});

test('malformed file URL is reported without a request', async ({ page }) => {
  await page.goto('/login');
  await mount(page, '/src/components/dynamic/FileViewer.jsx', {
    file: { url: 'http://[invalid', original_name: 'invalid.pdf', mime_type: 'application/pdf' }, inline: true
  });
  await expect(page.getByRole('alert')).toContainText('Đường dẫn tệp không hợp lệ');
});

test('invalid file ID is rejected without contacting the file API', async ({ page }) => {
  const fileRequests = [];
  await page.addInitScript(() => localStorage.setItem('token', 'test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 2, role: 'CTV' } } } });
    }
    if (url.pathname.startsWith('/api/files/')) fileRequests.push(url.pathname);
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/xem-tep/not-an-id');
  await expect(page.getByRole('alert')).toContainText('Mã file không hợp lệ');
  expect(fileRequests).toEqual([]);
});

test('lead portal shows the backend denial rather than redirecting the file link', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('token', 'test-token'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 2, role: 'MKT', lead_portal: true } } } });
    }
    if (url.pathname === '/api/files/9') {
      return route.fulfill({ status: 403, json: { success: false, message: 'Tài khoản này chỉ có quyền sử dụng Khách hàng và Bản đồ' } });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/xem-tep/9');
  await expect(page).toHaveURL(/\/xem-tep\/9$/);
  await expect(page.getByRole('alert')).toContainText('chỉ có quyền sử dụng Khách hàng và Bản đồ');
});
