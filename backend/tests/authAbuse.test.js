const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getAuthAbuseConfig, normalizeIp, normalizeIdentifier } = require('../src/modules/identity/security/authAbuseConfig');
const { createAuthAbuseService, AuthAbuseError, respond } = require('../src/modules/identity/security/authAbuseService');
const { actionFor } = require('../src/modules/identity/security/authAbuse.middleware');

test('abuse protection is opt-in and rejects invalid or reused secrets and proxy hop counts', () => {
  assert.equal(getAuthAbuseConfig({}), null);
  const env = { AUTH_ABUSE_MODE: 'enforce', AUTH_ABUSE_HMAC_SECRET: 'a'.repeat(64), AUTH_TRUST_PROXY: '["127.0.0.1/32","::1/128"]' };
  assert.equal(getAuthAbuseConfig(env).trustProxy.length, 2);
  for (const change of [
    { AUTH_ABUSE_MODE: 'off' }, { AUTH_ABUSE_HMAC_SECRET: 'bad' }, { JWT_SECRET: env.AUTH_ABUSE_HMAC_SECRET },
    { OTP_HMAC_SECRET: env.AUTH_ABUSE_HMAC_SECRET.toUpperCase() },
    { AUTH_TRUST_PROXY: 'true' }, { AUTH_TRUST_PROXY: '2' }, { AUTH_TRUST_PROXY: '["0.0.0.0/99"]' },
    { AUTH_TRUST_PROXY: '["invalid"]' }, { AUTH_TRUST_PROXY: '["127.0.0.1/"]' }, { AUTH_TRUST_PROXY: '["0.0.0.0/0"]' },
  ]) assert.throws(() => getAuthAbuseConfig({ ...env, ...change }));
  assert.throws(() => getAuthAbuseConfig({ ...env, AUTH_TRUST_PROXY: undefined, NODE_ENV: 'production' }));
  assert.throws(() => getAuthAbuseConfig({ ...env, AUTH_TRUST_PROXY: '', NODE_ENV: 'production' }));
});

test('IPv4 aliases and IPv6 subnet rotations cannot create independent IP budgets', () => {
  assert.equal(normalizeIp('::ffff:192.0.2.1'), normalizeIp('192.0.2.1'));
  assert.equal(normalizeIp('0:0:0:0:0:ffff:c000:201'), normalizeIp('192.0.2.1'));
  assert.equal(normalizeIp('2001:db8:abcd:1::1'), normalizeIp('2001:0db8:abcd:ff::a'));
  assert.notEqual(normalizeIp('2001:db8:abcd:100::1'), normalizeIp('2001:db8:abcd:1::1'));
  for (const value of ['1.2.3.4:1234', 'fake', '', undefined]) assert.throws(() => normalizeIp(value));
  assert.equal(normalizeIdentifier(' +84 (912) 345-678 '), normalizeIdentifier('0912345678'));
  assert.equal(normalizeIdentifier('912345678'), normalizeIdentifier('0912345678'));
  assert.equal(normalizeIdentifier(' User+tag@Example.TEST '), 'user+tag@example.test');
  assert.notEqual(normalizeIdentifier('user+tag@example.test'), normalizeIdentifier('user@example.test'));
});

test('endpoint budgets share login aliases but keep maintenance and cancellation separate', () => {
  assert.deepEqual(actionFor('/LOGIN/'), actionFor('/session/login'));
  assert.deepEqual(actionFor('/register'), actionFor('/SESSION/REGISTER/'));
  assert.notEqual(actionFor('/session/logout')[0], actionFor('/session/login')[0]);
  assert.notEqual(actionFor('/session/otp/cancel')[0], actionFor('/session/otp/verify')[0]);
  assert.notEqual(actionFor('/session/activity')[0], actionFor('/session/refresh')[0]);
  assert.deepEqual(actionFor('/session/recovery/request'), actionFor('/session/recovery/resend'));
  assert.deepEqual(actionFor('/session/recovery/verify'), actionFor('/session/recovery/confirm'));
  assert.notEqual(actionFor('/session/recovery/request')[0], actionFor('/session/recovery/verify')[0]);
  assert.equal(actionFor('/session/random-id')[0], actionFor('/unknown')[0]);
});

test('disabled protection does not touch storage; unavailable storage fails closed', async () => {
  let called = false;
  const pool = { getConnection: async () => { called = true; throw Object.assign(new Error('private data'), { code: 'ECONNREFUSED' }); } };
  const disabled = createAuthAbuseService({ config: () => null, pool });
  assert.equal(await disabled.work(false, async () => 42), 42);
  await disabled.consume([]);
  assert.equal(called, false);
  const enabled = createAuthAbuseService({ config: () => ({ mode: 'enforce', secret: 'b'.repeat(64) }), pool });
  await assert.rejects(enabled.consume([]), { code: 'AUTH_PROTECTION_UNAVAILABLE', status: 503 });
});

test('429 responses use server deadlines without leaking internal budget subjects', () => {
  const headers = {};
  const response = {
    set(key, value) { headers[key] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
  };
  respond(response, new AuthAbuseError(429, Date.now() + 12000));
  assert.equal(response.statusCode, 429);
  assert.ok(Number(headers['Retry-After']) >= 11 && Number(headers['Retry-After']) <= 12);
  assert.deepEqual(Object.keys(response.body.data), ['retryAt']);
  assert.equal(headers['Cache-Control'], 'no-store');
});
