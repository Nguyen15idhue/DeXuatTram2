const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('guide HTML preserves formatting while removing unsafe markup', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 404, json: { success: false } }));
  await page.route('https://www.youtube-nocookie.com/**', route => route.fulfill({ status: 200, body: '' }));
  await page.goto('/login');
  await page.evaluate(async () => {
    const { mountHelpSessionHarness } = await import('/test/helpSessionHarness.jsx');
    mountHelpSessionHarness(null, '<h2>Hướng dẫn</h2><table><tbody><tr><td colspan="2">Nội dung</td></tr></tbody></table><a href="&#x6a;avascript:window.__unsafe=1">Liên kết</a><p onclick="window.__unsafe=1">Bài cũ</p><img src="javascript:window.__unsafe=1" onerror="window.__unsafe=1"><iframe src="https://example.invalid/embed/test"></iframe><iframe src="https://www.youtube-nocookie.com/embed/abc_123"></iframe><svg><script>window.__unsafe=1</script></svg>');
  });
  const app = page.locator('#help-session-test');
  await expect(app.getByRole('heading', { name: 'Hướng dẫn', exact: true })).toBeVisible();
  await expect(app.locator('td[colspan="2"]')).toHaveText('Nội dung');
  await expect(app.getByText('Liên kết', { exact: true })).not.toHaveAttribute('href');
  await expect(app.getByText('Bài cũ', { exact: true })).not.toHaveAttribute('onclick');
  await expect(app.locator('iframe[src="https://www.youtube-nocookie.com/embed/abc_123"]')).toHaveCount(1);
  await expect(app.locator('iframe[src*="example.invalid"], svg script')).toHaveCount(0);
  expect(await page.evaluate(() => window.__unsafe)).toBeUndefined();
});
