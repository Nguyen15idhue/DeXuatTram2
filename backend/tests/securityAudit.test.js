const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.JWT_SECRET = 'fixture-security-audit-secret';
const audit = require('../src/modules/identity/security/securityAuditService');

test('security events enforce bounded, parameterized filters and do not expose unverified actors', async () => {
  const calls = [];
  const db = { query: async (sql, params) => {
    calls.push({ sql, params });
    return calls.length === 1 ? [[{ total: 1 }]] : [[{ id: 8, user_id: 3, actor_id: null }]];
  } };
  const result = await audit.listEvents({
    page: '2', limit: '10', action: 'otp_verify', user_id: '3', from: '2026-01-01', to: '2026-01-31',
  }, db);
  assert.deepEqual(result.pagination, { page: 2, limit: 10, total: 1, totalPages: 1 });
  assert.deepEqual(calls[1].params, ['otp_verify', 3, '2026-01-01 00:00:00', '2026-01-31 00:00:00', 10, 10]);
  assert.match(calls[1].sql, /CASE WHEN e\.action IN/);
  assert.match(calls[1].sql, /INTERVAL 90 DAY/);
  await assert.rejects(audit.listEvents({ action: 'invalid' }, db), { status: 400 });
  await assert.rejects(audit.listEvents({ from: '2026-02-30' }, db), { status: 400 });
  await assert.rejects(audit.listEvents({ from: '2026-02-01', to: '2026-01-01' }, db), { status: 400 });
  await assert.rejects(audit.listEvents({ limit: 101 }, db), { status: 400 });
});

test('disabled abuse protection is explicitly unavailable rather than a zero count', async () => {
  const db = { query: () => assert.fail('disabled metrics must not query the database') };
  assert.deepEqual(await audit.metrics(db, null), { enabled: false, mode: null, data: [] });
  const enabled = await audit.metrics({ query: async () => [[{ action: 'login', outcome: 'WOULD_BLOCK', attempts: 2 }]] }, { mode: 'observe' });
  assert.equal(enabled.mode, 'observe');
  assert.equal(enabled.data[0].outcome, 'WOULD_BLOCK');
});

test('audit writes contain only identifiers and fixed actions; storage failure is reported', async t => {
  let command;
  assert.equal(await audit.recordBestEffort({ actorId: 1, userId: 2, action: 'admin_revoke_all' }, {
    query: async value => { command = value; },
  }), true);
  assert.deepEqual(command.values, [1, 2, 'admin_revoke_all']);
  await assert.rejects(audit.recordBestEffort({ userId: 2, action: 'arbitrary' }, {}), TypeError);
  t.mock.method(console, 'error', () => {});
  assert.equal(await audit.recordBestEffort({ userId: 2, action: 'refresh_reuse' }, {
    query: async () => { throw Object.assign(new Error('database unavailable'), { code: 'TEST_DB_ERROR' }); },
  }), false);
});

test('alert reviews serialize on the event and reject stale versions without overwriting', async () => {
  const calls = [];
  let version = 0;
  const connection = {
    beginTransaction: async () => calls.push('begin'),
    commit: async () => calls.push('commit'),
    rollback: async () => calls.push('rollback'),
    release: () => calls.push('release'),
    query: async (sql, params) => {
      if (sql.includes('FROM auth_security_events')) {
        assert.match(sql, /FOR UPDATE/);
        return [[{ id: 8 }]];
      }
      if (sql.includes('SELECT state, version')) {
        return [version ? [{ state: 'ACKNOWLEDGED', version }] : []];
      }
      if (sql.includes('INSERT INTO security_alert_reviews')) {
        assert.deepEqual(params, [8, 1, 'ACKNOWLEDGED', 1]);
        version = 1;
        return [{}];
      }
      throw new Error('Unexpected query');
    },
  };
  const db = { getConnection: async () => connection };
  assert.deepEqual(await audit.reviewAlert('8', { state: 'ACKNOWLEDGED', expected_version: 0 }, 1, db),
    { state: 'ACKNOWLEDGED', version: 1 });
  assert.deepEqual(calls, ['begin', 'commit', 'release']);
  calls.length = 0;
  await assert.rejects(audit.reviewAlert('8', { state: 'RESOLVED', expected_version: 0 }, 1, db), { status: 409 });
  assert.deepEqual(calls, ['begin', 'rollback', 'release']);
  await assert.rejects(audit.reviewAlert('8', { state: 'OPEN', expected_version: 1 }, 1, db), { status: 400 });
});

