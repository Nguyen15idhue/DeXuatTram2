const { test, expect } = require('@playwright/test');

const baseURL = process.env.E2E_PREVIEW_URL || 'http://127.0.0.1:5198';
test.use({ baseURL });

async function openLogin(page) {
  await page.route('**/api/**', route => route.fulfill({ json: { success: true, data: [] } }));
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Đăng nhập' })).toBeVisible();
}

async function navigateToGuest(page) {
  await page.evaluate(() => {
    window.history.pushState({}, '', '/de-xuat');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

test('reloads once after an old lazy chunk becomes unavailable', async ({ page }) => {
  let documentRequests = 0;
  let chunkRequests = 0;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests += 1;
  });
  await page.route('**/assets/GuestProposalPage-*.js', route => {
    chunkRequests += 1;
    return chunkRequests === 1
      ? route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' })
      : route.continue();
  });
  await openLogin(page);
  await navigateToGuest(page);
  await expect(page.getByRole('heading', { name: 'Đề xuất vị trí trạm sạc' })).toBeVisible();
  expect(documentRequests).toBe(2);
  expect(chunkRequests).toBe(2);
  await expect(page.locator('#preload-recovery-error')).toHaveCount(0);
});

test('persistent chunk failures stop reloading and show an explicit error', async ({ page }) => {
  let documentRequests = 0;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests += 1;
  });
  await page.route('**/assets/GuestProposalPage-*.js', route => route.abort('failed'));
  await openLogin(page);
  await navigateToGuest(page);
  await expect(page.getByRole('alert')).toContainText('Không thể tải trang sau khi cập nhật');
  await expect(page.getByRole('button', { name: 'Tải lại trang' })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(documentRequests).toBe(2);
});

test('reports storage failure instead of risking a reload loop', async ({ page }) => {
  let documentRequests = 0;
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests += 1;
  });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('Storage denied', 'SecurityError'); }
    });
  });
  await page.route('**/assets/GuestProposalPage-*.js', route => route.abort('failed'));
  await openLogin(page);
  await navigateToGuest(page);
  await expect(page.getByRole('alert')).toContainText('Không thể tải trang sau khi cập nhật');
  expect(documentRequests).toBe(1);
});
