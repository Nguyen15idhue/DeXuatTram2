import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecoveryCoordinator, recoveryAvailable, RECOVERY_STORAGE_KEY } from './recoveryCoordinator.js';

function fixture() {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  let tail = Promise.resolve();
  const locks = { request: (_name, callback) => {
    const task = tail.then(callback);
    tail = task.catch(() => {});
    return task;
  } };
  let revision = 0;
  let server = { enabled: true, recoveryId: 'a'.repeat(32), generation: 1, stage: 'CODE', expiresAt: '2027-01-01T00:00:00Z', resendAt: '2027-01-01T00:00:00Z' };
  let fail = null;
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    const action = url.split('/').pop();
    if (fail === action) { fail = null; throw new Error('offline'); }
    if (action === 'request') return new Response(JSON.stringify({ success: true, data: server }), { status: 202 });
    if (action === 'state') return new Response(JSON.stringify({ success: true, data: calls.at(-1).body.recoveryId ? server : { enabled: true } }));
    if (action === 'verify') server = { ...server, stage: 'VERIFIED', verifiedUserId: 7 };
    if (action === 'resend') server = { ...server, generation: server.generation + 1 };
    if (action === 'confirm') server = { ...server, stage: 'CONSUMED', verifiedUserId: 7 };
    if (action === 'cancel') return new Response(JSON.stringify({ success: true, data: { enabled: true, stage: 'CANCELLED' } }));
    return new Response(JSON.stringify({ success: true, data: server }));
  };
  const make = () => createRecoveryCoordinator({ storage, locks, fetch, newRevision: () => `rev-${++revision}` });
  return { storage, calls, fetch, make, setServer: value => { server = value; }, fail: action => { fail = action; } };
}

test('recovery sends only same-origin cookie requests and persists metadata, never credentials', async () => {
  const f = fixture();
  const c = f.make();
  assert.equal(await recoveryAvailable(f.fetch), true);
  let state = await c.request(null, 'user@example.test');
  state = await c.action('verify', state, { code: '123456' });
  state = await c.action('confirm', state, { new_password: 'a-new-password' });
  assert.equal(state.stage, 'CONSUMED');
  const saved = f.storage.getItem(RECOVERY_STORAGE_KEY);
  for (const secret of ['user@example.test', '123456', 'a-new-password', 'verifiedUserId']) assert.equal(saved.includes(secret), false);
  for (const { options } of f.calls) {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['X-TMT-Session'], '1');
    assert.equal(options.headers.Authorization, undefined);
  }
});

test('network uncertainty survives reload and reconciles without replaying confirm', async () => {
  const f = fixture();
  const c = f.make();
  let state = await c.request(null, 'fake');
  state = await c.action('verify', state, { code: '123456' });
  f.fail('confirm');
  await assert.rejects(c.action('confirm', state, { new_password: 'password' }), /Chưa rõ/);
  assert.equal(c.getState().stage, 'UNCERTAIN');
  f.setServer({ enabled: true, recoveryId: 'a'.repeat(32), generation: 1, stage: 'CONSUMED', verifiedUserId: 7 });
  assert.equal((await f.make().reconcile()).stage, 'CONSUMED');
  assert.equal(f.calls.filter(call => call.url.endsWith('/confirm')).length, 1);
});

test('serialized operations reject stale expected state and request failure remains uncertain', async () => {
  const f = fixture();
  const a = f.make();
  const b = f.make();
  const initial = await a.request(null, 'fake');
  const next = await b.action('resend', initial);
  assert.equal(next.generation, 2);
  await assert.rejects(a.action('cancel', initial), /thay đổi/);
  assert.equal(f.calls.filter(call => call.url.endsWith('/cancel')).length, 0);
  await b.action('cancel', next);
  f.fail('request');
  await assert.rejects(a.request(null, 'fake'), /Chưa rõ/);
  assert.equal(f.make().getState().stage, 'UNCERTAIN');
  assert.equal(f.make().getState().recoveryId, undefined);
});

