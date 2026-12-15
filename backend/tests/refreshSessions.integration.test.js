const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const bcrypt = require('bcryptjs');
process.env.TZ = 'Asia/Ho_Chi_Minh';
const mysql = require('mysql2/promise');

async function runMigrationWithDelimiters(connection, sql) {
  const parts = sql.split(/^DELIMITER\s+(\$\$|;)\s*$/m);
  let delimiter = ';';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      delimiter = parts[i];
      continue;
    }
    let statement = parts[i].trim();
    if (!statement) continue;
    if (delimiter === '$$') {
      if (!statement.endsWith('$$')) throw new Error('Invalid migration delimiter');
      statement = statement.slice(0, -2);
    }
    await connection.query(statement);
  }
}

async function exercisePasswordAndLockFlows(setup, sessions, baseId, migrationApplied) {
  const express = require('express');
  const authService = require('../src/modules/identity/authentication/auth.service');
  const authController = require('../src/modules/identity/authentication/auth.controller');
  const adminUserService = require('../src/modules/identity/accounts/adminUser.service');
  const adminUserController = require('../src/modules/identity/accounts/adminUser.controller');
  const { requireAuth, optionalAuth, requireAdmin, requireUserAccountManager } = require('../src/middlewares/auth');
  const { signAccessToken } = require('../src/modules/identity/sessions/accessTokens');
  const password = randomBytes(16).toString('hex');
  const hash = await bcrypt.hash(password, 4);
  const ids = [baseId, baseId + 1, baseId + 2, baseId + 3, baseId + 4];
  for (const [index, id] of ids.entries()) {
    await setup.query(
      'INSERT INTO users (id, full_name, email, phone, password, role, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, `User ${id}`, `auth-test-${id}@example.test`, `090000${id}`, hash, index === 0 ? 'SUPER_ADMIN' : 'CTV', 'ACTIVE']
    );
  }
  await setup.query(
    "INSERT INTO users (id, full_name, email, phone, password, role, status) VALUES (?, ?, ?, ?, ?, 'CTV', 'LOCKED')",
    [baseId + 5, 'Previously locked', `auth-test-${baseId + 5}@example.test`, `090000${baseId + 5}`, hash]
  );
  const app = express();
  app.use(express.json());
  app.put('/api/auth/profile', requireAuth, authController.updateProfile);
  app.patch('/api/admin/users/:id/lock', requireAuth, requireAdmin, adminUserController.toggleLock);
  app.patch('/api/admin/users/:id/password', requireAuth, requireUserAccountManager, adminUserController.changePassword);
  app.put('/api/admin/users/:id', requireAuth, requireUserAccountManager, adminUserController.update);
  app.get('/protected', requireAuth, (req, res) => res.json({ success: true }));
  app.get('/optional', optionalAuth, (req, res) => res.json({ role: req.user?.role || 'guest' }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const tokenFor = id => authService.generateToken(id, `auth-test-${id}@example.test`, id === baseId ? 'SUPER_ADMIN' : 'CTV', 0);
    const call = (url, token, method = 'GET', body) => fetch(origin + url, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const actorToken = tokenFor(baseId);
    assert.equal((await call(`/api/admin/users/${baseId + 5}/lock`, actorToken, 'PATCH')).status, 200);
    assert.equal((await call('/protected', tokenFor(baseId + 5))).status, 401);
    const guest = await fetch(origin + '/optional');
    assert.equal((await guest.json()).role, 'guest');
    const avatarToken = authService.generateToken(baseId + 5, `auth-test-${baseId + 5}@example.test`, 'CTV', 1);
    assert.equal((await call('/api/auth/profile', avatarToken, 'PUT', {
      current_password: password, new_password: randomBytes(16).toString('hex'), avatar: { id: 123 },
    })).status, 200);
    const [avatarRows] = await setup.query("SELECT JSON_EXTRACT(custom_data, '$.avatar.id') AS avatar_id FROM users WHERE id = ?", [baseId + 5]);
    assert.equal(Number(avatarRows[0].avatar_id), 123);
    const targetToken = tokenFor(baseId + 1);
    const targetSession = await sessions.createSession(baseId + 1, 0, false);
    const targetAccess = signAccessToken({ userId: baseId + 1, sessionId: targetSession.id, tokenVersion: 0 }, process.env.ACCESS_TOKEN_SECRET);
    assert.equal((await call(`/api/admin/users/${baseId + 1}/lock`, actorToken, 'PATCH')).status, 200);
    assert.equal((await call(`/api/admin/users/${baseId + 1}/lock`, actorToken, 'PATCH')).status, 200);
    assert.equal((await call('/protected', targetToken)).status, 401);
    assert.equal((await call('/optional', targetToken)).status, 401);
    assert.equal((await call('/protected', targetAccess)).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(targetSession.token, false), { code: 'SESSION_INVALID' });
    const [locked] = await setup.query('SELECT token_version FROM users WHERE id = ?', [baseId + 1]);
    assert.equal(locked[0].token_version, 2);

    const profileToken = tokenFor(baseId + 2);
    const profileSession = await sessions.createSession(baseId + 2, 0, false);
    assert.equal((await call('/api/auth/profile', profileToken, 'PUT', {
      current_password: password, new_password: password,
    })).status, 400);
    const nextPassword = randomBytes(16).toString('hex');
    const profileResponses = await Promise.all([
      call('/api/auth/profile', profileToken, 'PUT', { current_password: password, new_password: nextPassword, avatar: { id: 123 } }),
      call('/api/auth/profile', profileToken, 'PUT', { current_password: password, new_password: randomBytes(16).toString('hex') }),
    ]);
    assert.equal(profileResponses.filter(response => response.status === 200).length, 1);
    assert.ok(profileResponses.some(response => response.status === 409 || response.status === 401));
    assert.equal((await call('/protected', profileToken)).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(profileSession.token, false), { code: 'SESSION_INVALID' });
    const [profile] = await setup.query('SELECT token_version FROM users WHERE id = ?', [baseId + 2]);
    assert.equal(profile[0].token_version, 1);

    assert.equal((await call(`/api/admin/users/${baseId}/password`, actorToken, 'PATCH', {
      old_password: password, password,
    })).status, 400);
    assert.equal((await call(`/api/admin/users/${baseId}`, actorToken, 'PUT', {
      full_name: 'Admin', email: `auth-test-${baseId}@example.test`, password: nextPassword,
    })).status, 400);
    const resetSession = await sessions.createSession(baseId + 3, 0, false);
    assert.equal((await call(`/api/admin/users/${baseId + 3}/password`, actorToken, 'PATCH', { password: nextPassword })).status, 200);
    assert.equal((await call('/protected', tokenFor(baseId + 3))).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(resetSession.token, false), { code: 'SESSION_INVALID' });

    const snapshot = await adminUserService.findSecuritySnapshot(baseId + 3);
    assert.equal(await adminUserService.updateStatus(baseId + 3, 'LOCKED', snapshot), true);
    assert.equal(await adminUserService.updatePassword(baseId + 3, hash, snapshot), false);
    const [after] = await setup.query('SELECT token_version, status FROM users WHERE id = ?', [baseId + 3]);
    assert.equal(after[0].token_version, 2);
    assert.equal(after[0].status, 'LOCKED');

    const fullId = baseId + 4;
    const fullBody = { full_name: 'Edited', email: `auth-test-${fullId}@example.test`, role: 'CTV', status: 'LOCKED' };
    const fullSession = await sessions.createSession(fullId, 0, false);
    assert.equal((await call(`/api/admin/users/${fullId}`, actorToken, 'PUT', fullBody)).status, 200);
    assert.equal((await call(`/api/admin/users/${fullId}/lock`, actorToken, 'PATCH')).status, 200);
    assert.equal((await call('/protected', tokenFor(fullId))).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(fullSession.token, false), { code: 'SESSION_INVALID' });
    const resetToken = authService.generateToken(fullId, fullBody.email, 'CTV', 2);
    assert.equal((await call(`/api/admin/users/${fullId}`, actorToken, 'PUT', {
      ...fullBody, status: 'ACTIVE', password: nextPassword,
    })).status, 200);
    assert.equal((await call('/protected', resetToken)).status, 401);
    const [fullUpdated] = await setup.query('SELECT token_version FROM users WHERE id = ?', [fullId]);
    assert.equal(fullUpdated[0].token_version, 3);

    const actorSession = await sessions.createSession(baseId, 0, false);
    assert.equal((await call(`/api/admin/users/${baseId}/password`, actorToken, 'PATCH', {
      old_password: password, password: nextPassword,
    })).status, 200);
    assert.equal((await call('/protected', actorToken)).status, 401);
    await assert.rejects(sessions.rotateRefreshToken(actorSession.token, false), { code: 'SESSION_INVALID' });

    const created = await authService.createUser(`Registered ${baseId}`, `registered-${baseId}@example.test`, '', password);
    const [newUsers] = await setup.query(
      `SELECT password, token_version${migrationApplied ? ', password_changed_at IS NOT NULL AS stamped' : ''} FROM users WHERE id = ?`,
      [created.id]
    );
    assert.equal(await bcrypt.compare(password, newUsers[0].password), true);
    assert.equal(newUsers[0].token_version, 0);
    if (migrationApplied) assert.equal(newUsers[0].stamped, 1);

    const dynamicEngine = require('../src/modules/dynamic-data/services/dynamicEngineService');
    const originalCompute = dynamicEngine.computePostFormulas;
    try {
      dynamicEngine.computePostFormulas = async () => ({});
      const { runImportRows } = require('../src/modules/dynamic-data/services/excelImportRunner');
      const imported = await runImportRows({
        jobId: 'auth-test', entity: 'users', params: {},
        rows: [{ rowNumber: 1, fixedData: { full_name: 'Imported', email: `imported-${baseId}@example.test`, password }, dynamicData: {} }],
        user: { id: baseId, role: 'SUPER_ADMIN' },
      });
      assert.equal(imported.imported, 1);
      assert.equal(imported.failed, 0);
      const [importedRows] = await setup.query(
        `SELECT password, token_version${migrationApplied ? ', password_changed_at IS NOT NULL AS stamped' : ''} FROM users WHERE id = ?`,
        [imported.successIds[0]]
      );
      assert.equal(await bcrypt.compare(password, importedRows[0].password), true);
      assert.equal(importedRows[0].token_version, 0);
      if (migrationApplied) assert.equal(importedRows[0].stamped, 1);
    } finally {
      dynamicEngine.computePostFormulas = originalCompute;
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function exercisePolicyRoutes(setup, sessions) {
  const express = require('express');
  const { createSessionRoutes } = require('../src/modules/identity/sessions/session.routes');
  const { signAccessToken } = require('../src/modules/identity/sessions/accessTokens');
  const { requireAuth, optionalAuth, restrictLeadPortal } = require('../src/middlewares/auth');
  const { sessionLoginLimiter } = require('../src/middlewares/rateLimits');
  const { generateToken, generateLegacyToken } = require('../src/modules/identity/authentication/auth.service');
  const { getLegacyTransition, startLocalLegacyTransition, initializeSessionPolicy } = require('../src/modules/identity/sessions/legacyTransition');
  const passwordChanges = require('../src/modules/identity/credentials/passwordChangeService');
  const origin = 'http://localhost:5174';
  const password = randomBytes(16).toString('hex');
  const passwordHash = await bcrypt.hash(password, 4);
  const previousLocalFlag = process.env.AUTH_SESSION_LOCAL_TEST;
  const previousSessionFlag = process.env.AUTH_SESSION_ENABLED;
  process.env.AUTH_SESSION_LOCAL_TEST = 'true';
  await setup.query("INSERT INTO users (id, full_name, email, phone, password, role, status) VALUES (40, 'Policy test', 'policy@example.test', '0900000040', ?, 'CTV', 'ACTIVE')", [passwordHash]);
  await setup.query('UPDATE auth_security_policy SET password_policy_enabled_at = UTC_TIMESTAMP(3) WHERE id = 1');
  await setup.query('UPDATE users SET password_changed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 89 DAY) WHERE id = 40');
  const session = await sessions.createSession(40, 0, true, true);
  const access = signAccessToken({ userId: 40, sessionId: session.id, tokenVersion: 0 }, process.env.ACCESS_TOKEN_SECRET);
  const legacy = generateToken(40, 'policy@example.test', 'CTV', 0);
  sessionLoginLimiter.resetKey('127.0.0.1');
  const app = express();
  app.use(express.json(), restrictLeadPortal);
  app.post('/legacy-login', require('../src/modules/identity/authentication/auth.controller').login);
  app.post('/legacy-register', require('../src/modules/identity/authentication/auth.controller').register);
  app.use('/api/auth/session', createSessionRoutes({
    origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true, enforcePasswordPolicy: true,
  }));
  app.use('/secure-session', createSessionRoutes({
    origin: 'https://app.example.test', secret: process.env.ACCESS_TOKEN_SECRET, enforcePasswordPolicy: true,
  }));
  app.get('/protected', requireAuth, (req, res) => res.json({ success: true }));
  app.get('/optional', optionalAuth, (req, res) => res.json({ role: req.user?.role || 'guest' }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (url, body, cookie, requestOrigin = origin) => fetch(base + url, {
      method: 'POST',
      headers: { Origin: requestOrigin, 'X-TMT-Session': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    const get = (url, token) => fetch(base + url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const login = () => post('/api/auth/session/login', { email: 'policy@example.test', password });
    assert.equal((await get('/protected', access)).status, 200);
    assert.equal((await get('/protected', legacy)).status, 200);
    assert.deepEqual(await getLegacyTransition(), { cutoff: null, expired: false });
    process.env.AUTH_SESSION_LOCAL_TEST = 'false';
    await assert.rejects(startLocalLegacyTransition(), /chỉ dùng trong chế độ local/);
    process.env.AUTH_SESSION_LOCAL_TEST = 'true';
    const starts = await Promise.all([startLocalLegacyTransition(), startLocalLegacyTransition()]);
    assert.equal(starts[0].cutoff, starts[1].cutoff);
    const [remaining] = await setup.query(
      'SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3), legacy_token_cutoff_at) AS seconds FROM auth_security_policy WHERE id = 1'
    );
    assert.ok(remaining[0].seconds >= 30 * 24 * 60 * 60 - 2 && remaining[0].seconds <= 30 * 24 * 60 * 60);
    process.env.AUTH_SESSION_LOCAL_TEST = 'false';
    process.env.AUTH_SESSION_ENABLED = 'true';
    await Promise.all([initializeSessionPolicy(), initializeSessionPolicy()]);
    assert.equal((await getLegacyTransition()).cutoff, starts[0].cutoff);
    await setup.query('UPDATE auth_security_policy SET legacy_token_cutoff_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 HOUR) WHERE id = 1');
    const capped = require('jsonwebtoken').verify(await generateLegacyToken(40, 'policy@example.test', 'CTV', 0, true), process.env.JWT_SECRET);
    assert.ok(capped.exp - capped.iat <= 3600 && capped.exp - capped.iat >= 3598);
    const legacyLogin = await post('/legacy-login', { email: 'policy@example.test', password, remember: true });
    assert.equal(legacyLogin.status, 200);
    const issuedClaims = require('jsonwebtoken').verify((await legacyLogin.json()).data.token, process.env.JWT_SECRET);
    assert.ok(issuedClaims.exp - issuedClaims.iat <= 3600);
    assert.equal((await post('/legacy-register', { email: 'legacy-registration@example.test' })).status, 403);
    const [notRegistered] = await setup.query("SELECT id FROM users WHERE email = 'legacy-registration@example.test'");
    assert.equal(notRegistered.length, 0);
    const secureLogin = await post('/secure-session/login', { email: 'policy@example.test', password }, undefined, 'https://app.example.test');
    assert.equal(secureLogin.status, 200);
    assert.match(secureLogin.headers.get('set-cookie'), /;\s*Secure(?:;|$)/i);
    assert.equal((await get('/protected', legacy)).status, 200);
    await setup.query('UPDATE auth_security_policy SET legacy_token_cutoff_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = 1');
    const expiredTransition = await getLegacyTransition();
    assert.equal(expiredTransition.expired, true);
    await initializeSessionPolicy();
    assert.equal((await getLegacyTransition()).cutoff, expiredTransition.cutoff);
    await assert.rejects(generateLegacyToken(40, 'policy@example.test', 'CTV'), { code: 'LEGACY_AUTH_DISABLED' });
    assert.equal((await post('/legacy-login', { email: 'policy@example.test', password })).status, 403);
    assert.equal((await get('/protected', legacy)).status, 401);
    assert.equal((await get('/optional', legacy)).status, 401);
    assert.equal((await get('/protected', access)).status, 200);
    assert.equal((await (await get('/optional')).json()).role, 'guest');
    await setup.query('UPDATE auth_security_policy SET legacy_token_cutoff_at = NULL, password_policy_enabled_at = NULL WHERE id = 1');
    await Promise.all([initializeSessionPolicy(), initializeSessionPolicy()]);
    const [initialized] = await setup.query(
      'SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3), legacy_token_cutoff_at) AS seconds, password_policy_enabled_at IS NOT NULL AS enabled FROM auth_security_policy WHERE id = 1'
    );
    assert.equal(initialized[0].enabled, 1);
    assert.ok(initialized[0].seconds >= 30 * 24 * 60 * 60 - 2 && initialized[0].seconds <= 30 * 24 * 60 * 60);
    await setup.query('UPDATE users SET password_changed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY) WHERE id = 40');
    for (const token of [access, legacy]) {
      const denied = await get('/protected', token);
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).code, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal((await get('/optional', token)).status, 403);
    }
    assert.equal((await (await get('/optional')).json()).role, 'guest');
    const refresh = await post('/api/auth/session/refresh', { sessionId: session.id }, `tmt_refresh=${session.token}`);
    assert.equal(refresh.status, 403);
    assert.equal((await refresh.json()).code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal(refresh.headers.get('set-cookie'), null);
    await assert.rejects(sessions.recordActivity(session.token, session.id, 40, 0, true), { code: 'PASSWORD_CHANGE_REQUIRED' });
    await assert.rejects(sessions.createSession(40, 0, false, true), { code: 'PASSWORD_CHANGE_REQUIRED' });

    const response = await login();
    assert.equal(response.status, 403);
    const challengeData = await response.json();
    assert.equal(challengeData.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal(challengeData.data.accessToken, undefined);
    const cookieHeader = response.headers.get('set-cookie');
    assert.match(cookieHeader, /tmt_password_change=/);
    assert.match(cookieHeader, /HttpOnly/i);
    assert.match(cookieHeader, /SameSite=Strict/i);
    const cookie = cookieHeader.split(';')[0];
    const challengeId = challengeData.data.challengeId;
    const change = (newPassword, id = challengeId, requestOrigin = origin) =>
      post('/api/auth/session/change-expired-password', { challengeId: id, new_password: newPassword }, cookie, requestOrigin);
    assert.equal((await change(password)).status, 400);
    assert.equal((await change('short')).status, 400);
    const wrong = await change('replacement-password', '0'.repeat(32));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    assert.equal((await change('replacement-password', challengeId, 'https://other.example.test')).status, 403);
    const nextPassword = randomBytes(16).toString('hex');
    const changes = await Promise.all([change(nextPassword), change(nextPassword)]);
    assert.deepEqual(changes.map(item => item.status).sort(), [200, 401]);
    assert.equal((await get('/protected', access)).status, 401);
    assert.equal((await get('/protected', legacy)).status, 401);
    const [changed] = await setup.query('SELECT token_version, password_changed_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) AS recent FROM users WHERE id = 40');
    assert.equal(changed[0].token_version, 1);
    assert.equal(changed[0].recent, 1);
    assert.equal((await post('/api/auth/session/login', { email: 'policy@example.test', password: nextPassword })).status, 200);

    await setup.query('UPDATE users SET password_changed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY) WHERE id = 40');
    sessionLoginLimiter.resetKey('127.0.0.1');
    const second = await post('/api/auth/session/login', { email: 'policy@example.test', password: nextPassword });
    const secondCookie = second.headers.get('set-cookie').split(';')[0];
    const secondId = (await second.json()).data.challengeId;
    await setup.query('UPDATE auth_password_change_challenges SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = ?', [secondId]);
    assert.equal((await post('/api/auth/session/change-expired-password', { challengeId: secondId, new_password: 'another-password' }, secondCookie)).status, 401);
    assert.ok(await passwordChanges.deleteExpiredChallenges(100) >= 1);
    sessionLoginLimiter.resetKey('127.0.0.1');
    const third = await post('/api/auth/session/login', { email: 'policy@example.test', password: nextPassword });
    const thirdCookie = third.headers.get('set-cookie').split(';')[0];
    const thirdId = (await third.json()).data.challengeId;
    await setup.query('UPDATE users SET password = ? WHERE id = 40', [await bcrypt.hash(randomBytes(16).toString('hex'), 4)]);
    assert.equal((await post('/api/auth/session/change-expired-password', { challengeId: thirdId, new_password: 'another-password' }, thirdCookie)).status, 401);

    const portal = await sessions.createSession(2, 0, false, true);
    const portalAccess = signAccessToken({ userId: 2, sessionId: portal.id, tokenVersion: 0 }, process.env.ACCESS_TOKEN_SECRET);
    await setup.query('UPDATE users SET password_changed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY) WHERE id = 2');
    const portalLogout = await fetch(base + '/api/auth/session/logout', {
      method: 'POST',
      headers: { Origin: origin, 'X-TMT-Session': '1', 'Content-Type': 'application/json',
        Cookie: `tmt_refresh=${portal.token}`, Authorization: `Bearer ${portalAccess}` },
      body: JSON.stringify({ sessionId: portal.id }),
    });
    assert.equal(portalLogout.status, 200);

    sessionLoginLimiter.resetKey('127.0.0.1');
    const registerBody = { full_name: 'Registered User', email: 'register@example.test', phone: '0900000041', password: 'valid-password' };
    const registered = await post('/api/auth/session/register', registerBody);
    assert.equal(registered.status, 201);
    const registeredData = (await registered.json()).data;
    assert.equal((await get('/protected', registeredData.accessToken)).status, 200);
    assert.equal((await post('/api/auth/session/register', registerBody)).status, 400);
    const [registeredUsers] = await setup.query('SELECT id, password_changed_at IS NOT NULL AS stamped FROM users WHERE email = ?', [registerBody.email]);
    assert.equal(registeredUsers.length, 1);
    assert.equal(registeredUsers[0].stamped, 1);
    sessionLoginLimiter.resetKey('127.0.0.1');
    const simultaneous = await Promise.all([
      post('/api/auth/session/register', { ...registerBody, email: 'concurrent@example.test' }),
      post('/api/auth/session/register', { ...registerBody, email: 'concurrent@example.test' }),
    ]);
    assert.deepEqual(simultaneous.map(item => item.status).sort(), [201, 400].sort());

    await setup.query("CREATE TRIGGER auth_test_fail_session BEFORE INSERT ON auth_sessions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'auth test failure'");
    try {
      const failed = await post('/api/auth/session/register', { ...registerBody, email: 'rollback@example.test' });
      assert.equal(failed.status, 500);
      const [rolledBack] = await setup.query("SELECT id FROM users WHERE email = 'rollback@example.test'");
      assert.equal(rolledBack.length, 0);
    } finally {
      await setup.query('DROP TRIGGER auth_test_fail_session');
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (previousLocalFlag === undefined) delete process.env.AUTH_SESSION_LOCAL_TEST;
    else process.env.AUTH_SESSION_LOCAL_TEST = previousLocalFlag;
    if (previousSessionFlag === undefined) delete process.env.AUTH_SESSION_ENABLED;
    else process.env.AUTH_SESSION_ENABLED = previousSessionFlag;
  }
}

async function exerciseLocalApp(setup) {
  const fixtureDirectory = fs.mkdtempSync(path.join(__dirname, '..', 'storage', 'uploads', 'auth-session-test-'));
  const imagePath = path.join(fixtureDirectory, 'image.png');
  const pdfPath = path.join(fixtureDirectory, 'document.pdf');
  const helpRoot = path.join(__dirname, '..', 'storage', 'uploads', 'help-images');
  const helpRootExisted = fs.existsSync(helpRoot);
  fs.mkdirSync(helpRoot, { recursive: true });
  const helpDirectory = fs.mkdtempSync(path.join(helpRoot, 'auth-session-test-'));
  const helpImagePath = path.join(helpDirectory, 'guide.png');
  try {
    await runLocalAppFileTest(setup, fixtureDirectory, imagePath, pdfPath, helpImagePath);
  } finally {
    if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
    if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath);
    fs.rmdirSync(fixtureDirectory);
    if (fs.existsSync(helpImagePath)) fs.unlinkSync(helpImagePath);
    fs.rmdirSync(helpDirectory);
    if (!helpRootExisted && fs.readdirSync(helpRoot).length === 0) fs.rmdirSync(helpRoot);
  }
}

async function runLocalAppFileTest(setup, fixtureDirectory, imagePath, pdfPath, helpImagePath) {
  const { PDFDocument } = require('pdf-lib');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const pdfDocument = await PDFDocument.create();
  for (let page = 1; page <= 3; page++) {
    pdfDocument.addPage([300, 400]).drawText(`Session fixture page ${page}`, { x: 20, y: 200, size: 12 });
  }
  await pdfDocument.attach(randomBytes(100000), 'fixture.bin');
  const pdf = Buffer.from(await pdfDocument.save());
  assert.ok(pdf.length > 65536);
  const password = randomBytes(16).toString('hex');
  const hashedPassword = await bcrypt.hash(password, 4);
  fs.writeFileSync(imagePath, png);
  fs.writeFileSync(pdfPath, pdf);
  fs.writeFileSync(helpImagePath, png);
  await setup.query(`CREATE TABLE files (
    id INT PRIMARY KEY AUTO_INCREMENT, original_name VARCHAR(255), storage_key VARCHAR(255), mime_type VARCHAR(100),
    size INT, checksum VARCHAR(255), uploaded_by INT, submitter_ip VARCHAR(100), status VARCHAR(16)
  )`);
  await setup.query(`CREATE TABLE proposal_document_recoveries (
    proposal_id INT, document_id INT, status VARCHAR(20), base_file_id INT,
    preview_file_id INT, uploaded_pdf_file_id INT
  )`);
  await setup.query("CREATE TABLE help_articles (videos JSON, roles JSON, status VARCHAR(20), content_json JSON, images JSON)");
  await setup.query(`CREATE TABLE proposal_chairman_files (proposal_id INT, file_id INT);
    CREATE TABLE proposal_report_documents (id INT, proposal_id INT, is_current INT, source_file_id INT, pdf_file_id INT, signing_file_id INT, signed_file_id INT);
    CREATE TABLE charging_stations (id INT, contract_file_id INT, acceptance_file_id INT);
    CREATE TABLE charging_station_contract_files (charging_station_id INT, file_id INT);
    CREATE TABLE charging_station_invoices (charging_station_id INT, evidence_file_id INT);
    CREATE TABLE charging_station_images (charging_station_id INT, file_id INT);
    CREATE TABLE charging_station_deployments (id INT, charging_station_id INT, acceptance_file_id INT);
    CREATE TABLE charging_station_acceptance_documents (id INT, deployment_id INT, file_id INT);
    CREATE TABLE charging_station_acceptance_images (acceptance_document_id INT, file_id INT);
    CREATE TABLE station_proposals (id INT, user_id INT, signed_file_id INT, status VARCHAR(50), review_level INT, custom_data JSON);
    CREATE TABLE stations (custom_data JSON)`);
  await setup.query(
    "INSERT INTO users (id, full_name, email, password, role, status) VALUES (60, 'File test', 'file-test@example.test', ?, 'SUPER_ADMIN', 'ACTIVE'), (61, 'Owner test', 'file-owner@example.test', ?, 'CTV', 'ACTIVE'), (62, 'Other test', 'file-other@example.test', ?, 'CTV', 'ACTIVE')",
    [hashedPassword, hashedPassword, hashedPassword]
  );
  const folder = path.basename(fixtureDirectory);
  await setup.query(
    "INSERT INTO files (id, original_name, storage_key, mime_type, size, uploaded_by, status) VALUES (1, 'image.png', ?, 'image/png', ?, 61, 'active'), (2, 'document.pdf', ?, 'application/pdf', ?, 61, 'active'), (3, 'guide.png', ?, 'image/png', ?, 60, 'active')",
    [`${folder}/image.png`, png.length, `${folder}/document.pdf`, pdf.length, `help-images/${path.basename(path.dirname(helpImagePath))}/guide.png`, png.length]
  );
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const browserTest = process.env.RUN_AUTH_MEDIA_BROWSER_TEST === '1';
  const sessionBrowserTest = process.env.RUN_AUTH_SESSION_BROWSER_TEST === '1';
  let frontendPort;
  if (browserTest || sessionBrowserTest) {
    const frontendProbe = net.createServer();
    await new Promise(resolve => frontendProbe.listen(0, '127.0.0.1', resolve));
    frontendPort = frontendProbe.address().port;
    await new Promise(resolve => frontendProbe.close(resolve));
  }
  const origin = sessionBrowserTest ? `http://127.0.0.1:${frontendPort}` : 'http://localhost:5174';
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'app.js')], {
    cwd: __dirname,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_ENV: 'test', TZ: 'Asia/Ho_Chi_Minh', DB_HOST: process.env.DB_HOST, DB_PORT: process.env.DB_PORT,
      DB_USER: process.env.DB_USER, DB_PASSWORD: process.env.DB_PASSWORD, DB_NAME: process.env.DB_NAME,
      JWT_SECRET: process.env.JWT_SECRET, ACCESS_TOKEN_SECRET: process.env.ACCESS_TOKEN_SECRET,
      AUTH_SESSION_LOCAL_TEST: 'true', AUTH_SESSION_TEST_ORIGIN: origin, ENABLE_SWAGGER: 'false', PORT: String(port),
      ...(browserTest ? { CORS_ORIGINS: `http://127.0.0.1:${frontendPort}` } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let uploadedHelpImagePath;
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  try {
    let response;
    for (let attempt = 0; attempt < 450; attempt++) {
      if (child.exitCode !== null) throw new Error(`Local app exited: ${output}`);
      try {
        response = await fetch(`http://127.0.0.1:${port}/health`);
        break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (!response) throw new Error(`Local app did not start: ${output}`);
    assert.equal(response.status, 200);
    const request = (url, body) => fetch(`http://127.0.0.1:${port}${url}`, {
      method: 'POST',
      headers: { Origin: origin, 'X-TMT-Session': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal((await request('/api/auth/login', {})).status, 403);
    assert.equal((await request('/api/auth/register', {})).status, 403);
    assert.equal((await request('/api/auth/session/login', { email: 'missing@example.test', password: 'invalid' })).status, 400);
    const login = await request('/api/auth/session/login', { email: 'file-test@example.test', password });
    assert.equal(login.status, 200);
    const { accessToken, sessionId } = (await login.json()).data;
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const ownerLogin = await request('/api/auth/session/login', { email: 'file-owner@example.test', password });
    assert.equal(ownerLogin.status, 200);
    const ownerToken = (await ownerLogin.json()).data.accessToken;
    const otherLogin = await request('/api/auth/session/login', { email: 'file-other@example.test', password });
    assert.equal(otherLogin.status, 200);
    const otherToken = (await otherLogin.json()).data.accessToken;
    const getFile = (filePath, token = accessToken) => fetch(`http://127.0.0.1:${port}${filePath}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const uploadHelpImage = token => {
      const body = new FormData();
      body.append('file', new Blob([png], { type: 'image/png' }), 'guide.png');
      return fetch(`http://127.0.0.1:${port}/api/admin/help/images`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body,
      });
    };
    assert.equal((await uploadHelpImage(otherToken)).status, 403);
    const uploaded = await uploadHelpImage(accessToken);
    assert.equal(uploaded.status, 201);
    const uploadedImage = (await uploaded.json()).data;
    assert.match(uploadedImage.storage_key, /^help-images\/[0-9a-f]{48}\.png$/);
    uploadedHelpImagePath = path.join(__dirname, '..', 'storage', 'uploads', uploadedImage.storage_key);
    assert.deepEqual(fs.readFileSync(uploadedHelpImagePath), png);
    const metadata = await getFile('/api/files/2');
    assert.equal(metadata.status, 200);
    assert.equal((await metadata.json()).data.original_name, 'document.pdf');
    const image = await getFile('/api/files/1/image');
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    const preview = await getFile('/api/files/2/preview');
    assert.equal(preview.status, 200);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), pdf);
    const download = await getFile('/api/files/2/download');
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /document\.pdf/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
    assert.equal((await getFile('/api/files/2/preview', ownerToken)).status, 200);
    assert.equal((await getFile('/api/files/2', otherToken)).status, 403);
    assert.equal((await getFile('/api/files/2/preview', otherToken)).status, 403);
    assert.equal((await getFile('/api/files/2/preview', null)).status, 403);
    assert.equal((await getFile(`/api/files/2/preview?token=${encodeURIComponent(accessToken)}`, null)).status, 401);
    await setup.query("INSERT INTO help_articles (status, roles, content_json, images) VALUES ('draft', ?, ?, ?)", [
      JSON.stringify(['CTV']), JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { src: '/api/files/3/image' } }] }), JSON.stringify(['/api/files/1/image', `/api/files/${uploadedImage.id}/image`]),
    ]);
    assert.equal((await getFile('/api/files/3/image', otherToken)).status, 403);
    await setup.query("UPDATE help_articles SET status='published'");
    assert.equal((await getFile('/api/files/3/image', otherToken)).status, 200);
    assert.equal((await getFile(`/api/files/${uploadedImage.id}/image`, otherToken)).status, 200);
    assert.equal((await getFile('/api/files/3/image', null)).status, 403);
    assert.equal((await getFile('/api/files/1/image', otherToken)).status, 403);
    await setup.query('UPDATE help_articles SET roles=?', [JSON.stringify(['guest'])]);
    assert.equal((await getFile('/api/files/3/image', null)).status, 200);
    assert.equal((await getFile('/api/files/3/image', otherToken)).status, 403);
    await setup.query("UPDATE help_articles SET status='archived'");
    assert.equal((await getFile('/api/files/3/image', null)).status, 403);
    if (browserTest) await exerciseRealFileBrowser(port, frontendPort, ownerToken, otherToken);
    if (sessionBrowserTest) await exerciseRealSessionBrowser(setup, port, frontendPort, password, { png, pdf });
    const logout = await fetch(`http://127.0.0.1:${port}/api/auth/session/logout`, {
      method: 'POST',
      headers: { Origin: origin, 'X-TMT-Session': '1', 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ sessionId }),
    });
    assert.equal(logout.status, 200);
    assert.equal((await getFile('/api/files/2/preview')).status, 401);
    assert.match(output, /Auth local test server/);
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    if (uploadedHelpImagePath && fs.existsSync(uploadedHelpImagePath)) fs.unlinkSync(uploadedHelpImagePath);
  }
}

async function exerciseRealSessionBrowser(setup, apiPort, frontendPort, password, fixtures) {
  const { chromium } = require('@playwright/test');
  const frontend = path.join(__dirname, '..', '..', 'frontend');
  const cacheDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'tmt-session-vite-'));
  const serverScript = `
    import { createServer } from 'vite';
    const server = await createServer({
      cacheDir: process.env.TEST_VITE_CACHE,
      server: { host: '127.0.0.1', port: Number(process.env.TEST_VITE_PORT), strictPort: true },
    });
    await server.listen();
  `;
  const vite = spawn(process.execPath, ['--input-type=module', '-e', serverScript], {
    cwd: frontend,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      VITE_API_URL: '/api', VITE_LOCAL_SESSION_TEST: 'true',
      SESSION_LOCAL_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
      TEST_VITE_CACHE: cacheDirectory, TEST_VITE_PORT: String(frontendPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  vite.stdout.on('data', chunk => { output += chunk.toString(); });
  vite.stderr.on('data', chunk => { output += chunk.toString(); });
  let browser;
  try {
    const base = `http://127.0.0.1:${frontendPort}`;
    let ready = false;
    for (let attempt = 0; attempt < 450; attempt++) {
      if (vite.exitCode !== null || vite.signalCode !== null) throw new Error(`Vite test exited: ${output}`);
      try {
        ready = (await fetch(`${base}/login`)).ok;
        if (ready) break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (!ready) throw new Error(`Vite test did not start: ${output}`);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const fileRequests = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/files/')) {
        fileRequests.push({ url: request.url(), authorization: request.headers().authorization, range: request.headers().range });
      }
    });
    const mount = async target => {
      await target.goto(`${base}/login`);
      await target.evaluate(async () => (await import('/test/sessionAuthHarness.jsx')).mountSessionAuthHarness());
    };
    await mount(page);
    await page.getByTestId('session-user').getByText('signed out').waitFor();
    const app = page.locator('#session-test');
    await app.getByPlaceholder('email@example.com hoặc 0912345678').fill('file-owner@example.test');
    await app.locator('input[autocomplete="current-password"]').fill(password);
    await app.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.getByTestId('session-user').getByText('Owner test').waitFor();
    await app.getByRole('button', { name: 'Xem ảnh thử' }).click();
    await app.getByAltText('Ảnh thử').waitFor();
    await app.getByRole('button', { name: 'Xem PDF thử' }).click();
    await app.locator('canvas').first().waitFor({ timeout: 30000 });
    await app.getByText('Trang 1 / 3', { exact: true }).waitFor();
    await app.locator('[data-pdf-page="3"]').scrollIntoViewIfNeeded();
    await app.getByText('Trang 3 / 3', { exact: true }).waitFor();
    await app.locator('[data-pdf-page="3"] canvas').waitFor();
    assert.ok(await app.locator('[data-pdf-page="3"] canvas').evaluate(canvas => canvas.width > 0));
    assert.ok(fileRequests.filter(request => request.range && new URL(request.url).pathname === '/api/files/2/preview').length > 1);
    await app.getByRole('button', { name: 'Tải bộ tệp thử' }).click();
    await app.getByLabel('Chọn tất cả').check();
    const downloadReady = page.waitForEvent('download');
    await app.getByRole('button', { name: 'Tải xuống 2 file', exact: true }).click();
    const download = await downloadReady;
    assert.match(download.suggestedFilename(), /^tonghop_\d+\.zip$/);
    const zip = await require('jszip').loadAsync(fs.readFileSync(await download.path()));
    assert.deepEqual(Object.keys(zip.files).filter(name => !zip.files[name].dir).sort(), ['files/document.pdf', 'files/image.png']);
    assert.deepEqual(await zip.file('files/image.png').async('nodebuffer'), fixtures.png);
    assert.deepEqual(await zip.file('files/document.pdf').async('nodebuffer'), fixtures.pdf);
    await app.getByRole('button', { name: '✕', exact: true }).click();
    assert.ok(fileRequests.some(request => new URL(request.url).pathname === '/api/files/1/image'));
    assert.ok(fileRequests.some(request => new URL(request.url).pathname === '/api/files/2/preview'));
    for (const request of fileRequests) {
      assert.match(request.authorization || '', /^Bearer /);
      assert.equal(new URL(request.url).searchParams.has('token'), false);
    }
    const storage = await page.evaluate(() => JSON.stringify(localStorage));
    for (const request of fileRequests) assert.equal(storage.includes(request.authorization.slice(7)), false);
    const second = await context.newPage();
    await mount(second);
    await second.getByTestId('session-user').getByText('Owner test').waitFor();
    await page.locator('#session-test').getByRole('button', { name: 'Đăng xuất thử' }).click();
    await page.getByTestId('session-user').getByText('signed out').waitFor();
    await second.getByTestId('session-user').getByText('signed out').waitFor();

    await setup.query('UPDATE users SET password_changed_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 91 DAY) WHERE id = 62');
    const secondApp = second.locator('#session-test');
    await secondApp.getByPlaceholder('email@example.com hoặc 0912345678').fill('file-other@example.test');
    await secondApp.locator('input[autocomplete="current-password"]').fill(password);
    await secondApp.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await secondApp.getByRole('heading', { name: 'Đổi mật khẩu hết hạn' }).waitFor();
    const newPassword = randomBytes(16).toString('hex');
    await secondApp.getByLabel('Mật khẩu mới', { exact: true }).fill(newPassword);
    await secondApp.getByLabel('Xác nhận mật khẩu mới').fill(newPassword);
    await secondApp.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
    await secondApp.getByText('Đổi mật khẩu thành công. Vui lòng đăng nhập lại.').waitFor();
    await secondApp.locator('input[autocomplete="current-password"]').fill(newPassword);
    await secondApp.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await second.getByTestId('session-user').getByText('Other test').waitFor();
    await page.getByTestId('session-user').getByText('Other test').waitFor();
    const deniedImage = second.waitForResponse(response => new URL(response.url()).pathname === '/api/files/1/image');
    await secondApp.getByRole('button', { name: 'Xem ảnh thử' }).click();
    assert.equal((await deniedImage).status(), 403);
    await secondApp.getByRole('alert').filter({ hasText: 'Không tải được ảnh' }).waitFor();
    await context.close();
  } finally {
    if (browser) await browser.close();
    if (vite.exitCode === null && vite.signalCode === null) {
      const exited = new Promise(resolve => vite.once('exit', resolve));
      vite.kill();
      await exited;
    }
    fs.rmSync(cacheDirectory, { recursive: true, force: true });
  }
}

async function exerciseRealFileBrowser(apiPort, frontendPort, token, otherToken) {
  const { chromium } = require('@playwright/test');
  const frontend = path.join(__dirname, '..', '..', 'frontend');
  const vite = spawn(process.execPath, [
    path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'),
    '--host', '127.0.0.1', '--port', String(frontendPort), '--strictPort',
  ], {
    cwd: frontend,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      VITE_API_URL: `http://127.0.0.1:${apiPort}/api`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  vite.stdout.on('data', chunk => { output += chunk.toString(); });
  vite.stderr.on('data', chunk => { output += chunk.toString(); });
  let browser;
  try {
    const base = `http://127.0.0.1:${frontendPort}`;
    let ready = false;
    for (let attempt = 0; attempt < 450; attempt++) {
      if (vite.exitCode !== null || vite.signalCode !== null) throw new Error(`Vite test exited: ${output}`);
      try {
        ready = (await fetch(`${base}/login`)).ok;
        if (ready) break;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (!ready) throw new Error(`Vite test did not start: ${output}`);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.addInitScript(value => localStorage.setItem('token', value), token);
    const page = await context.newPage();
    const fileRequests = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/files/')) {
        fileRequests.push({ url: request.url(), authorization: request.headers().authorization });
      }
    });
    await page.goto(`${base}/xem-tep/2`);
    await page.locator('iframe[title="document.pdf"][src^="blob:"]').waitFor({ timeout: 30000 });
    await page.goto(`${base}/xem-tep/1`);
    await page.locator('img[src^="blob:"]').waitFor({ timeout: 30000 });
    assert.ok(fileRequests.some(request => new URL(request.url).pathname === '/api/files/2/preview'));
    assert.ok(fileRequests.some(request => new URL(request.url).pathname === '/api/files/1/download'));
    for (const request of fileRequests) {
      assert.equal(request.authorization, `Bearer ${token}`);
      assert.equal(new URL(request.url).searchParams.has('token'), false);
    }
    await context.close();
    const deniedContext = await browser.newContext();
    await deniedContext.addInitScript(value => localStorage.setItem('token', value), otherToken);
    const deniedPage = await deniedContext.newPage();
    await deniedPage.goto(`${base}/xem-tep/2`);
    await deniedPage.getByRole('alert').filter({ hasText: 'Không có quyền' }).waitFor({ timeout: 30000 });
    await deniedContext.close();
  } finally {
    if (browser) await browser.close();
    if (vite.exitCode === null && vite.signalCode === null) {
      const exited = new Promise(resolve => vite.once('exit', resolve));
      vite.kill();
      await exited;
    }
  }
}

test('refresh rotation, inactivity, replay and revocation use MySQL atomically', {
  skip: process.env.RUN_AUTH_SESSION_INTEGRATION_TESTS !== '1',
  timeout: 120000,
}, async () => {
  if (!/^auth_session_test_[a-z0-9]+$/.test(process.env.DB_NAME || '')) {
    throw new Error('A dedicated auth_session_test_* database is required');
  }
  const setup = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME, multipleStatements: true,
  });
  const pool = require('../src/utils/db');
  const sessions = require('../src/modules/identity/sessions/sessionService');
  try {
    await setup.query(`CREATE TABLE users (
      id INT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(100) UNIQUE, phone VARCHAR(20), password VARCHAR(255),
      role VARCHAR(16), status VARCHAR(16) NOT NULL, token_version INT NOT NULL DEFAULT 0,
      full_name VARCHAR(100), parent_id INT NULL, custom_data JSON NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    await setup.query("CREATE TABLE field_definitions (`key` VARCHAR(100), entity VARCHAR(100), status VARCHAR(16), type VARCHAR(20), source_type VARCHAR(20), label VARCHAR(100), source_config JSON, formula_config JSON)");
    const loginPassword = randomBytes(16).toString('hex');
    const passwordHash = await bcrypt.hash(loginPassword, 4);
    await setup.query(
      "INSERT INTO users (id, email, phone, password, role, status, token_version) VALUES (1, 'admin@example.test', '0900000001', ?, 'ADMIN', 'ACTIVE', 0), (2, 'portal@example.test', '0900000002', ?, 'MKT', 'ACTIVE', 0)",
      [passwordHash, passwordHash]
    );
    const migration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '268-auth-sessions.sql'), 'utf8');
    await setup.query(migration);
    await setup.query(migration);
    const graceMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '276-auth-refresh-grace.sql'), 'utf8');
    await setup.query(graceMigration);
    await setup.query(graceMigration);
    const deviceMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '277-auth-device-limits.sql'), 'utf8');
    await runMigrationWithDelimiters(setup, deviceMigration);
    await runMigrationWithDelimiters(setup, deviceMigration);
    await require('./deviceLimitChecks')(setup);

    const initial = await sessions.createSession(1, 0, false);
    assert.ok(Math.abs(initial.expiresAt.getTime() - Date.now() - 7 * 86400000) < 10000);
    await sessions.assertActiveSession(initial.id, 1, 0);
    await assert.rejects(sessions.assertActiveSession(initial.id, 2, 0), { code: 'SESSION_INVALID' });
    const first = await sessions.rotateRefreshToken(initial.token, false);
    assert.equal(first.expiresAt.getTime(), initial.expiresAt.getTime());
    const [normalLifetime] = await setup.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(3), expires_at) AS hours FROM auth_sessions WHERE id = ?', [initial.id]);
    assert.ok(normalLifetime[0].hours >= 167 && normalLifetime[0].hours <= 168);
    await setup.query('UPDATE auth_sessions SET expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY) WHERE id = ?', [initial.id]);
    const renewed = await sessions.rotateRefreshToken(first.token, true);
    assert.ok(Math.abs(renewed.expiresAt.getTime() - Date.now() - 7 * 86400000) < 10000);
    const [remaining] = await setup.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(3), expires_at) AS hours FROM auth_sessions WHERE id = ?', [initial.id]);
    assert.ok(remaining[0].hours >= 167 && remaining[0].hours <= 168);
    const graceRotated = await sessions.rotateRefreshToken(first.token, true);
    assert.equal(graceRotated.grace, true);
    assert.notEqual(graceRotated.token, renewed.token);
    const third = await sessions.rotateRefreshToken(renewed.token, true);
    assert.ok(Math.abs(third.expiresAt.getTime() - Date.now() - 7 * 86400000) < 10000);
    await sessions.assertActiveSession(initial.id, 1, 0);
    await assert.rejects(
      sessions.rotateRefreshToken(renewed.token, true),
      (error) => error.code === 'SESSION_INVALID' && error.diagnostic === 'refresh_token_reused'
    );

    const graceSession = await sessions.createSession(1, 0, false);
    const graceFirst = await sessions.rotateRefreshToken(graceSession.token, false);
    const graceSecond = await sessions.rotateRefreshToken(graceFirst.token, true);
    const graceRecovered = await sessions.rotateRefreshToken(graceFirst.token, true);
    assert.equal(graceRecovered.grace, true);
    assert.notEqual(graceRecovered.token, graceSecond.token);
    await assert.rejects(
      sessions.rotateRefreshToken(graceFirst.token, true),
      (error) => error.code === 'SESSION_INVALID' && error.diagnostic === 'refresh_token_reused'
    );
    await setup.query(
      'UPDATE auth_sessions SET previous_used_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 120 SECOND) WHERE id = ?',
      [graceSession.id]
    );
    await assert.rejects(
      sessions.rotateRefreshToken(graceSecond.token, true),
      (error) => error.code === 'SESSION_INVALID' && error.diagnostic === 'refresh_hash_mismatch'
    );

    process.env.REFRESH_ROTATION_GRACE_SECONDS = '0';
    const noGraceSession = await sessions.createSession(1, 0, false);
    const noGraceFirst = await sessions.rotateRefreshToken(noGraceSession.token, false);
    await sessions.rotateRefreshToken(noGraceFirst.token, true);
    await assert.rejects(
      sessions.rotateRefreshToken(noGraceFirst.token, true),
      (error) => error.code === 'SESSION_INVALID' && error.diagnostic === 'refresh_token_reused'
    );
    delete process.env.REFRESH_ROTATION_GRACE_SECONDS;

    const concurrent = await sessions.createSession(1, 0, true);
    assert.ok(Math.abs(concurrent.expiresAt.getTime() - Date.now() - 30 * 86400000) < 10000);
    const [rememberLifetime] = await setup.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(3), expires_at) AS hours FROM auth_sessions WHERE id = ?', [concurrent.id]);
    assert.ok(rememberLifetime[0].hours >= 719 && rememberLifetime[0].hours <= 720);
    const results = await Promise.allSettled([
      sessions.rotateRefreshToken(concurrent.token, true),
      sessions.rotateRefreshToken(concurrent.token, true),
    ]);
    // Cả hai tab dùng cùng cookie đều được chấp nhận: tab thứ hai đi qua grace
    // của token liền trước để tránh đăng xuất khi response đầu mất Set-Cookie.
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 2);
    const winner = results.find(result => result.status === 'fulfilled').value;
    const winnerNext = await sessions.rotateRefreshToken(winner.token, true);
    assert.notEqual(winnerNext.token, winner.token);
    await sessions.assertActiveSession(concurrent.id, 1, 0);

    const logout = await sessions.createSession(1, 0, false);
    await sessions.revokeSession(logout.id, 1);
    await assert.rejects(sessions.rotateRefreshToken(logout.token, true), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.recordActivity(logout.token, logout.id, 1, 0), { code: 'SESSION_INVALID' });

    const expired = await sessions.createSession(1, 0, false);
    await setup.query('UPDATE auth_sessions SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id = ?', [expired.id]);
    await assert.rejects(sessions.rotateRefreshToken(expired.token, true), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.assertActiveSession(expired.id, 1, 0), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.recordActivity(expired.token, expired.id, 1, 0), { code: 'SESSION_INVALID' });

    const active = await sessions.createSession(1, 0, true);
    const rotated = await sessions.rotateRefreshToken(active.token, false);
    await setup.query('UPDATE auth_sessions SET expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY) WHERE id = ?', [active.id]);
    await assert.rejects(sessions.recordActivity(rotated.token, active.id, 2, 0), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.recordActivity(rotated.token, active.id, 1, 1), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.recordActivity(rotated.token, expired.id, 1, 0), { code: 'SESSION_INVALID' });
    const activityGrace = await sessions.recordActivity(active.token, active.id, 1, 0);
    assert.equal(activityGrace.grace, true);
    assert.ok(activityGrace.token);
    assert.ok(Math.abs(activityGrace.expiresAt.getTime() - Date.now() - 30 * 86400000) < 10000);
    const activity = await sessions.recordActivity(activityGrace.token, active.id, 1, 0);
    assert.equal(activity.grace, false);
    assert.equal(activity.token, null);
    assert.ok(Math.abs(activity.expiresAt.getTime() - Date.now() - 30 * 86400000) < 10000);
    await assert.rejects(sessions.recordActivity(active.token, active.id, 1, 0), { code: 'SESSION_INVALID' });
    await sessions.assertActiveSession(active.id, 1, 0);

    const normal = await sessions.createSession(1, 0, false);
    await setup.query('UPDATE auth_sessions SET expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY) WHERE id = ?', [normal.id]);
    const normalActivity = await sessions.recordActivity(normal.token, normal.id, 1, 0);
    assert.ok(Math.abs(normalActivity.expiresAt.getTime() - Date.now() - 7 * 86400000) < 10000);

    assert.equal(await sessions.deleteExpiredSessions(100), 1);
    const [usedRows] = await setup.query('SELECT COUNT(*) AS count FROM auth_used_refresh_tokens WHERE session_id = ?', [active.id]);
    assert.equal(usedRows[0].count, 1);
    await assert.rejects(sessions.deleteExpiredSessions(0), TypeError);
    await assert.rejects(sessions.deleteExpiredSessions(1001), TypeError);

    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.ACCESS_TOKEN_SECRET = randomBytes(32).toString('hex');
    process.env.LEAD_PORTAL_USER_ID = '2';
    process.env.RATE_LIMIT_SESSION_LOGIN_MAX = '6';
    const express = require('express');
    const { signAccessToken } = require('../src/modules/identity/sessions/accessTokens');
    const { requireAuth, optionalAuth, restrictLeadPortal } = require('../src/middlewares/auth');
    const { createSessionRoutes } = require('../src/modules/identity/sessions/session.routes');
    const origin = 'http://localhost:5174';
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      assert.throws(() => createSessionRoutes({ origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true }), /Origin/);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
    const app = express();
    app.use(express.json(), restrictLeadPortal);
    app.use('/api/auth/session', createSessionRoutes({ origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true }));
    app.use('/api/admin/auth-sessions', require('../src/modules/identity/sessions/sessionAdmin.routes'));
    app.get('/api/admin/leads', requireAuth, (req, res) => res.json(req.user));
    app.get('/api/admin/reports', requireAuth, (req, res) => res.json(req.user));
    app.get('/api/proposals', optionalAuth, (req, res) => res.json({ role: req.user?.role || 'guest' }));
    const server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      await require('./sessionAdministrationChecks')(setup, sessions, base);
      const portalSession = await sessions.createSession(2, 0, false);
      const portalToken = signAccessToken({ userId: 2, sessionId: portalSession.id, tokenVersion: 0 }, process.env.ACCESS_TOKEN_SECRET);
      const adminToken = signAccessToken({ userId: 1, sessionId: normal.id, tokenVersion: 0 }, process.env.ACCESS_TOKEN_SECRET);
      const request = (url, token) => fetch(base + url, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal((await request('/api/admin/leads', portalToken)).status, 200);
      assert.equal((await request('/api/admin/reports', portalToken)).status, 403);
      assert.equal((await request('/api/admin/reports', adminToken)).status, 200);
      assert.equal((await request('/api/proposals', adminToken)).status, 200);
      await sessions.revokeSession(normal.id, 1);
      assert.equal((await request('/api/admin/reports', adminToken)).status, 401);
      assert.equal((await request('/api/proposals', adminToken)).status, 401);
      await setup.query("UPDATE users SET status = 'LOCKED' WHERE id = 2");
      assert.equal((await request('/api/admin/leads', portalToken)).status, 401);
      await setup.query("UPDATE users SET status = 'ACTIVE' WHERE id = 2");

      const post = (url, { cookie, access, body, requestOrigin = origin, header = '1' } = {}) => fetch(base + url, {
        method: 'POST',
        headers: {
          Origin: requestOrigin,
          'X-TMT-Session': header,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
          ...(access ? { Authorization: `Bearer ${access}` } : {}),
        },
        body: JSON.stringify(body || {}),
      });
      const loginBody = { email: 'admin@example.test', password: loginPassword, remember: true };
      assert.equal((await post('/api/auth/session/login', { body: loginBody, requestOrigin: 'https://other.example.test' })).status, 403);
      assert.equal((await post('/api/auth/session/login', { body: loginBody, header: '' })).status, 403);
      assert.equal((await fetch(base + '/api/auth/session/login', {
        method: 'POST', headers: { Origin: origin, 'X-TMT-Session': '1' },
      })).status, 400);
      assert.equal((await post('/api/auth/session/login', { body: { ...loginBody, password: 'wrong' } })).status, 400);
      const login = await post('/api/auth/session/login', { body: loginBody });
      assert.equal(login.status, 200);
      assert.equal(login.headers.get('cache-control'), 'no-store');
      const setCookie = login.headers.get('set-cookie');
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Strict/i);
      assert.match(setCookie, /Path=\/api\/auth\/session/i);
      const cookie = setCookie.split(';')[0];
      const deviceCookieMatch = /(?:^|,\s*)(tmt_device_local)=([^;]+)/.exec(setCookie);
      assert.ok(deviceCookieMatch);
      const deviceCookie = `${deviceCookieMatch[1]}=${deviceCookieMatch[2]}`;
      const loginData = (await login.json()).data;
      assert.equal(loginData.expiresIn, 900);
      assert.equal((await request('/api/admin/reports', loginData.accessToken)).status, 200);

      await setup.query('UPDATE auth_sessions SET expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY) WHERE id = ?', [loginData.sessionId]);
      const wrongRefresh = await post('/api/auth/session/refresh', { cookie, body: { sessionId: portalSession.id } });
      assert.equal(wrongRefresh.status, 401);
      assert.equal(wrongRefresh.headers.get('set-cookie'), null);
      assert.equal((await post('/api/auth/session/refresh', { cookie })).status, 401);
      const refresh = await post('/api/auth/session/refresh', { cookie, body: { sessionId: loginData.sessionId } });
      assert.equal(refresh.status, 200);
      let nextCookie = refresh.headers.get('set-cookie').split(';')[0];
      assert.notEqual(nextCookie, cookie);
      let refreshData = (await refresh.json()).data;
      const [extendedByRefresh] = await setup.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(3), expires_at) AS hours FROM auth_sessions WHERE id = ?', [loginData.sessionId]);
      assert.ok(extendedByRefresh[0].hours >= 719);
      const refreshAgain = await post('/api/auth/session/refresh', { cookie: nextCookie, body: { sessionId: loginData.sessionId } });
      assert.equal(refreshAgain.status, 200);
      nextCookie = refreshAgain.headers.get('set-cookie').split(';')[0];
      refreshData = (await refreshAgain.json()).data;
      assert.equal((await post('/api/auth/session/activity', { cookie, access: refreshData.accessToken })).status, 401);
      const activityResponse = await post('/api/auth/session/activity', { cookie: nextCookie, access: refreshData.accessToken });
      assert.equal(activityResponse.status, 200);
      const [extended] = await setup.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(3), expires_at) AS hours FROM auth_sessions WHERE id = ?', [loginData.sessionId]);
      assert.ok(extended[0].hours >= 719);
      const wrongSessionLogout = await post('/api/auth/session/logout', { cookie: nextCookie, body: { sessionId: portalSession.id } });
      assert.equal(wrongSessionLogout.status, 401);
      assert.match(wrongSessionLogout.headers.get('x-auth-request-id'), /^[0-9a-f-]{36}$/);
      assert.equal(wrongSessionLogout.headers.get('set-cookie'), null);
      const missingCookieLogout = await post('/api/auth/session/logout', { body: { sessionId: loginData.sessionId } });
      assert.equal(missingCookieLogout.status, 200);
      assert.match(missingCookieLogout.headers.get('set-cookie'), /tmt_refresh=;/);
      const duplicateCookieLogout = await post('/api/auth/session/logout', {
        cookie: `${nextCookie}; ${nextCookie}`, body: { sessionId: loginData.sessionId }
      });
      assert.equal(duplicateCookieLogout.status, 200);
      assert.match(duplicateCookieLogout.headers.get('set-cookie'), /tmt_refresh=;/);
      assert.equal((await post('/api/auth/session/logout', { cookie: nextCookie })).status, 401);
      assert.equal((await post('/api/auth/session/logout', { cookie: nextCookie, body: { sessionId: loginData.sessionId }, requestOrigin: 'https://other.example.test' })).status, 403);
      assert.equal((await request('/api/admin/reports', refreshData.accessToken)).status, 200);
      assert.equal((await post('/api/auth/session/logout', { cookie, body: { sessionId: loginData.sessionId } })).status, 200);
      assert.equal((await request('/api/admin/reports', refreshData.accessToken)).status, 401);
      const logoutResponse = await post('/api/auth/session/logout', { cookie: nextCookie, body: { sessionId: loginData.sessionId } });
      assert.equal(logoutResponse.status, 200);
      assert.match(logoutResponse.headers.get('set-cookie'), /tmt_refresh=;/);
      assert.equal((await request('/api/admin/reports', refreshData.accessToken)).status, 401);
      assert.equal((await post('/api/auth/session/logout', { cookie: nextCookie, body: { sessionId: loginData.sessionId } })).status, 200);

      const expiredLogin = await sessions.createSession(1, 0, false);
      const expiredCookie = `tmt_refresh=${expiredLogin.token}`;
      const expiredId = expiredLogin.id;
      await setup.query('UPDATE auth_sessions SET expires_at=DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE id=?', [expiredId]);
      const expiredLogout = await post('/api/auth/session/logout', { cookie: expiredCookie, body: { sessionId: expiredId } });
      assert.equal(expiredLogout.status, 200);
      assert.match(expiredLogout.headers.get('set-cookie'), /tmt_refresh=;/);
      const [[expiredRow]] = await setup.query('SELECT revoke_reason FROM auth_sessions WHERE id=?', [expiredId]);
      assert.equal(expiredRow.revoke_reason, 'logout');

      const portalLogin = await post('/api/auth/session/login', { body: { email: 'portal@example.test', password: loginPassword } });
      assert.equal(portalLogin.status, 200);
      const portalCookie = portalLogin.headers.get('set-cookie').split(';')[0];
      const portalLoginData = (await portalLogin.json()).data;
      const portalAccess = portalLoginData.accessToken;
      assert.equal((await post('/api/auth/session/activity', { cookie: portalCookie, access: portalAccess })).status, 200);
      assert.equal((await post('/api/auth/session/logout', { cookie: portalCookie, body: { sessionId: portalLoginData.sessionId } })).status, 200);

      const lockedLogin = await post('/api/auth/session/login', { body: loginBody, cookie: deviceCookie });
      const lockedCookie = lockedLogin.headers.get('set-cookie').split(';')[0];
      const lockedLoginData = (await lockedLogin.json()).data;
      await setup.query("UPDATE users SET status = 'LOCKED', token_version = token_version + 1 WHERE id = 1");
      assert.equal((await post('/api/auth/session/logout', { cookie: lockedCookie, body: { sessionId: lockedLoginData.sessionId } })).status, 200);
      await setup.query("UPDATE users SET status = 'ACTIVE', token_version = token_version - 1 WHERE id = 1");

      const replayLogin = await post('/api/auth/session/login', { body: loginBody, cookie: deviceCookie });
      const replayCookie = replayLogin.headers.get('set-cookie').split(';')[0];
      const replayId = (await replayLogin.json()).data.sessionId;
      const replayRotation = await post('/api/auth/session/refresh', { cookie: replayCookie, body: { sessionId: replayId } });
      const replayNext = replayRotation.headers.get('set-cookie').split(';')[0];
      assert.equal((await post('/api/auth/session/refresh', { cookie: replayCookie, body: { sessionId: portalSession.id } })).status, 401);
      assert.equal((await request('/api/admin/reports', (await replayRotation.json()).data.accessToken)).status, 200);
      const replayGrace = await post('/api/auth/session/refresh', { cookie: replayCookie, body: { sessionId: replayId } });
      assert.equal(replayGrace.status, 200);
      const replayGraceCookie = replayGrace.headers.get('set-cookie').split(';')[0];
      assert.notEqual(replayGraceCookie, replayCookie);
      assert.equal((await post('/api/auth/session/refresh', { cookie: replayCookie, body: { sessionId: replayId } })).status, 401);
      const replayAgain = await post('/api/auth/session/refresh', { cookie: replayNext, body: { sessionId: replayId } });
      assert.equal(replayAgain.status, 200);
      assert.equal((await post('/api/auth/session/login', { body: loginBody })).status, 429);
      assert.equal((await post('/api/auth/session/refresh')).status, 401);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    const changed = await sessions.createSession(1, 0, false);
    await setup.query('UPDATE users SET token_version = 1 WHERE id = 1');
    await assert.rejects(sessions.rotateRefreshToken(changed.token, true), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.createSession(1, 0, false), { code: 'SESSION_INVALID' });

    await exercisePasswordAndLockFlows(setup, sessions, 10, false);
    const policyMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '269-auth-password-policy.sql'), 'utf8');
    await runMigrationWithDelimiters(setup, policyMigration);
    await runMigrationWithDelimiters(setup, policyMigration);
    await exercisePasswordAndLockFlows(setup, sessions, 20, true);
    const { getPasswordStatus } = require('../src/modules/identity/credentials/passwordPolicy');
    assert.deepEqual(await getPasswordStatus(1), { enabled: false, expired: false });
    await setup.query('UPDATE auth_security_policy SET password_policy_enabled_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 89 DAY) WHERE id = 1');
    assert.deepEqual(await getPasswordStatus(1), { enabled: true, expired: false });
    await setup.query('UPDATE auth_security_policy SET password_policy_enabled_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY) WHERE id = 1');
    assert.deepEqual(await getPasswordStatus(1), { enabled: true, expired: true });

    const nextPasswordHash = await bcrypt.hash(randomBytes(16).toString('hex'), 4);
    await setup.query('UPDATE users SET password = ? WHERE id = 1', [nextPasswordHash]);
    const [passwordChanged] = await setup.query('SELECT token_version, password_changed_at IS NOT NULL AS stamped FROM users WHERE id = 1');
    assert.equal(passwordChanged[0].token_version, 2);
    assert.equal(passwordChanged[0].stamped, 1);
    assert.deepEqual(await getPasswordStatus(1), { enabled: true, expired: false });
    const afterPassword = await sessions.createSession(1, 2, false);
    await setup.query("UPDATE users SET status = 'LOCKED' WHERE id = 1");
    await setup.query("UPDATE users SET status = 'ACTIVE' WHERE id = 1");
    await assert.rejects(sessions.assertActiveSession(afterPassword.id, 1, 2), { code: 'SESSION_INVALID' });
    await assert.rejects(sessions.rotateRefreshToken(afterPassword.token, false), { code: 'SESSION_INVALID' });

    await setup.query("INSERT INTO users (id, email, phone, password, role, status) VALUES (3, 'new@example.test', '0900000003', ?, 'CTV', 'ACTIVE')", [passwordHash]);
    const [created] = await setup.query('SELECT password_changed_at IS NOT NULL AS stamped FROM users WHERE id = 3');
    assert.equal(created[0].stamped, 1);
    await setup.query('UPDATE users SET password = ?, token_version = token_version + 1 WHERE id = 3', [nextPasswordHash]);
    const [incremented] = await setup.query('SELECT token_version FROM users WHERE id = 3');
    assert.equal(incremented[0].token_version, 1);
    await setup.query("UPDATE users SET password = 'case-sensitive', token_version = 0 WHERE id = 3");
    await setup.query("UPDATE users SET password = 'Case-sensitive' WHERE id = 3");
    const [caseChanged] = await setup.query('SELECT token_version FROM users WHERE id = 3');
    assert.equal(caseChanged[0].token_version, 3);
    await assert.rejects(getPasswordStatus(999), { code: 'USER_NOT_FOUND' });
    const challengeMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '270-auth-password-change-challenges.sql'), 'utf8');
    await setup.query(challengeMigration);
    await setup.query(challengeMigration);
    await exercisePolicyRoutes(setup, sessions);
    await exerciseLocalApp(setup);
    await require('./emailOtpChecks')(setup, runMigrationWithDelimiters);
    await require('./passwordRecoveryChecks')(setup);
    if (process.env.RUN_PASSWORD_RECOVERY_BROWSER_TEST === '1') {
      await require('./passwordRecoveryBrowserChecks')(setup);
    }
    if (process.env.RUN_AUTH_SESSION_BROWSER_TEST === '1') {
      await require('./emailOtpBrowserChecks')(setup);
    }
    await require('./authAbuseChecks')(setup);
    const auditMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '274-security-alert-reviews.sql'), 'utf8');
    await setup.query(auditMigration);
    await setup.query(auditMigration);
    const audit = require('../src/modules/identity/security/securityAuditService');
    assert.equal(await audit.recordBestEffort({ actorId: 1, userId: 1, action: 'login_success' }), true);
    const loginEvents = await audit.listEvents({ action: 'login_success', user_id: 1, limit: 100 });
    assert.ok(loginEvents.data.some(row => row.actor_id === 1));
    const [insertedAlert] = await setup.query(
      "INSERT INTO auth_security_events(actor_id,user_id,action,outcome,created_at) VALUES(NULL,1,'refresh_reuse','SUCCESS',UTC_TIMESTAMP(3))"
    );
    const alertId = insertedAlert.insertId;
    const alerts = await audit.listAlerts({ status: 'OPEN', page: 1, limit: 100 });
    assert.ok(alerts.data.some(row => row.id === alertId && row.version === 0));
    const reviews = await Promise.allSettled([
      audit.reviewAlert(alertId, { state: 'ACKNOWLEDGED', expected_version: 0 }, 1),
      audit.reviewAlert(alertId, { state: 'RESOLVED', expected_version: 0 }, 1),
    ]);
    assert.equal(reviews.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(reviews.filter(item => item.status === 'rejected' && item.reason.status === 409).length, 1);
    const [reviewRows] = await setup.query('SELECT actor_id, version FROM security_alert_reviews WHERE event_id=?', [alertId]);
    assert.equal(reviewRows.length, 1);
    assert.equal(reviewRows[0].actor_id, 1);
    assert.equal(reviewRows[0].version, 1);
    await setup.query('DELETE FROM auth_security_events WHERE id=?', [alertId]);
    const [remainingReviews] = await setup.query('SELECT id FROM security_alert_reviews WHERE event_id=?', [alertId]);
    assert.equal(remainingReviews.length, 0);
  } finally {
    await require('../src/modules/identity/security/securityAuditService').close();
    await pool.end();
    await setup.end();
  }
});
