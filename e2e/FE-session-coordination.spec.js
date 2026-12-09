const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

test('real tabs serialize cookie rotation and observe logout', async ({ context }) => {
  const sessionId = 'a'.repeat(32);
  let version = 0;
  const rotations = [];
  await context.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/session/login') {
      version = 1;
      return route.fulfill({
        headers: { 'Set-Cookie': 'tmt_refresh=1; Path=/api/auth/session; HttpOnly; SameSite=Strict' },
        json: { success: true, data: { sessionId, accessToken: 'access-1', expiresIn: 900 } },
      });
    }
    if (path === '/api/auth/session/refresh') {
      const current = request.headers().cookie || '';
      rotations.push(current);
      if (!current.includes(`tmt_refresh=${version}`) || request.postDataJSON().sessionId !== sessionId) {
        return route.fulfill({ status: 401, json: { success: false, code: 'SESSION_INVALID' } });
      }
      version += 1;
      return route.fulfill({
        headers: { 'Set-Cookie': `tmt_refresh=${version}; Path=/api/auth/session; HttpOnly; SameSite=Strict` },
        json: { success: true, data: { sessionId, accessToken: `access-${version}`, expiresIn: 900 } },
      });
    }
    if (path === '/api/auth/session/logout') {
      expect(request.postDataJSON().sessionId).toBe(sessionId);
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto('/login'), second.goto('/login')]);
  const init = async page => page.evaluate(async () => {
    const { createSessionCoordinator, STORAGE_KEY } = await import('/src/features/identity/sessionCoordinator.js');
    window.testClock = Date.now();
    window.testCoordinator = createSessionCoordinator({
      storage: localStorage, locks: navigator.locks, fetch,
      now: () => window.testClock, newGeneration: () => crypto.randomUUID(),
    });
    window.addEventListener('storage', event => {
      if (event.key === STORAGE_KEY) window.testCoordinator.storageChanged();
    });
  });
  await Promise.all([init(first), init(second)]);
  await first.evaluate(() => window.testCoordinator.login('user@example.test', 'password', false));
  await first.evaluate(() => { window.testClock += 901000; });
  const tokens = await Promise.all([
    first.evaluate(() => window.testCoordinator.refresh()),
    second.evaluate(() => window.testCoordinator.refresh()),
  ]);
  expect(new Set(tokens).size).toBe(2);
  expect(rotations).toEqual(['tmt_refresh=1', 'tmt_refresh=2']);
  await first.evaluate(() => window.testCoordinator.logout(window.testCoordinator.getState()));
  await expect.poll(() => second.evaluate(() => window.testCoordinator.getToken())).toBeNull();
  expect(await first.evaluate(() => localStorage.getItem('tmt.local-session.state'))).not.toContain('access-');
});

test('authenticated cache and in-flight requests do not cross accounts', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const request = route.request();
    const auth = request.headers().authorization || '';
    if (auth === 'Bearer account-a') await new Promise(resolve => setTimeout(resolve, 250));
    return route.fulfill({ json: { success: true, data: { account: auth } } });
  });
  await page.goto('/login');
  const results = await page.evaluate(async () => {
    const { helpApi } = await import('/src/services/helpApi.js');
    const { fieldDefinitionService } = await import('/src/services/api.js');
    const oldHelp = helpApi.getCategories('account-a').then(
      data => ({ data }),
      error => ({ error: error.message }),
    );
    await new Promise(resolve => setTimeout(resolve, 25));
    const newHelp = helpApi.getCategories('account-b');
    const [old, current] = await Promise.all([oldHelp, newHelp]);
    const [fieldsA, fieldsB] = await Promise.all([
      fieldDefinitionService.getAll('entity=users', 'account-a'),
      fieldDefinitionService.getAll('entity=users', 'account-b'),
    ]);
    return { old, current, fieldsA, fieldsB };
  });
  expect(results.old.error).toContain('đã thay đổi');
  expect(results.current.account).toBe('Bearer account-b');
  expect(results.fieldsA.data.account).toBe('Bearer account-a');
  expect(results.fieldsB.data.account).toBe('Bearer account-b');
});

test('template bytes are requested with a bearer header, not a URL token', async ({ page }) => {
  let observed;
  await page.route('**/api/**', async route => {
    const request = route.request();
    if (new URL(request.url()).pathname === '/api/files/42/download') {
      observed = { url: request.url(), authorization: request.headers().authorization };
      return route.fulfill({ contentType: 'application/octet-stream', body: 'docx-data' });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/login');
  const size = await page.evaluate(async () => {
    const { documentService } = await import('/src/services/api.js');
    return (await documentService.fetchTemplateBytes(42, 'test-access-token')).byteLength;
  });
  expect(size).toBe(9);
  expect(observed.authorization).toBe('Bearer test-access-token');
  expect(new URL(observed.url).search).toBe('');
});