test('a late response cannot overwrite a newer stored recovery', async () => {
  const f = fixture();
  const c = f.make();
  let release;
  const deferred = new Promise(resolve => { release = resolve; });
  const delayed = f.make();
  const original = await c.request(null, 'fake');
  const wrapper = createRecoveryCoordinator({
    storage: f.storage, locks: { request: (_name, callback) => callback() },
    newRevision: () => 'pending-revision',
    fetch: async (...args) => { await deferred; return f.fetch(...args); },
  });
  const pending = wrapper.action('resend', original);
  const newer = { stage: 'CODE', recoveryId: 'c'.repeat(32), generation: 1, revision: 'newer' };
  f.storage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify(newer));
  release();
  await assert.rejects(pending, /thay đổi/);
  assert.deepEqual(delayed.getState(), newer);
});

test('capability distinguishes disabled from network and protocol failures', async () => {
  const response = data => new Response(JSON.stringify(data));
  assert.equal(await recoveryAvailable(async () => response({ success: true, data: { enabled: false } })), false);
  await assert.rejects(recoveryAvailable(async () => { throw new Error('offline'); }));
  await assert.rejects(recoveryAvailable(async () => response({ success: true, data: {} })));
});

test('discard only removes the same invalid state under the recovery lock', async () => {
  const f = fixture();
  const c = f.make();
  f.storage.setItem(RECOVERY_STORAGE_KEY, '{broken');
  assert.throws(() => c.getState(), /Không đọc được/);
  const old = c.getRawState();
  f.storage.setItem(RECOVERY_STORAGE_KEY, '{newer');
  await assert.rejects(c.discardInvalid(old), /thay đổi/);
  assert.equal(c.getRawState(), '{newer');
  await c.discardInvalid('{newer');
  assert.equal(c.getState(), null);
});

test('admission failures restore recovery metadata, unknown failures remain uncertain', async () => {
  const f = fixture();
  const initial = await f.make().request(null, 'fake');
  let response = new Response(JSON.stringify({ success: false, code: 'AUTH_PROTECTION_UNAVAILABLE', message: 'Tạm thời' }), { status: 503 });
  const c = createRecoveryCoordinator({
    storage: f.storage, locks: { request: (_name, fn) => fn() }, newRevision: () => 'revision',
    fetch: async () => response,
  });
  await assert.rejects(c.action('verify', initial, { code: '123456' }), error => error.code === 'AUTH_PROTECTION_UNAVAILABLE');
  assert.equal(c.getState().stage, 'CODE');
  assert.equal(c.getState().recoveryId, initial.recoveryId);
  response = new Response('proxy', { status: 503 });
  await assert.rejects(c.action('verify', c.getState(), { code: '123456' }), /Chưa rõ/);
  assert.equal(c.getState().stage, 'UNCERTAIN');
  assert.equal(c.getState().expiresAt, initial.expiresAt);
  assert.equal(c.getState().resendAt, initial.resendAt);
});

test('throttled state reconciliation preserves uncertainty and challenge metadata', async () => {
  const f = fixture();
  const original = await f.make().request(null, 'fake');
  f.fail('verify');
  await assert.rejects(f.make().action('verify', original, { code: '123456' }));
  const pending = f.make().getState();
  for (const status of [429, 503]) {
    const c = createRecoveryCoordinator({
      storage: f.storage, locks: { request: (_name, fn) => fn() }, newRevision: () => 'revision',
      fetch: async () => new Response('proxy error', { status, headers: { 'Retry-After': '60' } }),
    });
    await assert.rejects(c.reconcile(), error => error.status === status);
    assert.deepEqual(c.getState(), pending);
  }
});

test('429 request reads Retry-After without keeping an uncertain recovery', async () => {
  const f = fixture();
  const c = createRecoveryCoordinator({
    storage: f.storage, locks: { request: (_name, fn) => fn() }, newRevision: () => 'revision',
    fetch: async () => new Response('proxy', { status: 429, headers: { 'Retry-After': '60' } }),
  });
  await assert.rejects(c.request(null, 'user'), error => error.status === 429 && Date.parse(error.retryAt) > Date.now());
  assert.equal(c.getState(), null);
});