test('a failed account audit is reported without undoing a successful lock', async t => {
  const users = require('../src/modules/identity/accounts/adminUser.service');
  const controller = require('../src/modules/identity/accounts/adminUser.controller');
  t.mock.method(users, 'findSecuritySnapshot', async () => ({ id: 2, role: 'CTV', status: 'ACTIVE' }));
  t.mock.method(users, 'updateStatus', async () => true);
  t.mock.method(users, 'findById', async () => ({ id: 2, status: 'LOCKED' }));
  const write = t.mock.method(audit, 'recordBestEffort', async () => false);
  let response;
  await controller.toggleLock({ params: { id: '2' }, user: { id: 1, role: 'SUPER_ADMIN' } }, {
    json: body => { response = body; },
  });
  assert.equal(response.success, true);
  assert.equal(response.data.status, 'LOCKED');
  assert.match(response.audit_warning, /không ghi được nhật ký/);
  assert.deepEqual(write.mock.calls[0].arguments[0], { actorId: 1, userId: 2, action: 'account_locked' });
});

test('successful legacy login does not wait for best-effort audit storage', async t => {
  const controller = require('../src/modules/identity/authentication/auth.controller');
  const auth = require('../src/modules/identity/authentication/auth.service');
  const protection = require('../src/modules/identity/security/authAbuse.middleware');
  const abuse = require('../src/modules/identity/security/authAbuseService');
  const sessionConfig = require('../src/modules/identity/sessions/sessionConfig');
  const otpConfig = require('../src/modules/identity/credentials/emailOtpConfig');
  t.mock.method(otpConfig, 'isEmailOtpEnabled', () => false);
  t.mock.method(sessionConfig, 'isSessionEnabled', () => false);
  t.mock.method(abuse, 'config', () => null);
  t.mock.method(abuse, 'clearPair', async () => {});
  t.mock.method(protection, 'verifyPassword', async () => ({ valid: true }));
  t.mock.method(auth, 'findByEmailOrPhone', async () => ({
    id: 2, status: 'ACTIVE', role: 'CTV', email: 'fixture@example.test', token_version: 0,
  }));
  t.mock.method(auth, 'generateLegacyToken', async () => 'fixture-token');
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const write = t.mock.method(audit, 'recordBestEffort', () => pending);
  let response;
  await controller.login({ body: { email: 'fixture', password: 'fixture' }, ip: '127.0.0.1' }, {
    json: body => { response = body; },
  });
  assert.equal(response.success, true);
  assert.deepEqual(write.mock.calls[0].arguments[0], { actorId: 2, userId: 2, action: 'login_success' });
  release(true);
});

test('security cleanup removes only bounded batches older than the retention period', async () => {
  const cleanup = require('../src/workers/securityAuditCleanupWorker');
  let statement;
  await cleanup.cleanup({ query: async sql => { statement = sql; } });
  assert.match(statement, /INTERVAL 90 DAY/);
  assert.match(statement, /LIMIT 100/);
});

test('security audit API requires SUPER_ADMIN and returns no-store responses', async t => {
  process.env.JWT_SECRET = 'fixture-security-audit-secret';
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const pool = require('../src/utils/db');
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.startsWith('SELECT id, email, role, status, token_version')) {
      const roles = { 1: 'SUPER_ADMIN', 2: 'ADMIN', 3: 'SALES' };
      return [[{ id: params[0], role: roles[params[0]], status: 'ACTIVE', token_version: 0 }]];
    }
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    if (sql.includes('FROM auth_security_events')) return [[]];
    throw new Error('Unexpected query');
  });
  const app = express();
  app.use('/audit', require('../src/modules/identity/security/securityAudit.routes'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/audit/events`;
  assert.equal((await fetch(url)).status, 401);
  for (const [id, status] of [[1, 200], [2, 403], [3, 403]]) {
    const token = jwt.sign({ id, tokenVersion: 0 }, process.env.JWT_SECRET);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const alertResponse = await fetch(url.replace('/events', '/alerts'), { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(alertResponse.status, status);
    if (id !== 1) {
      const reviewResponse = await fetch(url.replace('/events', '/alerts/1/review'), {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'RESOLVED', expected_version: 0 }),
      });
      assert.equal(reviewResponse.status, 403);
    }
  }
});
