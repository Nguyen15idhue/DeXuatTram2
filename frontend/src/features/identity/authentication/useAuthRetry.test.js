import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: (key) => { store.delete(key); },
};
const dispatched = [];
globalThis.window = {
  dispatchEvent: (event) => { dispatched.push(event.type); return true; },
  addEventListener() {},
  removeEventListener() {},
};

const { retrySeconds, retryRecord, retryClear } = await import('./useAuthRetry.js');

const PREFIX = 'tmt.auth.retry.';
const future = () => new Date(Date.now() + 90_000).toISOString();
const reset = () => retryClear(['otp-verify', 'otp-resend', 'otp-cancel', 'login']);

test('retryRecord stores a future retryAt in memory and storage', () => {
  reset();
  dispatched.length = 0;
  const retryAt = future();
  assert.equal(retryRecord('otp-verify', { data: { retryAt } }), true);
  assert.ok(retrySeconds('otp-verify', Date.now()) > 0);
  assert.equal(store.get(`${PREFIX}otp-verify`), String(Date.parse(retryAt)));
  assert.deepEqual(dispatched, ['auth-retry:changed']);
});

test('retryRecord ignores missing, invalid or past retryAt', () => {
  reset();
  dispatched.length = 0;
  assert.equal(retryRecord('otp-verify', { success: false }), false);
  assert.equal(retryRecord('otp-verify', { retryAt: 'not-a-date' }), false);
  assert.equal(
    retryRecord('otp-verify', { retryAt: new Date(Date.now() - 1000).toISOString() }),
    false,
  );
  assert.equal(retrySeconds('otp-verify', Date.now()), 0);
  assert.equal(store.has(`${PREFIX}otp-verify`), false);
  assert.deepEqual(dispatched, []);
});

test('retryClear removes the cooldown from memory and storage', () => {
  reset();
  retryRecord('otp-verify', { retryAt: future() });
  retryRecord('otp-resend', { retryAt: future() });
  dispatched.length = 0;
  assert.equal(retryClear(['otp-verify', 'otp-resend']), true);
  assert.equal(retrySeconds('otp-verify', Date.now()), 0);
  assert.equal(retrySeconds('otp-resend', Date.now()), 0);
  assert.equal(store.has(`${PREFIX}otp-verify`), false);
  assert.equal(store.has(`${PREFIX}otp-resend`), false);
  assert.deepEqual(dispatched, ['auth-retry:changed']);
});

test('retryClear is a no-op without cooldowns and keeps other actions', () => {
  reset();
  retryRecord('login', { retryAt: future() });
  dispatched.length = 0;
  assert.equal(retryClear(['otp-verify']), false);
  assert.deepEqual(dispatched, []);
  assert.ok(retrySeconds('login', Date.now()) > 0);
  assert.equal(store.has(`${PREFIX}login`), true);
  reset();
});

test('retryClear recovers a cooldown restored only in storage', () => {
  reset();
  store.set(`${PREFIX}otp-verify`, String(Date.now() + 60_000));
  dispatched.length = 0;
  assert.equal(retryClear(['otp-verify']), true);
  assert.equal(retrySeconds('otp-verify', Date.now()), 0);
  assert.equal(store.has(`${PREFIX}otp-verify`), false);
  assert.deepEqual(dispatched, ['auth-retry:changed']);
});
