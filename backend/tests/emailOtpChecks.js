const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const bcrypt = require('bcryptjs');
const express = require('express');

module.exports = async function emailOtpChecks(setup, runMigrationWithDelimiters) {
  const migration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '271-email-otp-and-browser-trust.sql'), 'utf8');
  await runMigrationWithDelimiters(setup, migration);
  await runMigrationWithDelimiters(setup, migration);

  const keys = ['AUTH_EMAIL_OTP_ENABLED', 'AUTH_BROWSER_TRUST_ENABLED', 'OTP_HMAC_SECRET',
    'AUTH_SESSION_ENABLED', 'AUTH_SESSION_LOCAL_TEST', 'AUTH_SESSION_ORIGIN', 'MAIL_ENABLED',
    'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const mail = require('../src/integrations/mail/smtp');
  const originalSendMail = mail.sendMail;
  const sessions = require('../src/modules/identity/sessions/sessionService');
  const otp = require('../src/modules/identity/credentials/emailOtpService');
  const { initializeEmailOtpPolicy } = require('../src/modules/identity/credentials/emailOtpConfig');
  const { createSessionRoutes } = require('../src/modules/identity/sessions/session.routes');
  const { requireAuth } = require('../src/middlewares/auth');
  const { signAccessToken } = require('../src/modules/identity/sessions/accessTokens');
  const { generateToken } = require('../src/modules/identity/authentication/auth.service');
  const { sessionLoginLimiter, sessionPasswordLimiter } = require('../src/middlewares/rateLimits');
  const origin = 'http://localhost:5174';
  const password = 'fake-otp-test-password';
  const messages = [];
  let failMail = false;
  let server;
  try {
    Object.assign(process.env, {
      AUTH_EMAIL_OTP_ENABLED: 'false', AUTH_BROWSER_TRUST_ENABLED: 'false',
      AUTH_SESSION_ENABLED: 'true', AUTH_SESSION_LOCAL_TEST: 'false', AUTH_SESSION_ORIGIN: origin,
      OTP_HMAC_SECRET: 'd'.repeat(64), MAIL_ENABLED: 'true', SMTP_HOST: 'invalid.example.test',
      SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'sender@example.test',
      SMTP_PASSWORD: 'dummy', MAIL_FROM: 'sender@example.test',
    });
    if ([process.env.JWT_SECRET, process.env.ACCESS_TOKEN_SECRET].some(value => value?.toLowerCase() === process.env.OTP_HMAC_SECRET)) {
      process.env.OTP_HMAC_SECRET = 'e'.repeat(64);
    }
    mail.sendMail = async message => {
      if (failMail) throw new Error('simulated mail failure');
      messages.push(message);
      return { messageId: 'fixture' };
    };
    const hash = await bcrypt.hash(password, 4);
    for (const [id, role] of [[9001, 'SUPER_ADMIN'], [9002, 'CTV'], [9003, 'ADMIN'], [9004, 'CTV'],
      [9005, 'CTV'], [9006, 'CTV'], [9007, 'CTV']]) {
      await setup.query('INSERT INTO users (id,full_name,email,phone,password,role,status) VALUES (?,?,?,?,?,?,?)',
        [id, `OTP fixture ${id}`, `otp-${id}@example.test`, `090000${id}`, hash, role, 'ACTIVE']);
    }
    const oldSession = await sessions.createSession(9002, 0, false);
    const oldAccess = signAccessToken({ userId: 9002, sessionId: oldSession.id, tokenVersion: 0 }, process.env.ACCESS_TOKEN_SECRET);
    const legacy = generateToken(9002, 'otp-9002@example.test', 'CTV', 0);
    process.env.AUTH_EMAIL_OTP_ENABLED = 'true';
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'true';
    await initializeEmailOtpPolicy();
    process.env.AUTH_EMAIL_OTP_ENABLED = 'false';
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'false';
    await assert.rejects(initializeEmailOtpPolicy(), /DB đã yêu cầu OTP/);
    process.env.AUTH_EMAIL_OTP_ENABLED = 'true';
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'true';

    sessionLoginLimiter.resetKey('127.0.0.1');
    sessionPasswordLimiter.resetKey('127.0.0.1');
    const app = express();
    app.use(express.json());
    app.post('/legacy-login', require('../src/modules/identity/authentication/auth.controller').login);
    app.use('/api/auth/session', createSessionRoutes({ origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true, enforcePasswordPolicy: true }));
    app.use('/api/auth/trusted-browsers', require('../src/modules/identity/trusted-browsers/trustedBrowser.routes'));
    app.get('/protected', requireAuth, (req, res) => res.json({ success: true }));
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = (url, { method = 'POST', body, cookie, access } = {}) => fetch(base + url, {
      method,
      headers: { Origin: origin, 'X-TMT-Session': '1', 'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}), ...(access ? { Authorization: `Bearer ${access}` } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(body || {}) } : {}),
    });
    const cookies = response => response.headers.getSetCookie();
    const cookie = (response, name) => {
      const found = cookies(response).find(value => value.startsWith(`${name}=`));
      assert.ok(found, `missing ${name} cookie`);
      return found.split(';')[0];
    };
    const code = () => {
      const match = messages.at(-1)?.text.match(/\b\d{6}\b/);
      assert.ok(match);
      return match[0];
    };
    const login = (id, browser) => {
      sessionLoginLimiter.resetKey('127.0.0.1');
      return call('/api/auth/session/login', {
        body: { email: `otp-${id}@example.test`, password }, cookie: browser,
      });
    };
    const otpBody = (data, value, trustBrowser = false) => ({
      challengeId: data.challengeId, generation: data.generation, code: value, trustBrowser,
    });
    const list = (access, userId, browser) => call(`/api/auth/trusted-browsers${userId ? `?user_id=${userId}` : ''}`,
      { method: 'GET', access, cookie: browser });
    const revoke = (access, grant, version) => call(`/api/auth/trusted-browsers/${grant.id}/revoke`,
      { access, body: { expected_version: version } });
    const clearCooldown = id => setup.query('UPDATE auth_login_challenges SET last_sent_at=DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 61 SECOND) WHERE user_id=?', [id]);

    assert.equal((await call('/legacy-login', { body: { email: 'otp-9002@example.test', password } })).status, 403);
    assert.equal((await call('/protected', { method: 'GET', access: legacy })).status, 401);
    assert.equal((await call('/protected', { method: 'GET', access: oldAccess })).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(oldSession.token, false), { code: 'SESSION_INVALID' });

    const first = await login(9002);
    assert.equal(first.status, 403);
    const firstData = await first.json();
    assert.equal(firstData.code, 'OTP_REQUIRED');
    assert.equal(firstData.data.trustEnabled, true);
    assert.ok(!firstData.data.accessToken && !firstData.data.sessionId);
    const firstCookieHeader = cookies(first).find(value => value.startsWith('tmt_login_local='));
    assert.ok(firstCookieHeader && /HttpOnly/i.test(firstCookieHeader) && /SameSite=Strict/i.test(firstCookieHeader) && /Path=\//i.test(firstCookieHeader));
    assert.ok(!cookies(first).some(value => value.startsWith('tmt_refresh=')));
    const challengeCookie = cookie(first, 'tmt_login_local');
    const firstCode = code();
    const [before] = await setup.query('SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id=? AND otp_verified_at IS NOT NULL', [9002]);
    assert.equal(before[0].n, 0);
    const incorrect = firstCode === '000000' ? '000001' : '000000';
    assert.equal((await call('/api/auth/session/otp/verify', { cookie: challengeCookie, body: otpBody(firstData.data, incorrect) })).status, 400);
    const [attempts] = await setup.query('SELECT attempts FROM auth_login_challenges WHERE id=?', [firstData.data.challengeId]);
    assert.equal(attempts[0].attempts, 1);
    const race = await Promise.all([0, 1].map(() => call('/api/auth/session/otp/verify', {
      cookie: challengeCookie, body: otpBody(firstData.data, firstCode, true),
    })));
    assert.equal(race.filter(response => response.status === 200).length, 1);
    assert.equal(race.filter(response => response.status === 401).length, 1);
    const success = race.find(response => response.status === 200);
    const userSession = (await success.json()).data;
    const browser = cookie(success, 'tmt_browser_local');
    const refresh = cookie(success, 'tmt_refresh');
    assert.ok(cookies(success).some(value => value.startsWith('tmt_browser_local=') && /HttpOnly/i.test(value) && /SameSite=Strict/i.test(value) && /Path=\//i.test(value)));
    assert.equal((await call('/protected', { method: 'GET', access: userSession.accessToken })).status, 200);
    const priorMessages = messages.length;
    const trustedLogin = await login(9002, browser);
    assert.equal(trustedLogin.status, 200);
    assert.equal(messages.length, priorMessages);
    const trustedSession = (await trustedLogin.json()).data;
    await clearCooldown(9002);
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'false';
    const noBrowser = await login(9002);
    assert.equal(noBrowser.status, 403);
    const secondData = (await noBrowser.json()).data;
    assert.equal(secondData.trustEnabled, false);
    const secondCookie = cookie(noBrowser, 'tmt_login_local');
    const disabledTrust = await call('/api/auth/session/otp/verify', { cookie: secondCookie, body: otpBody(secondData, code(), true) });
    assert.equal(disabledTrust.status, 400);
    assert.equal((await disabledTrust.json()).code, 'OTP_TRUST_DISABLED');
    const [notConsumed] = await setup.query('SELECT state,attempts,consumed_at FROM auth_login_challenges WHERE id=?', [secondData.challengeId]);
    assert.equal(notConsumed[0].state, 'READY');
    assert.equal(notConsumed[0].attempts, 0);
    assert.equal(notConsumed[0].consumed_at, null);
    const noTrustVerified = await call('/api/auth/session/otp/verify', { cookie: secondCookie, body: otpBody(secondData, code(), false) });
    assert.equal(noTrustVerified.status, 200);
    assert.ok(!cookies(noTrustVerified).some(value => value.startsWith('tmt_browser_local=')));
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'true';
    await clearCooldown(9002);
    assert.equal((await login(9002)).status, 403);

    const ownList = await list(userSession.accessToken, null, browser);
    assert.equal(ownList.status, 200);
    const grants = (await ownList.json()).data;
    assert.equal(grants.length, 1);
    assert.equal(grants[0].current_browser, true);
    assert.ok(!('secret_hash' in grants[0]) && !('browser_key_id' in grants[0]));
    const superLogin = await login(9001);
    const superData = (await superLogin.json()).data;
    const superVerify = await call('/api/auth/session/otp/verify', {
      cookie: cookie(superLogin, 'tmt_login_local'), body: otpBody(superData, code()),
    });
    assert.equal(superVerify.status, 200);
    const superAccess = (await superVerify.json()).data.accessToken;
    const adminLogin = await login(9003, browser);
    assert.equal(adminLogin.status, 403);
    const adminResult = await adminLogin.json();
    assert.equal(adminResult.code, 'OTP_REQUIRED');
    const adminData = adminResult.data;
    const adminVerify = await call('/api/auth/session/otp/verify', {
      cookie: cookie(adminLogin, 'tmt_login_local'), body: otpBody(adminData, code()),
    });
    assert.equal(adminVerify.status, 200);
    const adminAccess = (await adminVerify.json()).data.accessToken;
    assert.equal((await list(adminAccess, 9002)).status, 403);
    assert.equal((await revoke(adminAccess, grants[0], grants[0].version)).status, 403);
    assert.equal((await list(superAccess, 9002)).status, 200);
    assert.equal((await revoke(superAccess, grants[0], grants[0].version + 1)).status, 409);
    assert.equal((await revoke(userSession.accessToken, grants[0], grants[0].version)).status, 200);
    assert.equal((await call('/protected', { method: 'GET', access: trustedSession.accessToken })).status, 401);
    assert.equal((await call('/api/auth/session/refresh', { cookie: refresh, body: { sessionId: userSession.sessionId } })).status, 401);

    await clearCooldown(9002);
    const resendLogin = await login(9002);
    const resendResult = await resendLogin.json();
    assert.equal(resendLogin.status, 403, `resend fixture login should start OTP (${resendResult.code})`);
    const resendData = resendResult.data;
    const resendCookie = cookie(resendLogin, 'tmt_login_local');
    const oldCode = code();
    assert.equal((await call('/api/auth/session/otp/verify', { cookie: resendCookie, body: otpBody(resendData, oldCode === '000000' ? '000001' : '000000') })).status, 400);
    assert.equal((await call('/api/auth/session/otp/resend', { cookie: resendCookie, body: resendData })).status, 429);
    await clearCooldown(9002);
    const resent = await call('/api/auth/session/otp/resend', { cookie: resendCookie, body: resendData });
    assert.equal(resent.status, 403);
    const nextData = (await resent.json()).data;
    assert.equal(nextData.generation, resendData.generation + 1);
    assert.equal(nextData.trustEnabled, true);
    const [afterResend] = await setup.query('SELECT attempts FROM auth_login_challenges WHERE id=?', [nextData.challengeId]);
    assert.equal(afterResend[0].attempts, 1);
    assert.equal((await call('/api/auth/session/otp/verify', { cookie: resendCookie, body: otpBody(resendData, oldCode) })).status, 409);
    if (oldCode !== code()) {
      assert.equal((await call('/api/auth/session/otp/verify', { cookie: resendCookie, body: otpBody(nextData, oldCode) })).status, 400);
    }
    const reverified = await call('/api/auth/session/otp/verify', { cookie: resendCookie, body: otpBody(nextData, code(), true) });
    assert.equal(reverified.status, 200);
    const newGrant = (await (await list((await reverified.json()).data.accessToken)).json()).data.find(item => item.effective_status === 'ACTIVE');
    assert.ok(newGrant);
    assert.equal((await revoke(superAccess, newGrant, newGrant.version)).status, 200);

    failMail = true;
    const failed = await login(9004);
    assert.equal(failed.status, 503);
    const failure = await failed.json();
    assert.equal(failure.code, 'OTP_SEND_FAILED');
    assert.ok(failure.data.challengeId && failure.data.generation === 1);
    assert.ok(cookies(failed).some(value => value.startsWith('tmt_login_local=')));
    assert.ok(!cookies(failed).some(value => value.startsWith('tmt_refresh=')));
    const [failedRows] = await setup.query('SELECT state FROM auth_login_challenges WHERE id=?', [failure.data.challengeId]);
    assert.equal(failedRows[0].state, 'FAILED');
    failMail = false;

    for (const [id, update] of [
      [9005, "email='changed-otp@example.test'"],
      [9006, "password='changed-password-hash'"],
      [9007, "status='LOCKED'"],
    ]) {
      const [users] = await setup.query('SELECT * FROM users WHERE id=?', [id]);
      const initial = await otp.begin(users[0], false);
      const trusted = await otp.verify(initial.data.challengeId, initial.token, 1, code(), true, null, false);
      assert.ok(trusted.browserToken);
      await clearCooldown(id);
      const pending = await otp.begin(users[0], false);
      const pendingCode = code();
      await setup.query(`UPDATE users SET ${update} WHERE id=?`, [id]);
      await assert.rejects(otp.verify(pending.data.challengeId, pending.token, pending.data.generation, pendingCode, false, null, false), { code: 'OTP_INVALID' });
      await assert.rejects(sessions.assertActiveSession(trusted.id, id, trusted.tokenVersion), { code: 'SESSION_INVALID' });
      if (id === 9007) await setup.query("UPDATE users SET status='ACTIVE' WHERE id=?", [id]);
      const [changedUser] = await setup.query('SELECT * FROM users WHERE id=?', [id]);
      assert.equal(await otp.authenticateTrusted(changedUser[0], trusted.browserToken, false, false), null);
    }
    await setup.query('UPDATE users SET password_changed_at=DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 91 DAY) WHERE id=9003');
    await clearCooldown(9003);
    const expired = await login(9003);
    assert.equal(expired.status, 403);
    const expiredData = await expired.json();
    assert.equal(expiredData.code, 'OTP_REQUIRED');
    const expiredVerify = await call('/api/auth/session/otp/verify', {
      cookie: cookie(expired, 'tmt_login_local'), body: otpBody(expiredData.data, code()),
    });
    assert.equal(expiredVerify.status, 403);
    assert.equal((await expiredVerify.json()).code, 'PASSWORD_CHANGE_REQUIRED');
    assert.ok(cookies(expiredVerify).some(value => value.startsWith('tmt_password_change=') && /HttpOnly/i.test(value)));
    assert.ok(!cookies(expiredVerify).some(value => value.startsWith('tmt_refresh=')));

    assert.ok(/^auth_session_test_[a-z0-9]+$/.test(process.env.DB_NAME || ''));
    assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST));
    const [beforeActivation] = await setup.query('SELECT token_version FROM users WHERE id=9001');
    const activationSession = await sessions.createSession(9001, beforeActivation[0].token_version, false);
    const script = path.join(__dirname, '..', 'scripts', 'activate-email-otp-local.js');
    const activate = () => spawnSync(process.execPath, [script, '--apply'], {
      env: { ...process.env }, encoding: 'utf8', timeout: 30000,
    });
    const firstActivation = activate();
    assert.equal(firstActivation.status, 0, 'local OTP activation failed');
    const [activated] = await setup.query(
      'SELECT u.token_version,s.revoked_at IS NOT NULL AS revoked FROM users u JOIN auth_sessions s ON s.id=? WHERE u.id=9001',
      [activationSession.id]
    );
    assert.equal(activated[0].token_version, beforeActivation[0].token_version + 1);
    assert.equal(activated[0].revoked, 1);
    const postActivationSession = await sessions.createSession(9001, activated[0].token_version, false);
    const secondActivation = activate();
    assert.equal(secondActivation.status, 0, 'repeated local OTP activation failed');
    const [unchanged] = await setup.query(
      'SELECT u.token_version,s.revoked_at IS NULL AS active FROM users u JOIN auth_sessions s ON s.id=? WHERE u.id=9001',
      [postActivationSession.id]
    );
    assert.equal(unchanged[0].token_version, activated[0].token_version);
    assert.equal(unchanged[0].active, 1);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    mail.sendMail = originalSendMail;
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
};
