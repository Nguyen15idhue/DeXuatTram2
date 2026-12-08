const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('local session loads guide images without exposing tokens and defers internal video', async ({ page }) => {
  const requests = [];
  const apiRequests = [];
  let imageAuthorization;
  await page.route('**/help/session-test.png', route => {
    imageAuthorization = route.request().headers().authorization;
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    });

  });
  await page.route('**/api/files/8/image**', route => {
    apiRequests.push({ url: route.request().url(), authorization: route.request().headers().authorization });
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    });
  });
  page.on('request', request => requests.push(request.url()));
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/helpSessionHarness.jsx')).mountHelpSessionHarness());
  const app = page.locator('#help-session-test');
  await expect(app.getByText('Video nội bộ chưa hỗ trợ trong chế độ phiên thử nghiệm.')).toBeVisible();
  await expect(app.getByAltText('Ảnh hướng dẫn')).toBeVisible();
  await expect.poll(() => app.getByAltText('Ảnh hướng dẫn').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  expect(imageAuthorization).toBeUndefined();
  await expect(app.getByAltText('Ảnh API', { exact: true })).toHaveAttribute('src', /^blob:/);
  await expect(app.getByAltText('Ảnh nội dung')).toHaveAttribute('src', /^blob:/);
  await expect(app.getByAltText('Ảnh API mới')).toHaveAttribute('src', /^blob:/);
  expect(apiRequests).toHaveLength(3);
  for (const request of apiRequests) {
    expect(request.authorization).toBe('Bearer test-access-token');
    expect(new URL(request.url).searchParams.has('token')).toBe(false);
  }
  await expect(app.getByText('Không thể xác minh nguồn của đường dẫn tệp cũ')).toBeVisible();
  await expect(app.getByText('Đường dẫn ảnh không an toàn')).toBeVisible();
  expect(requests.some(url => url.includes('unverified.invalid'))).toBe(false);
  expect(requests.some(url => url.includes('old-secret'))).toBe(false);
  await expect(app.locator('video')).toHaveCount(0);
  await expect(app.getByTitle('Chèn ảnh')).toBeEnabled();
  expect(requests.some(url => url.includes('test-access-token'))).toBe(false);
  const refused = await page.evaluate(async () => {
    try {
      (await import('/src/services/helpApi.js')).helpFileUrl(17, 'test-access-token');
      return false;
    } catch (error) {
      return error.message.includes('chưa hỗ trợ');
    }
  });
  expect(refused).toBe(true);
});

test('editor uploads and saves a token-free guide image in local session mode', async ({ page }) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const urls = [];
  let saved;
  await page.route('**/api/**', route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    urls.push(request.url());
    if (pathname === '/api/admin/help/images') {
      expect(request.headers().authorization).toBe('Bearer test-access-token');
      return route.fulfill({ json: { success: true, data: { id: 10 } } });
    }
    if (pathname === '/api/files/10/image' || pathname === '/api/files/8/image') {
      return route.fulfill({ contentType: 'image/png', body: png });
    }
    if (pathname === '/api/admin/help/articles' && request.method() === 'POST') {
      saved = request.postDataJSON();
      return route.fulfill({ json: { success: true, data: { id: 1 } } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/helpSessionHarness.jsx')).mountHelpSessionHarness());
  const app = page.locator('#help-session-test');
  await app.getByPlaceholder('Tiêu đề bài viết').fill('Bài hướng dẫn thử');
  await app.locator('input[accept="image/*"]').setInputFiles({ name: 'image.png', mimeType: 'image/png', buffer: png });
  await expect(app.locator('.ProseMirror img')).toHaveAttribute('src', /^blob:/);
  await app.getByTitle('Xem trước', { exact: true }).click();
  await expect(app.locator('.prose img[src^="blob:"]').last()).toBeVisible();
  await app.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect.poll(() => saved?.content_json?.content?.some(node => node.type === 'image')).toBe(true);
  expect(saved.content_json.content.find(node => node.type === 'image').attrs.src).toBe('/api/files/10/image');
  expect(JSON.stringify(saved)).not.toContain('test-access-token');
  expect(urls.every(url => !url.includes('token='))).toBe(true);
});

test('editing old guide images removes token from saved trusted references', async ({ page }) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  let saved;
  await page.route('**/api/**', route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/files/8/image') return route.fulfill({ contentType: 'image/png', body: png });
    if (pathname === '/api/admin/help/articles/3' && request.method() === 'PUT') {
      saved = request.postDataJSON();
      return route.fulfill({ json: { success: true, data: { id: 3 } } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/helpSessionHarness.jsx')).mountHelpSessionHarness({
    id: 3,
    title: 'Bài cũ',
    content_json: { type: 'doc', content: [{ type: 'image', attrs: { src: '/api/files/8/image?token=old-secret' } }] },
    images: ['/api/files/8/image?token=old-secret'],
  }));
  const app = page.locator('#help-session-test');
  await expect(app.locator('.ProseMirror img')).toHaveAttribute('src', /^blob:/);
  await app.getByRole('button', { name: 'Lưu nháp' }).click();
  await expect.poll(() => saved?.content_json?.content?.[0]?.attrs?.src).toBe('/api/files/8/image');
  expect(saved.images).toEqual(['/api/files/8/image']);
  expect(JSON.stringify(saved)).not.toContain('old-secret');
});
