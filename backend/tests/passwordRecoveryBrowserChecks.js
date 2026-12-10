const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const express = require('express');

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

module.exports = async function passwordRecoveryBrowserChecks(db) {
  if (!/^auth_session_test_[a-z0-9]+$/.test(process.env.DB_NAME || '') ||
      !['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST)) throw new Error('Disposable auth database required');
  const { chromium } = require('@playwright/test');
  const mail = require('../src/integrations/mail/smtp');
  const originalMail = mail.sendMail;
  const keys = ['AUTH_PASSWORD_RECOVERY_ENABLED', 'PASSWORD_RECOVERY_HMAC_SECRET', 'AUTH_SESSION_ENABLED',
    'AUTH_SESSION_LOCAL_TEST', 'AUTH_SESSION_ORIGIN', 'MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE',
    'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const messages = [];
  let server, vite, browser, timer, userId;
  try {
    const port = await unusedPort();
    const origin = `http://127.0.0.1:${port}`;
    Object.assign(process.env, {
      AUTH_PASSWORD_RECOVERY_ENABLED: 'true', PASSWORD_RECOVERY_HMAC_SECRET: randomBytes(32).toString('hex'),
      AUTH_SESSION_ENABLED: 'true', AUTH_SESSION_LOCAL_TEST: 'false', AUTH_SESSION_ORIGIN: origin,
      MAIL_ENABLED: 'true', SMTP_HOST: 'invalid.example.test', SMTP_PORT: '465', SMTP_SECURE: 'true',
      SMTP_USER: 'sender@example.test', SMTP_PASSWORD: 'fixture', MAIL_FROM: 'sender@example.test',
    });
    const email = `recovery-browser-${randomBytes(8).toString('hex')}@example.test`;
    const password = `old-${randomBytes(12).toString('hex')}`;
    const newPassword = `new-${randomBytes(12).toString('hex')}`;
    const [insert] = await db.query("INSERT INTO users(full_name,email,phone,password,role,status) VALUES('Recovery Browser',?,NULL,?,'CTV','ACTIVE')", [email, await bcrypt.hash(password, 4)]);
    userId = insert.insertId;
    mail.sendMail = async message => { assert.equal(message.to, email); messages.push(message); return { messageId: 'fixture' }; };
    const app = express();
    app.use('/api/auth', require('../src/modules/identity/security/authAbuse.middleware').ingress);
    app.use(express.json());
    app.use('/api/auth/session', require('../src/modules/identity/sessions/session.routes').createSessionRoutes({
      origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true, enforcePasswordPolicy: true,
    }));
    app.use('/api/auth', require('../src/modules/identity/authentication/auth.routes'));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const backendPort = server.address().port;
    const recovery = require('../src/modules/identity/credentials/passwordRecoveryService');
    let running = false;
    timer = setInterval(async () => {
      if (running) return;
      running = true;
      try { await recovery.processOne(); } finally { running = false; }
    }, 100);
    const script = `import { createServer } from 'vite'; const server = await createServer({ server: { host: '127.0.0.1', port: Number(process.env.TEST_VITE_PORT), strictPort: true } }); await server.listen();`;
    vite = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.join(__dirname, '..', '..', 'frontend'),
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA,
        VITE_API_URL: '/api', VITE_AUTH_SESSION_ENABLED: 'true', VITE_LOCAL_SESSION_TEST: 'false',
        VITE_LOCAL_SESSION_MANUAL: 'false', SESSION_LOCAL_PROXY_TARGET: `http://127.0.0.1:${backendPort}`,
        TEST_VITE_PORT: String(port),
      }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    vite.stdout.on('data', chunk => { output = (output + chunk).slice(-4000); });
    vite.stderr.on('data', chunk => { output = (output + chunk).slice(-4000); });
    let ready = false;
    for (let i = 0; i < 300; i++) {
      if (vite.exitCode !== null) throw new Error(`Vite failed: ${output}`);
      try { ready = (await fetch(`${origin}/forgot-password`)).ok; } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error(`Vite not ready: ${output}`);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const abuse = require('../src/modules/identity/security/authAbuseService');
    if (abuse.config()) {
      for (let i = 0; i < 20; i++) {
        try { await abuse.consume([abuse.rate('login_ip', '127.0.0.1', 20, abuse.MINUTE)]); }
        catch (error) {
          if (error instanceof abuse.AuthAbuseError && error.status === 429) break;
          throw error;
        }
      }
      await page.goto(`${origin}/login`);
      await page.getByPlaceholder('email@example.com hoặc 0912345678').fill(email);
      await page.locator('input[autocomplete=current-password]').fill(password);
      await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
      const retryButton = page.getByRole('button', { name: /Thử lại sau/ });
      await retryButton.waitFor();
      assert.equal(await retryButton.isDisabled(), true);
    }
    await page.goto(`${origin}/forgot-password`);
    await page.getByLabel('Email hoặc số điện thoại').fill(email);
    await page.getByRole('button', { name: 'Gửi mã khôi phục' }).click();
    await page.getByLabel('Mã khôi phục').waitFor();
    for (let i = 0; i < 100 && !messages.length; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(messages.length, 1);
    await page.getByLabel('Mã khôi phục').fill(messages[0].text.match(/\b\d{6}\b/)[0]);
    await page.getByRole('button', { name: 'Xác minh mã' }).click();
    await page.getByLabel('Mật khẩu mới', { exact: true }).fill(newPassword);
    await page.getByLabel('Xác nhận mật khẩu mới').fill(newPassword);
    await page.getByRole('button', { name: 'Đặt mật khẩu mới' }).click();
    await page.getByRole('status').filter({ hasText: 'Đã đổi mật khẩu' }).waitFor();
    const [rows] = await db.query('SELECT password,token_version FROM users WHERE id=?', [userId]);
    assert.equal(await bcrypt.compare(newPassword, rows[0].password), true);
    assert.equal(rows[0].token_version, 1);
    assert.equal((await context.cookies()).some(item => item.name === 'tmt_refresh'), false);
    await context.close();
  } finally {
    if (timer) clearInterval(timer);
    if (browser) await browser.close();
    if (vite && vite.exitCode === null && vite.signalCode === null) {
      const exited = new Promise(resolve => vite.once('exit', resolve));
      vite.kill();
      await exited;
    }
    if (server) await new Promise(resolve => server.close(resolve));
    if (userId) await db.query('DELETE FROM users WHERE id=?', [userId]);
    mail.sendMail = originalMail;
    for (const key of keys) previous[key] === undefined ? delete process.env[key] : process.env[key] = previous[key];
  }
};
