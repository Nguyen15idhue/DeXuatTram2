const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5187' });

async function mount(page) {
  await page.goto('/login');
  await expect(page.getByRole('alert')).toContainText('chưa hoàn tất kết nối frontend');
  await page.evaluate(async () => {
    const harness = await import('/test/sessionAuthHarness.jsx');
    harness.mountSessionAuthHarness();
  });
  await expect(page.getByTestId('session-user')).toHaveText('signed out');
}

async function mountWithState(page) {
  await page.goto('/login');
  await expect(page.getByRole('alert')).toContainText('chưa hoàn tất kết nối frontend');
  await page.evaluate(async () => {
    const harness = await import('/test/sessionAuthHarness.jsx');
    harness.mountSessionAuthHarness();
  });
}

test('stale logout state is finalized automatically and does not block login', async ({ page }) => {
  let logouts = 0;
  let logins = 0;
  await page.addInitScript(() => {
    if (!localStorage.getItem('logout-fixture')) {
      localStorage.setItem('logout-fixture', '1');
      localStorage.setItem('unrelated-fixture', 'preserve');
      localStorage.setItem('tmt.local-session.state', JSON.stringify({
        status: 'signed_out', generation: 'pending-fixture', pendingLogout: 'a'.repeat(32)
      }));
    }
  });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/logout') {
      logouts++;
      return route.fulfill({ status: 401, json: {
        success: false, code: 'SESSION_INVALID', message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn'
      } });
    }
    if (path === '/api/auth/session/login') {
      logins++;
      return route.fulfill({ status: 400, json: {
        success: false, code: 'INVALID_CREDENTIALS', message: 'Thông tin đăng nhập không đúng'
      } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await expect.poll(() => logouts).toBe(1);
  await expect(app.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
  await expect(app.getByRole('button', { name: 'Thử xác nhận đăng xuất' })).toHaveCount(0);
  await expect(app.getByLabel('Tôi hiểu phiên cũ có thể chưa được thu hồi.')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('signed_out');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(app.getByText('Thông tin đăng nhập không đúng')).toBeVisible();
  expect(logins).toBe(1);
  expect(logouts).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('unrelated-fixture'))).toBe('preserve');
});

test('waiting for login does not show an uncertainty warning in either tab', async ({ context }) => {
  let release;
  let requested;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { requested = resolve; });
  let loginCalls = 0;
  await context.route('**/api/**', async route => {
    if (new URL(route.request().url()).pathname === '/api/auth/session/login') {
      loginCalls++;
      requested();
      await gate;
      return route.fulfill({ status: 400, json: { success: false, code: 'INVALID_CREDENTIALS', message: 'Thông tin đăng nhập không đúng' } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await mount(first);
  await mount(second);
  const firstApp = first.locator('#session-test');
  const secondApp = second.locator('#session-test');
  await firstApp.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await firstApp.locator('input[autocomplete="current-password"]').fill('password');
  await firstApp.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await started;
  await expect(firstApp.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
  await expect(secondApp.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
  await expect(secondApp.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeDisabled();
  for (const app of [firstApp, secondApp]) {
    await expect(app.getByText('Không xác định được trạng thái phiên.', { exact: false })).toHaveCount(0);
  }
  await mount(second);
  await expect(secondApp.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
  await expect(secondApp.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeDisabled();
  release();
  await expect(firstApp.getByText('Thông tin đăng nhập không đúng')).toBeVisible();
  await expect(secondApp.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
  await expect(firstApp.getByText('Đang kiểm tra trạng thái phiên...')).toHaveCount(0);
  expect(loginCalls).toBe(1);
});

for (const outcome of ['success', 'otp']) {
  test(`slow login proceeds to ${outcome} without a false uncertainty warning`, async ({ page }) => {
    let release;
    let requested;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { requested = resolve; });
    let loginCalls = 0;
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/session/login') {
        loginCalls++;
        requested();
        await gate;
        if (outcome === 'otp') return route.fulfill({ status: 403, json: {
          success: false, code: 'OTP_REQUIRED', data: {
            challengeId: 'b'.repeat(32), generation: 1, maskedEmail: 'x***@example.test',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
            resendAt: new Date(Date.now() + 60000).toISOString(),
          },
        } });
        return route.fulfill({ json: { success: true, data: {
          sessionId: 'a'.repeat(32), accessToken: 'test-token', expiresIn: 900,
        } } });
      }
      if (path === '/api/auth/me') return route.fulfill({ json: {
        success: true, data: { user: { id: 1, full_name: 'Test User', role: 'CTV' } },
      } });
      return route.fulfill({ status: 404, json: { success: false } });
    });
    await mount(page);
    const app = page.locator('#session-test');
    await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
    await app.locator('input[autocomplete="current-password"]').fill('password');
    await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await started;
    await expect(app.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
    await expect(app.getByText('Không xác định được trạng thái phiên.', { exact: false })).toHaveCount(0);
    release();
    if (outcome === 'otp') await expect(app.getByRole('heading', { name: 'Xác thực email' })).toBeVisible();
    else await expect(page.getByTestId('session-user')).toHaveText('Test User');
    await expect(app.getByText('Không xác định được trạng thái phiên.', { exact: false })).toHaveCount(0);
    expect(loginCalls).toBe(1);
  });
}

for (const outcome of ['server', 'network', 'invalid']) {
  test(`uncertain ${outcome} failure is shown after login finishes and survives reload`, async ({ page }) => {
    let release;
    let requested;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { requested = resolve; });
    let loginCalls = 0;
    await page.route('**/api/**', async route => {
      if (new URL(route.request().url()).pathname === '/api/auth/session/login') {
        loginCalls++;
        requested();
        await gate;
        if (outcome === 'network') return route.abort('failed');
        if (outcome === 'invalid') return route.fulfill({ status: 200, body: '<html>invalid</html>' });
        return route.fulfill({ status: 500, json: { success: false, code: 'SESSION_SERVER_ERROR', message: 'internal detail' } });
      }
      return route.fulfill({ status: 404, json: { success: false } });
    });
    await mount(page);
    let app = page.locator('#session-test');
    await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
    await app.locator('input[autocomplete="current-password"]').fill('password');
    await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await started;
    await expect(app.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
    await expect(app.getByText('Không xác định được trạng thái phiên.', { exact: false })).toHaveCount(0);
    release();
    await expect(app.getByText('Không xác định được trạng thái phiên.', { exact: false })).toBeVisible();
    const errorText = outcome === 'server' ? 'Server không thể xử lý yêu cầu xác thực'
      : outcome === 'network' ? 'Không nhận được phản hồi từ server'
        : 'Server trả phản hồi phiên không hợp lệ';
    await expect(app.getByText(errorText, { exact: false })).toBeVisible();
    await expect(app.getByText('internal detail')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('uncertain');
    await page.reload();
    await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
    app = page.locator('#session-test');
    await expect(app.getByText('Không xác định được trạng thái phiên.', { exact: false })).toBeVisible();
    expect(loginCalls).toBe(1);
  });
}

test('closing the initiating tab leaves the other tab with an uncertain result', async ({ context }) => {
  let release;
  let requested;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { requested = resolve; });
  let loginCalls = 0;
  await context.route('**/api/**', async route => {
    if (new URL(route.request().url()).pathname === '/api/auth/session/login') {
      loginCalls++;
      requested();
      await gate;
      await route.abort().catch(() => {});
      return;
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await mount(first);
  await mount(second);
  const firstApp = first.locator('#session-test');
  const secondApp = second.locator('#session-test');
  await firstApp.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await firstApp.locator('input[autocomplete="current-password"]').fill('password');
  await firstApp.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await started;
  await expect(secondApp.getByText('Đang kiểm tra trạng thái phiên...')).toBeVisible();
  await first.close();
  release();
  await expect(secondApp.getByText('Không xác định được trạng thái phiên.', { exact: false })).toBeVisible();
  await expect(secondApp.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
  expect(loginCalls).toBe(1);
});

test('login restores a session and handles unconfirmed logout', async ({ page }) => {
  const sessionId = 'a'.repeat(32);
  let logoutOnline = false;
  const calls = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    calls.push({ path, authorization: request.headers().authorization, body: request.postData() });
    if (path === '/api/auth/session/login' || path === '/api/auth/session/refresh') {
      return route.fulfill({ json: { success: true, data: { sessionId, accessToken: 'test-access-token', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Test User', role: 'CTV' } } } });
    }
    if (path === '/api/auth/session/activity') return route.fulfill({ json: { success: true } });
    if (path === '/api/auth/session/logout') {
      return route.fulfill(logoutOnline
        ? { json: { success: true } }
        : { status: 503, json: { success: false, message: 'Chưa thể xác nhận đăng xuất' } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
  expect(calls.find(call => call.path === '/api/auth/me').authorization).toBe('Bearer test-access-token');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('test-access-token');

  await page.reload();
  await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
  expect(calls.filter(call => call.path === '/api/auth/session/refresh')).toHaveLength(1);

  await app.getByRole('button', { name: 'Đăng xuất thử' }).click();
  await expect(page.getByTestId('session-user')).toHaveText('signed out');
  await expect(app.getByRole('button', { name: 'Thử xác nhận đăng xuất' })).toHaveCount(0);
  await expect(app.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('signed_out');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  logoutOnline = true;
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
});

test('expired password is changed before signing in again', async ({ page }) => {
  const challengeId = 'b'.repeat(32);
  let changeBody;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/login') {
      return route.fulfill({ status: 403, json: { success: false, code: 'PASSWORD_CHANGE_REQUIRED', data: { challengeId } } });
    }
    if (path === '/api/auth/session/change-expired-password') {
      changeBody = route.request().postDataJSON();
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(app.getByRole('heading', { name: 'Đổi mật khẩu hết hạn' })).toBeVisible();
  await app.getByLabel('Mật khẩu mới', { exact: true }).fill('new-password');
  await app.getByLabel('Xác nhận mật khẩu mới').fill('new-password');
  await app.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
  await expect(app.getByText('Đổi mật khẩu thành công. Vui lòng đăng nhập lại.')).toBeVisible();
  expect(changeBody).toEqual({ challengeId, new_password: 'new-password' });
});

test('profile loading can be retried without discarding the active session', async ({ page }) => {
  let available = false;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/login') {
      return route.fulfill({ json: { success: true, data: { sessionId: 'c'.repeat(32), accessToken: 'access-c', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill(available
        ? { json: { success: true, data: { user: { id: 2, full_name: 'Recovered', role: 'CTV' } } } }
        : { status: 503, json: { success: false, message: 'Tạm thời không tải được tài khoản' } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(app.getByRole('button', { name: 'Thử tải lại phiên' })).toBeVisible();
  await expect(app.getByRole('button', { name: 'Đăng nhập', exact: true })).toBeDisabled();
  available = true;
  await app.getByRole('button', { name: 'Thử tải lại phiên' }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Recovered');
});

test('registration starts a session without saving its access token', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/register') {
      return route.fulfill({ status: 201, json: { success: true, data: { sessionId: 'd'.repeat(32), accessToken: 'registration-token', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 3, full_name: 'Registered', role: 'CTV' } } } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await page.goto('/register');
  await page.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness('register'));
  await expect(page.getByTestId('session-user')).toHaveText('signed out');
  const app = page.locator('#session-test');
  await app.locator('input[name="full_name"]').fill('Registered');
  await app.locator('input[name="email"]').fill('user@example.test');
  await app.locator('input[name="password"]').fill('password');
  await app.locator('input[name="confirmPassword"]').fill('password');
  await app.getByRole('button', { name: 'Đăng ký', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Registered');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('registration-token');
});

test('a late profile response cannot replace the account selected in another tab', async ({ page }) => {
  let releaseOld;
  const oldResponse = new Promise(resolve => { releaseOld = resolve; });
  let oldRequested = false;
  let oldFinished = false;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/session/login') {
      return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-a', expiresIn: 900 } } });
    }
    if (path === '/api/auth/session/refresh') {
      return route.fulfill({ json: { success: true, data: { sessionId: 'b'.repeat(32), accessToken: 'access-b', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me' && request.headers().authorization === 'Bearer access-a') {
      oldRequested = true;
      await oldResponse;
      await route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Old account', role: 'CTV' } } } });
      oldFinished = true;
      return;
    }
    if (path === '/api/auth/me' && request.headers().authorization === 'Bearer access-b') {
      return route.fulfill({ json: { success: true, data: { user: { id: 2, full_name: 'New account', role: 'CTV' } } } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect.poll(() => oldRequested).toBe(true);
  await page.evaluate(() => {
    const key = 'tmt.local-session.state';
    const value = JSON.stringify({ status: 'active', generation: 'new-account', sessionId: 'b'.repeat(32), lastActivity: 0 });
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
  });
  await expect(page.getByTestId('session-user')).toHaveText('New account');
  releaseOld();
  await expect.poll(() => oldFinished).toBe(true);
  await expect(page.getByTestId('session-user')).toHaveText('New account');
});

test('real tabs synchronize accounts and only trusted interactions extend the session', async ({ context }) => {
  let account = 'a';
  let cookieVersion = 0;
  let activityCount = 0;
  let refreshCount = 0;
  const sessionId = () => account.repeat(32);
  const cookie = () => `${account}-${cookieVersion}`;
  await context.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/session/login') {
      account = request.postDataJSON().email.startsWith('b@') ? 'b' : 'a';
      cookieVersion = 1;
      return route.fulfill({
        headers: { 'Set-Cookie': `tmt_refresh=${cookie()}; Path=/api/auth/session; HttpOnly; SameSite=Strict` },
        json: { success: true, data: { sessionId: sessionId(), accessToken: `token-${cookie()}`, expiresIn: 900 } },
      });
    }
    if (path === '/api/auth/session/refresh') {
      expect(request.headers().cookie).toContain(`tmt_refresh=${cookie()}`);
      expect(request.postDataJSON().sessionId).toBe(sessionId());
      cookieVersion++;
      refreshCount++;
      return route.fulfill({
        headers: { 'Set-Cookie': `tmt_refresh=${cookie()}; Path=/api/auth/session; HttpOnly; SameSite=Strict` },
        json: { success: true, data: { sessionId: sessionId(), accessToken: `token-${cookie()}`, expiresIn: 900 } },
      });
    }
    if (path === '/api/auth/me') {
      const current = request.headers().authorization.includes('token-b-') ? 'B' : 'A';
      return route.fulfill({ json: { success: true, data: { user: { id: current === 'A' ? 1 : 2, full_name: `Account ${current}`, role: 'CTV' } } } });
    }
    if (path === '/api/auth/session/activity') {
      expect(request.headers().cookie).toContain(`tmt_refresh=${cookie()}`);
      activityCount++;
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/auth/session/logout') {
      expect(request.headers().cookie).toContain(`tmt_refresh=${cookie()}`);
      expect(request.postDataJSON().sessionId).toBe(sessionId());
      return route.fulfill({
        headers: { 'Set-Cookie': 'tmt_refresh=; Path=/api/auth/session; HttpOnly; SameSite=Strict; Max-Age=0' },
        json: { success: true },
      });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  const first = await context.newPage();
  const second = await context.newPage();
  await mount(first);
  await mount(second);
  await first.bringToFront();
  const firstApp = first.locator('#session-test');
  const secondApp = second.locator('#session-test');
  await firstApp.getByPlaceholder('email@example.com hoặc 0912345678').fill('a@example.test');
  await firstApp.locator('input[autocomplete="current-password"]').fill('password');
  await firstApp.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(first.getByTestId('session-user')).toHaveText('Account A');
  await expect(second.getByTestId('session-user')).toHaveText('Account A');
  expect(refreshCount).toBe(1);
  await first.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    document.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
  });
  await first.waitForTimeout(300);
  expect(activityCount).toBe(0);
  await firstApp.getByRole('button', { name: 'Thao tác thử' }).click();
  await expect.poll(() => activityCount).toBe(1);
  await expect.poll(() => second.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).lastActivity)).toBeGreaterThan(0);
  await second.bringToFront();
  await secondApp.getByRole('button', { name: 'Thao tác thử' }).click();
  await second.waitForTimeout(300);
  expect(activityCount).toBe(1);
  await secondApp.getByRole('button', { name: 'Đăng xuất thử' }).click();
  await expect(first.getByTestId('session-user')).toHaveText('signed out');
  await expect(second.getByTestId('session-user')).toHaveText('signed out');
  await secondApp.getByPlaceholder('email@example.com hoặc 0912345678').fill('b@example.test');
  await secondApp.locator('input[autocomplete="current-password"]').fill('password');
  await secondApp.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(first.getByTestId('session-user')).toHaveText('Account B');
  await expect(second.getByTestId('session-user')).toHaveText('Account B');
  expect(await first.evaluate(() => JSON.stringify(localStorage))).not.toContain('token-a-');
  expect(await first.evaluate(() => JSON.stringify(localStorage))).not.toContain('token-b-');
});

test('activity authentication failure is visible and the next interaction refreshes', async ({ page }) => {
  let activityCount = 0;
  let refreshCount = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/login' || path === '/api/auth/session/refresh') {
      if (path.endsWith('/refresh')) refreshCount++;
      return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-token', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Test User', role: 'CTV' } } } });
    }
    if (path === '/api/auth/session/activity') {
      activityCount++;
      return route.fulfill(activityCount === 1
        ? { status: 401, json: { success: false, code: 'ACCESS_TOKEN_INVALID' } }
        : { json: { success: true } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
  await app.getByRole('button', { name: 'Thao tác thử' }).click();
  await expect(app.getByRole('alert')).toContainText('Không xác nhận được hoạt động');
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
  await app.getByRole('button', { name: 'Thao tác thử' }).click();
  await expect.poll(() => activityCount).toBe(2);
  await expect(app.getByRole('alert')).toHaveCount(0);
  expect(refreshCount).toBe(1);
});

for (const action of ['activity', 'logout']) {
  test(`stale displayed account cannot send ${action} to a newly selected session`, async ({ page }) => {
    const calls = [];
    await page.route('**/api/**', async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      calls.push(path);
      if (path === '/api/auth/session/login') {
        return route.fulfill({ json: { success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'token-a', expiresIn: 900 } } });
      }

      if (path === '/api/auth/session/refresh') {
        return route.fulfill({ json: { success: true, data: { sessionId: 'b'.repeat(32), accessToken: 'token-b', expiresIn: 900 } } });
      }
      if (path === '/api/auth/me') {
        const isB = request.headers().authorization === 'Bearer token-b';
        return route.fulfill({ json: { success: true, data: { user: { id: isB ? 2 : 1, full_name: isB ? 'User B' : 'User A', role: 'CTV' } } } });
      }
      if (path === '/api/auth/session/activity' || path === '/api/auth/session/logout') {
        return route.fulfill({ json: { success: true } });
      }
      return route.fulfill({ status: 404, json: { success: false } });
    });
    await mount(page);
    const app = page.locator('#session-test');
    await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
    await app.locator('input[autocomplete="current-password"]').fill('password');
    await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await expect(page.getByTestId('session-user')).toHaveText('User A');
    if (action === 'logout') {
      await page.evaluate(() => {
        localStorage.setItem('tmt.local-session.state', JSON.stringify({
          status: 'active', generation: 'new-account', sessionId: 'b'.repeat(32), lastActivity: 0,
        }));
        [...document.querySelectorAll('#session-test button')].find(button => button.textContent === 'Đăng xuất thử').click();
      });
    } else {
      await page.evaluate(() => localStorage.setItem('tmt.local-session.state', JSON.stringify({
        status: 'active', generation: 'new-account', sessionId: 'b'.repeat(32), lastActivity: 0,
      })));
      await app.getByRole('button', { name: 'Thao tác thử' }).click();
    }
    await expect(page.getByTestId('session-user')).toHaveText('User B');
    expect(calls.filter(path => path.endsWith('/activity') || path.endsWith('/logout'))).toHaveLength(0);
    await app.getByRole('button', { name: 'Thao tác thử' }).click();
    await expect.poll(() => calls.filter(path => path.endsWith('/activity')).length).toBe(1);
  });
}

test('authenticated API requests refresh invalid access and retry the rejected request once', async ({ page }) => {
  let refreshCount = 0;
  const protectedTokens = [];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/auth/session/login' || path === '/api/auth/session/refresh') {
      if (path.endsWith('/refresh')) refreshCount++;
      return route.fulfill({ json: { success: true, data: {
        sessionId: 'a'.repeat(32), accessToken: refreshCount ? 'new-access' : 'old-access', expiresIn: 900,
      } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Test User', role: 'CTV' } } } });
    }
    if (path === '/api/auth/session/activity') return route.fulfill({ json: { success: true } });
    if (path === '/api/test/protected') {
      protectedTokens.push(request.headers().authorization);
      return route.fulfill(protectedTokens.length === 1
        ? { status: 401, json: { success: false, code: 'ACCESS_TOKEN_INVALID', message: 'Token hết hạn' } }
        : { json: { success: true, data: { value: 'Dữ liệu mới' } } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mount(page);
  const app = page.locator('#session-test');
  await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('user@example.test');
  await app.locator('input[autocomplete="current-password"]').fill('password');
  await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Test User');
  await app.getByRole('button', { name: 'Tải dữ liệu thử' }).click();
  await expect(page.getByTestId('session-request')).toHaveText('Dữ liệu mới');
  expect(protectedTokens).toEqual(['Bearer old-access', 'Bearer new-access']);
  expect(refreshCount).toBe(1);
});

test('legacy uncertain state resumes the session without revoking it', async ({ page }) => {
  const sessionId = 'a'.repeat(32);
  let refreshes = 0;
  let logouts = 0;
  await page.addInitScript(sid => {
    localStorage.setItem('tmt.local-session.state', JSON.stringify({
      status: 'uncertain', generation: 'legacy', sessionId: sid,
    }));
  }, sessionId);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/refresh') {
      refreshes++;
      return route.fulfill({ json: { success: true, data: { sessionId, accessToken: 'resumed-access', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Resumed User', role: 'CTV' } } } });
    }
    if (path === '/api/auth/session/logout') {
      logouts++;
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mountWithState(page);
  await expect(page.getByTestId('session-user')).toHaveText('Resumed User');
  expect(refreshes).toBe(1);
  expect(logouts).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('active');
});

test('transient refresh failure keeps the session active and a manual retry recovers', async ({ page }) => {
  const sessionId = 'a'.repeat(32);
  let refreshOnline = false;
  let refreshCalls = 0;
  let logouts = 0;
  await page.addInitScript(sid => {
    localStorage.setItem('tmt.local-session.state', JSON.stringify({
      status: 'active', generation: 'persisted', sessionId: sid, lastActivity: 0,
    }));
  }, sessionId);
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session/refresh') {
      refreshCalls++;
      if (!refreshOnline) {
        return route.fulfill({ status: 500, json: { success: false, code: 'SESSION_SERVER_ERROR' } });
      }
      return route.fulfill({ json: { success: true, data: { sessionId, accessToken: 'access-refreshed', expiresIn: 900 } } });
    }
    if (path === '/api/auth/me') {
      return route.fulfill({ json: { success: true, data: { user: { id: 1, full_name: 'Recovered User', role: 'CTV' } } } });
    }
    if (path === '/api/auth/session/logout') {
      logouts++;
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  await mountWithState(page);
  await expect(page.getByRole('button', { name: 'Thử tải lại phiên' })).toBeVisible({ timeout: 10000 });
  expect(logouts).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tmt.local-session.state')).status)).toBe('active');
  refreshOnline = true;
  await page.getByRole('button', { name: 'Thử tải lại phiên' }).click();
  await expect(page.getByTestId('session-user')).toHaveText('Recovered User');
  expect(refreshCalls).toBe(3);
  expect(logouts).toBe(0);
});
