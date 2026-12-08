const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('legacy guide video and image insertion remain available', async ({ page }) => {
  const imageRequests = [];
  await page.route('**/api/files/8/image**', route => {
    imageRequests.push(route.request().headers().authorization);
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
    });
  });
  await page.route('**/api/files/upload', route => {
    expect(route.request().headers().authorization).toBe('Bearer test-access-token');
    return route.fulfill({ json: { success: true, data: { id: 20 } } });
  });
  await page.route('**/api/files/20/image**', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
  }));
  await page.goto('/login');
  await page.evaluate(async () => (await import('/test/helpSessionHarness.jsx')).mountHelpSessionHarness());
  const app = page.locator('#help-session-test');
  await expect(app.locator('video')).toHaveAttribute('src', /\/files\/17\/download\?token=test-access-token$/);
  await expect(app.getByTitle('Chèn ảnh')).toBeEnabled();
  await expect(app.getByAltText('Ảnh API mới')).toHaveAttribute('src', /^blob:/);
  expect(imageRequests).toContain('Bearer test-access-token');
  await app.locator('input[accept="image/*"]').setInputFiles({
    name: 'image.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
  });
  await expect(app.locator('.ProseMirror img')).toHaveAttribute('src', /\/api\/files\/20\/image\?token=test-access-token$/);
});
