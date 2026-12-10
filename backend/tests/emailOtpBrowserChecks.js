const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const express = require('express');

async function unusedPort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

module.exports = async function emailOtpBrowserChecks(setup) {
  if (!/^auth_session_test_[a-z0-9]+$/.test(process.env.DB_NAME || '') ||
      !['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST)) {
    throw new Error('OTP browser checks require a disposable auth_session_test_* database');
  }
  const { chromium } = require('@playwright/test');
  const mail = require('../src/integrations/mail/smtp');
  const originalSendMail = mail.sendMail;
  const keys = ['AUTH_EMAIL_OTP_ENABLED', 'AUTH_BROWSER_TRUST_ENABLED', 'OTP_HMAC_SECRET',
    'AUTH_SESSION_ENABLED', 'AUTH_SESSION_LOCAL_TEST', 'AUTH_SESSION_ORIGIN', 'MAIL_ENABLED',
    'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const suffix = randomBytes(8).toString('hex');
  const email = `otp-browser-${suffix}@example.test`;
  const password = `Fixture-${randomBytes(12).toString('hex')}`;
  const fullName = 'OTP Browser Fixture';
  const messages = [];
  let userId;
  let server;
  let vite;
  let browser;
  let viteOutput = '';
  try {
    const frontendPort = await unusedPort();
    const origin = `http://127.0.0.1:${frontendPort}`;
    const secret = randomBytes(32).toString('hex');
    Object.assign(process.env, {
      AUTH_EMAIL_OTP_ENABLED: 'true', AUTH_BROWSER_TRUST_ENABLED: 'true',
      AUTH_SESSION_ENABLED: 'true', AUTH_SESSION_LOCAL_TEST: 'false', AUTH_SESSION_ORIGIN: origin,
      OTP_HMAC_SECRET: secret, MAIL_ENABLED: 'true', SMTP_HOST: 'invalid.example.test',
      SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'sender@example.test',
      SMTP_PASSWORD: 'fixture-only', MAIL_FROM: 'sender@example.test',
    });
    mail.sendMail = async message => {
      assert.equal(message.to, email);
      messages.push(message);
      return { messageId: 'fixture' };
    };
    const hash = await bcrypt.hash(password, 4);
    const [insert] = await setup.query(
      "INSERT INTO users (full_name,email,phone,password,role,status) VALUES (?,?,?,?, 'CTV','ACTIVE')",
      [fullName, email, null, hash]
    );
    userId = insert.insertId;
    await setup.query('UPDATE users SET password_changed_at=UTC_TIMESTAMP(3) WHERE id=?', [userId]);

    const { sessionLoginLimiter, sessionPasswordLimiter } = require('../src/middlewares/rateLimits');
    sessionLoginLimiter.resetKey('127.0.0.1');
    sessionPasswordLimiter.resetKey('127.0.0.1');
    const { createSessionRoutes } = require('../src/modules/identity/sessions/session.routes');
    const app = express();
    app.use(express.json());
    app.use('/api/auth/session', createSessionRoutes({
      origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true, enforcePasswordPolicy: true,
    }));
    app.use('/api/auth/trusted-browsers', require('../src/modules/identity/trusted-browsers/trustedBrowser.routes'));
    app.use('/api/auth', require('../src/modules/identity/authentication/auth.routes'));
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.once('error', reject);
    });
    const apiPort = server.address().port;
    const frontend = path.join(__dirname, '..', '..', 'frontend');
    const script = `
      import { createServer } from 'vite';
      const server = await createServer({
        server: { host: '127.0.0.1', port: Number(process.env.TEST_VITE_PORT), strictPort: true },
      });
      await server.listen();
    `;
    vite = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: frontend,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA,
        VITE_API_URL: '/api', VITE_AUTH_SESSION_ENABLED: 'true', VITE_LOCAL_SESSION_TEST: 'false',
        VITE_LOCAL_SESSION_MANUAL: 'false', SESSION_LOCAL_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
        TEST_VITE_PORT: String(frontendPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    vite.stdout.on('data', chunk => { viteOutput = (viteOutput + chunk.toString()).slice(-4000); });
    vite.stderr.on('data', chunk => { viteOutput = (viteOutput + chunk.toString()).slice(-4000); });
    let spawnError;
    vite.on('error', error => { spawnError = error; });
    let ready = false;
    for (let attempt = 0; attempt < 300; attempt++) {
      if (spawnError || vite.exitCode !== null || vite.signalCode !== null) {
        throw new Error(`Vite browser fixture failed: ${spawnError?.message || viteOutput}`);
      }
      try { ready = (await fetch(`${origin}/login`)).ok; } catch { /* not ready */ }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error(`Vite browser fixture did not start: ${viteOutput}`);
    browser = await chromium.launch({ headless: true });
    const firstContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const first = await firstContext.newPage();
    const login = async page => {
      await page.goto(`${origin}/login`);
      await page.getByPlaceholder('email@example.com hoặc 0912345678').fill(email);
      await page.locator('input[autocomplete="current-password"]').fill(password);
      await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    };
    const enterCode = async (page, trust) => {
      await page.getByRole('heading', { name: 'Xác thực email' }).waitFor();
      const match = messages.at(-1)?.text?.match(/\b\d{6}\b/);
      assert.ok(match, 'Expected one captured fixture OTP email');
      await page.getByLabel('Mã OTP').fill(match[0]);
      if (trust) await page.getByLabel('Tin cậy trình duyệt này').check();
      const response = page.waitForResponse(item => new URL(item.url()).pathname === '/api/auth/session/otp/verify');
      await page.getByRole('button', { name: 'Xác thực', exact: true }).click();
      const verified = await response;
      assert.equal(verified.status(), 200);
      const result = await verified.json();
      await page.waitForURL('**/map');
      return result.data.accessToken;
    };
    const profile = async page => {
      await page.goto(`${origin}/profile`);
      await page.getByRole('heading', { name: 'Thông tin cá nhân' }).waitFor();
      await page.getByRole('heading', { name: fullName, exact: true }).waitFor();
    };

    await login(first);
    await first.getByRole('heading', { name: 'Xác thực email' }).waitFor();
    assert.equal(messages.length, 1);
    const challengeCookies = await firstContext.cookies();
    assert.ok(challengeCookies.some(item => item.name === 'tmt_login_local' && item.httpOnly));
    const firstAccess = await enterCode(first, true);
    const cookies = await firstContext.cookies();
    assert.ok(cookies.some(item => item.name === 'tmt_browser_local' && item.httpOnly));
    assert.ok(cookies.some(item => item.name === 'tmt_refresh' && item.httpOnly));
    const localState = await first.evaluate(() => JSON.stringify(localStorage));
    assert.ok(!localState.includes(password) && !localState.includes(firstAccess));
    assert.equal(JSON.parse(await first.evaluate(() => localStorage.getItem('tmt.local-session.state'))).code, undefined);

    await profile(first);
    const logoutResponse = first.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/session/logout');
    await first.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
    assert.equal((await logoutResponse).status(), 200);
    await first.waitForURL('**/login');
    await login(first);
    await first.waitForURL('**/map');
    assert.equal(messages.length, 1, 'trusted relogin must not send email');
    const [trustedSessions] = await setup.query(
      "SELECT id,browser_key_id FROM auth_sessions WHERE user_id=? AND auth_method='PASSWORD_TRUSTED' AND revoked_at IS NULL",
      [userId]
    );
    assert.equal(trustedSessions.length, 1);
    assert.ok(trustedSessions[0].browser_key_id);

    await setup.query('UPDATE auth_login_challenges SET last_sent_at=DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 61 SECOND) WHERE user_id=?', [userId]);
    const secondContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const second = await secondContext.newPage();
    await login(second);
    await second.getByRole('heading', { name: 'Xác thực email' }).waitFor();
    assert.equal(messages.length, 2, 'new browser must receive its own OTP');
    assert.equal(await second.getByLabel('Tin cậy trình duyệt này').isChecked(), false);
    await enterCode(second, false);
    assert.ok(!(await secondContext.cookies()).some(item => item.name === 'tmt_browser_local'));
    await profile(second);

    await profile(first);
    const otherTab = await firstContext.newPage();
    await profile(otherTab);
    await first.getByText('Trình duyệt hiện tại').waitFor();
    await first.getByRole('button', { name: 'Quên trình duyệt' }).click();
    const revokeResponse = first.waitForResponse(response => new URL(response.url()).pathname.endsWith('/revoke'));
    const revokedLogout = first.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/session/logout');
    await first.getByRole('button', { name: 'Xác nhận', exact: true }).click();
    assert.equal((await revokeResponse).status(), 200);
    assert.ok([200, 401].includes((await revokedLogout).status()));
    await first.waitForURL('**/login');
    await otherTab.waitForURL('**/login');
    const [revoked] = await setup.query('SELECT revoked_at,revoke_reason FROM auth_sessions WHERE id=?', [trustedSessions[0].id]);
    assert.ok(revoked[0]?.revoked_at);
    assert.equal(revoked[0].revoke_reason, 'browser_revoked');
    assert.ok(!(await firstContext.cookies()).some(item => item.name === 'tmt_refresh'));
    await profile(second);
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'false';
    await setup.query('UPDATE auth_login_challenges SET last_sent_at=DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 61 SECOND) WHERE user_id=?', [userId]);
    const thirdContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const third = await thirdContext.newPage();
    let thirdVerifyBody;
    third.on('request', request => {
      if (new URL(request.url()).pathname === '/api/auth/session/otp/verify') thirdVerifyBody = request.postDataJSON();
    });
    await login(third);
    await third.getByRole('heading', { name: 'Xác thực email' }).waitFor();
    assert.equal(messages.length, 3);
    assert.equal(await third.getByLabel('Tin cậy trình duyệt này').count(), 0);
    await enterCode(third, false);
    assert.equal(thirdVerifyBody?.trustBrowser, false);
    assert.ok(!(await thirdContext.cookies()).some(item => item.name === 'tmt_browser_local'));
    await thirdContext.close();
    await secondContext.close();
    await firstContext.close();
  } finally {
    const cleanupErrors = [];
    try {
      try { if (browser) await browser.close(); } catch (error) { cleanupErrors.push(error); }
      try {
        if (vite?.pid && vite.exitCode === null && vite.signalCode === null) {
          const exited = new Promise(resolve => vite.once('exit', resolve));
          vite.kill();
          await exited;
        }
      } catch (error) { cleanupErrors.push(error); }
      try { if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
      catch (error) { cleanupErrors.push(error); }
      try {
        if (userId) {
          const [keysToDelete] = await setup.query('SELECT browser_key_id FROM auth_browser_trust WHERE user_id=?', [userId]);
          await setup.query('DELETE FROM auth_security_events WHERE user_id=? OR actor_id=?', [userId, userId]);
          await setup.query('DELETE FROM users WHERE id=?', [userId]);
          for (const row of keysToDelete) await setup.query('DELETE FROM auth_browser_keys WHERE id=?', [row.browser_key_id]);
        }
      } catch (error) { cleanupErrors.push(error); }
    } finally {
      mail.sendMail = originalSendMail;
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'OTP browser fixture cleanup failed');
  }
};
