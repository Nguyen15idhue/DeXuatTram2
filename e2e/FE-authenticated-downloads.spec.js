const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('Excel download uses a single bearer request and preserves the server filename', async ({ page }) => {
  const requests = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/admin/excel/export/leads') {
      requests.push({ url: request.url(), authorization: request.headers().authorization });
      return route.fulfill({
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers: { 'Content-Disposition': "attachment; filename*=UTF-8''Bao%20cao%20test.xlsx" },
        body: 'excel-content',
      });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(async () => {
      const { excelService } = await import('/src/services/api.js');
      return excelService.downloadBlob('/admin/excel/export/leads?status=ACTIVE', 'example-token', 'fallback.xlsx');
    }),
  ]);
  expect(download.suggestedFilename()).toBe('Bao cao test.xlsx');
  expect(await download.failure()).toBeNull();
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe('excel-content');
  expect(requests).toHaveLength(1);
  expect(requests[0].authorization).toBe('Bearer example-token');
  const url = new URL(requests[0].url);
  expect(url.searchParams.get('status')).toBe('ACTIVE');
  expect(url.searchParams.has('token')).toBe(false);
});

for (const scenario of [
  {
    name: 'CRM Excel',
    module: '/src/components/admin/CrmFullSyncPanel.jsx',
    endpoint: '/api/admin/crm/full-sync/7/export',
    button: 'Xuất Excel tổng kết và danh sách bỏ qua/lỗi',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: 'crm.xlsx',
  },
  {
    name: 'Lead CSV',
    module: '/src/components/admin/LeadReportTab.jsx',
    endpoint: '/api/admin/reports/export/lead/7',
    button: 'Xuất CSV báo cáo 360',
    contentType: 'text/csv; charset=utf-8',
    filename: 'lead.csv',
    props: { leadId: 7 },
  },
]) {
  test(`${scenario.name} button downloads with bearer and reports errors`, async ({ page }) => {
    let downloadRequest;
    let denied = false;
    await page.route('**/api/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === scenario.endpoint) {
        downloadRequest = { url: request.url(), authorization: request.headers().authorization };
        if (denied) return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền tải' } });
        return route.fulfill({
          contentType: scenario.contentType,
          headers: { 'Content-Disposition': `attachment; filename="${scenario.filename}"` },
          body: 'download-content',
        });
      }
      if (url.pathname === '/api/admin/crm/full-sync/status') {
        return route.fulfill({ json: { success: true, data: { configured: true, runs: [{ id: 7, status: 'SUCCESS' }] } } });
      }
      if (url.pathname === '/api/admin/reports/lead/7') {
        return route.fulfill({ json: { success: true, data: {
          cskh: { count: 0, history: [] }, tvbh: { count: 0, history: [] },
          counts: { proposals: 0, stations: 0 }, proposals: [], stations: [], timeline: [],
        } } });
      }
      return route.fulfill({ json: { success: true, data: {} } });
    });
    await page.goto('/login');
    await page.evaluate(async ({ module, props }) => {
      const main = await (await fetch('/src/main.jsx')).text();
      const reactUrl = main.match(/from "([^"]+\/react\.js\?[^"]+)"/)[1];
      const domUrl = main.match(/from "([^"]+\/react-dom_client\.js\?[^"]+)"/)[1];
      const React = (await import(reactUrl)).default;
      const { createRoot } = (await import(domUrl)).default;
      const { default: AuthContext } = await import('/src/features/identity/AuthContext.jsx');
      const { default: Component } = await import(module);
      const mount = document.createElement('div');
      document.body.appendChild(mount);
      createRoot(mount).render(React.createElement(AuthContext.Provider, { value: { token: 'example-token' } },
        React.createElement(Component, props)));
    }, scenario);
    const button = page.getByTitle(scenario.button);
    await expect(button).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    expect(download.suggestedFilename()).toBe(scenario.filename);
    expect(downloadRequest.authorization).toBe('Bearer example-token');
    expect(new URL(downloadRequest.url).searchParams.has('token')).toBe(false);
    denied = true;
    await button.click();
    await expect(page.getByText('Không có quyền tải')).toBeVisible();
  });
}

test('download helper rejects HTML and exposes API errors', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/html')) return route.fulfill({ contentType: 'text/html', body: '<html></html>' });
    if (url.pathname.endsWith('/denied')) return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền' } });
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  const messages = await page.evaluate(async () => {
    const { downloadAuthenticatedFile } = await import('/src/services/api.js');
    const readError = async endpoint => {
      try {
        await downloadAuthenticatedFile(endpoint, 'example-token', 'file.zip', ['application/zip']);
        return null;
      } catch (error) {
        return error.message;
      }
    };
    return [await readError('/html'), await readError('/denied')];
  });
  expect(messages[0]).toContain('định dạng file không hợp lệ');
  expect(messages[1]).toBe('Không có quyền');
});

test('layout ZIP button sends bearer and retains the current tab filter', async ({ page }) => {
  let requestData;
  await page.addInitScript(() => localStorage.setItem('token', 'example-token'));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, role: 'SUPER_ADMIN', full_name: 'Tester' } } } });
    }
    if (url.pathname === '/api/admin/proposal-layouts/download-layout-files') {
      requestData = { url: request.url(), authorization: request.headers().authorization };
      return route.fulfill({
        contentType: 'application/zip',
        headers: { 'Content-Disposition': 'attachment; filename="ban-ve.zip"' },
        body: 'zip-content',
      });
    }
    if (url.pathname === '/api/admin/proposal-layouts/filter-options') {
      return route.fulfill({ json: { success: true, data: {} } });
    }
    return route.fulfill({ json: { success: true, data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } } });
  });
  await page.goto('/admin/proposals/danh-gia-layout?tab=all');
  const button = page.getByRole('button', { name: /Tải bản vẽ layout/ });
  await expect(button).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe('ban-ve.zip');
  expect(requestData.authorization).toBe('Bearer example-token');
  const url = new URL(requestData.url);
  expect(url.searchParams.get('tab')).toBe('all');
  expect(url.searchParams.has('token')).toBe(false);
});
