import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionCoordinator, STORAGE_KEY } from './sessionCoordinator.js';
import { createSessionRequest } from './sessionRequest.js';

function fixture() {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  let tail = Promise.resolve();
  let beforeNextLock;
  const locks = {
    request: (_name, _options, callback) => {
      const task = tail.then(() => {
        const before = beforeNextLock;
        beforeNextLock = null;
        before?.();
        return callback();
      });
      tail = task.catch(() => {});
      return task;
    },
  };
  let generation = 0;
  let clock = 100000;
  let cookie = null;
  let offline = false;
  let expiredPassword = false;
  let activityError = null;
  let deviceLimit = false;
  const devices = ['c'.repeat(32), 'd'.repeat(32), 'e'.repeat(32)].map((id, index) => ({
    id, label: `Device ${index + 1}`, isActive: index === 0,
  }));
  const calls = [];
  const sessionId = 'a'.repeat(32);
  const challengeId = 'b'.repeat(32);
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body, options });
    if (offline) throw new TypeError('offline');
    let status = 200;
    let payload = { success: true };
    if (url.endsWith('/login')) {
      if (deviceLimit) {
        status = 409;
        payload = { success: false, code: 'DEVICE_LIMIT_REACHED', data: { challengeId, devices, expiresIn: 600 } };
      } else if (expiredPassword) {
        status = 403;
        payload = { success: false, code: 'PASSWORD_CHANGE_REQUIRED', data: { challengeId } };
      } else {
        cookie = sessionId;
        payload = { success: true, data: { sessionId, accessToken: 'access-secret', expiresIn: 900 } };
      }
    } else if (url.endsWith('/device-login/complete')) {
      cookie = sessionId;
      payload = { success: true, data: { sessionId, accessToken: 'device-access', expiresIn: 900 } };

    } else if (url.endsWith('/refresh')) {
      if (cookie !== body.sessionId) {
        status = 401;
        payload = { success: false, code: 'SESSION_INVALID' };
      } else {
        payload = { success: true, data: { sessionId, accessToken: `rotated-${calls.length}`, expiresIn: 900 } };
      }
    } else if (url.endsWith('/logout')) {
      if (cookie !== body.sessionId) {
        status = 401;
        payload = { success: false };
      } else cookie = null;
    } else if (url.endsWith('/activity') && activityError) {
      status = activityError.status;
      payload = { success: false, code: activityError.code };
    }
    return new Response(JSON.stringify(payload), { status });
  };
  const make = () => createSessionCoordinator({
    storage, locks, fetch, now: () => clock, newGeneration: () => `generation-${++generation}`,
  });
  return {
    storage, calls, make, sessionId, challengeId,
    setOffline: value => { offline = value; },
    setExpired: value => { expiredPassword = value; },
    setCookie: value => { cookie = value; },
    advance: ms => { clock += ms; },
    beforeNextLock: callback => { beforeNextLock = callback; },
    setActivityError: value => { activityError = value; },
    setDeviceLimit: value => { deviceLimit = value; },
    devices,
  };
}

test('fourth device flow keeps the login challenge until a device is explicitly selected', async () => {
  const f = fixture();
  f.setDeviceLimit(true);
  const coordinator = f.make();
  const response = await coordinator.login('user@example.test', 'password', false);
  assert.equal(response.code, 'DEVICE_LIMIT_REACHED');
  const selection = coordinator.getState();
  assert.equal(selection.status, 'device_selection');
  assert.equal(selection.devices.length, 3);

  const completed = await coordinator.completeDeviceLogin(selection, f.devices[1].id);
  assert.equal(completed.success, true);
  assert.equal(coordinator.getState().status, 'active');
  assert.equal(coordinator.getState().sessionId, f.sessionId);
  assert.ok(f.calls.some(call => call.url.endsWith('/device-login/complete') && call.body.deviceId === f.devices[1].id));
});

test('activity conflict from another device signs out the displaced session', async () => {
  const f = fixture();
  const coordinator = f.make();
  await coordinator.login('user@example.test', 'password', false);
  const active = coordinator.getState();
  f.setActivityError({ status: 401, code: 'DEVICE_SESSION_CONFLICT' });

  await assert.rejects(coordinator.activity(active), { code: 'DEVICE_SESSION_CONFLICT' });
  assert.equal(coordinator.getState().status, 'signed_out');
  assert.equal(coordinator.getState().reason, 'DEVICE_SESSION_CONFLICT');
});

test('pre-admission limits preserve challenges and merge retry metadata without replay', async () => {
  const values = new Map();
  const challenge = { status: 'challenge', generation: 'old', challengeId: 'b'.repeat(32) };
  values.set(STORAGE_KEY, JSON.stringify(challenge));
  let calls = 0;
  const c = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, fn) => fn() }, newGeneration: () => 'new',
    now: () => Date.parse('2026-01-01T00:00:00Z'),
    fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ success: false, code: 'AUTH_RATE_LIMITED', message: 'Chờ',
        data: { challengeId: 'preserved', retryAt: '2026-01-01T00:00:10Z' } }),
      { status: 429, headers: { 'Retry-After': '20' } });
    },
  });
  const result = await c.changeExpiredPassword(challenge.challengeId, 'secret');
  assert.equal(result.data.challengeId, 'preserved');
  assert.equal(result.data.retryAt, '2026-01-01T00:00:20.000Z');
  assert.deepEqual(c.getState(), challenge);
  assert.equal(calls, 1);
});

test('blocked refresh and activity keep session active and do not send expired tokens', async () => {
  let clock = 0;
  const values = new Map();
  let blocked = false;
  let calls = 0;
  const c = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, fn) => fn() }, newGeneration: () => 'state',
    now: () => clock,
    fetch: async url => {
      calls++;
      if (url.endsWith('/login')) return new Response(JSON.stringify({
        success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'expired-token', expiresIn: 31 },
      }));
      if (blocked) return new Response('proxy unavailable', { status: 503 });
      return new Response('limited', { status: 429, headers: { 'Retry-After': '30' } });
    },
  });
  await c.login('user', 'password', false);
  const expected = c.getState();
  await assert.rejects(c.activity(expected), error => error.status === 429);
  assert.deepEqual(c.getState(), expected);
  clock = 32000;
  blocked = true;
  let sends = 0;
  const transport = createSessionRequest({ enabled: true, getCoordinator: () => c,
    request: async () => { sends++; }, origin: 'http://localhost' });
  await assert.rejects(transport.fetchWithSession('/api/data', { headers: { Authorization: 'Bearer expired-token' } }),
    error => error.status === 503 && /tạm thời/.test(error.message));
  assert.equal(sends, 0);
  assert.deepEqual(c.getState(), expected);
  assert.equal(calls, 3);
});

test('admission 503 restores authentication state, unknown 503 remains uncertain', async () => {
  const values = new Map();
  let body = JSON.stringify({ success: false, code: 'AUTH_PROTECTION_UNAVAILABLE', message: 'Tạm thời' });
  const c = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, fn) => fn() }, newGeneration: () => 'state',
    fetch: async () => new Response(body, { status: 503 }),
  });
  assert.equal((await c.login('a', 'b', false)).code, 'AUTH_PROTECTION_UNAVAILABLE');
  assert.equal(c.getState().status, 'signed_out');
  body = 'proxy';
  assert.equal((await c.login('a', 'b', false)).code, 'AUTH_RESPONSE_UNAVAILABLE');
  assert.equal(c.getState().status, 'uncertain');
});

test('waiting for stable state observes completion without replaying authentication', async () => {
  const values = new Map();
  let tail = Promise.resolve();
  let release;
  let requested;
  const started = new Promise(resolve => { requested = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  let calls = 0;
  let generation = 0;
  const c = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, fn) => {
      const task = tail.then(fn);
      tail = task.catch(() => {});
      return task;
    } },
    newGeneration: () => `state-${++generation}`,
    fetch: async () => { calls++; requested(); return response; },
  });
  const login = c.login('user', 'password', false);
  await started;
  assert.equal(c.getState().status, 'uncertain');
  let settled = false;
  const stable = c.waitForStableState(new AbortController().signal).then(state => {
    settled = true;
    return state;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  release(new Response(JSON.stringify({ success: false, code: 'INVALID_CREDENTIALS' }), { status: 400 }));
  assert.equal((await login).code, 'INVALID_CREDENTIALS');
  assert.equal((await stable).status, 'signed_out');
  assert.equal(calls, 1);
});

test('server errors keep the uncertain state and report the failure without replay', async () => {
  const values = new Map();
  let calls = 0;
  const c = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, fn) => fn() }, newGeneration: () => 'state',
    fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ success: false, code: 'SESSION_SERVER_ERROR', message: 'internal detail' }), { status: 500 });
    },
  });
  await assert.rejects(c.login('user', 'password', false), error =>
    error.code === 'UNCERTAIN' && /Server/.test(error.message) && !error.message.includes('internal detail'));
  assert.equal(c.getState().status, 'uncertain');
  assert.equal(calls, 1);
});

test('mail requests have a bounded longer timeout without retrying other mutations', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cases = [
    { action: coordinator => coordinator.login('user', 'password', false), mail: true },
    { action: coordinator => coordinator.register('user', 'user@example.test', '', 'password'), mail: true },
    { action: (coordinator, state) => coordinator.resendOtp(state), mail: true, otp: true },
    { action: (coordinator, state) => coordinator.verifyOtp(state, '123456', false), otp: true },
    { action: (coordinator, state) => coordinator.cancelOtp(state), otp: true },
  ];
  for (const item of cases) {
    const values = new Map();
    const state = {
      status: 'otp', generation: 'state', challengeId: 'b'.repeat(32), otpGeneration: 1,
      maskedEmail: 'x***@example.test', expiresAt: '2027-01-01T00:10:00Z', resendAt: '2027-01-01T00:00:00Z',
    };
    if (item.otp) values.set(STORAGE_KEY, JSON.stringify(state));
    let signal;
    let calls = 0;
    const coordinator = createSessionCoordinator({
      storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
      locks: { request: (_name, _options, callback) => callback() },
      newGeneration: () => 'new-state',
      fetch: (_url, options) => {
        calls += 1;
        signal = options.signal;
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      },
    });
    const result = item.action(coordinator, state).catch(error => error);
    t.mock.timers.tick(20000);
    assert.equal(signal.aborted, !item.mail);
    if (item.mail) {
      t.mock.timers.tick(24999);
      assert.equal(signal.aborted, false);
      t.mock.timers.tick(1);
      assert.equal(signal.aborted, true);
    }
    assert.equal((await result).code, 'NETWORK_ERROR');
    assert.equal(calls, 1);
  }
});

test('OTP send failure retains safe metadata, resend rotates generation and stale tabs cannot verify', async () => {
  const values = new Map();
  let serial = Promise.resolve();
  let sequence = 0;
  const calls = [];
  const meta = generation => ({
    challengeId: 'd'.repeat(32), generation, maskedEmail: 't***@example.test',
    expiresAt: '2027-01-01T00:10:00.000Z', resendAt: '2027-01-01T00:00:00.000Z',
  });
  const options = {
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, callback) => {
      const task = serial.then(callback);
      serial = task.catch(() => {});
      return task;
    } },
    newGeneration: () => `state-${++sequence}`,
    fetch: async (url, request) => {
      const body = JSON.parse(request.body);
      calls.push({ url, body });
      if (url.endsWith('/login')) return new Response(JSON.stringify({ success: false, code: 'OTP_SEND_FAILED', data: meta(1) }), { status: 503 });
      if (url.endsWith('/otp/resend')) return new Response(JSON.stringify({ success: false, code: 'OTP_REQUIRED', data: meta(2) }), { status: 403 });
      return new Response(JSON.stringify({ success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'secret-token', expiresIn: 900 } }));
    },
  };
  const first = createSessionCoordinator(options);
  const second = createSessionCoordinator(options);
  assert.equal((await first.login('user', 'password', false)).code, 'OTP_SEND_FAILED');
  const stale = first.getState();
  assert.equal(stale.otpGeneration, 1);
  assert.ok(!JSON.stringify(stale).includes('password'));
  assert.equal((await second.resendOtp(stale)).code, 'OTP_REQUIRED');
  await assert.rejects(first.verifyOtp(stale, '123456', true), { code: 'CHALLENGE_CHANGED' });
  const current = second.getState();
  assert.equal(current.otpGeneration, 2);
  assert.equal((await second.verifyOtp(current, '012345', false)).success, true);
  assert.deepEqual(calls.at(-1).body, { challengeId: meta(1).challengeId, generation: 2, code: '012345', trustBrowser: false });
  assert.ok(!values.get(STORAGE_KEY).includes('secret-token'));
});

test('OTP verify can enter expired-password flow and cancel checks current challenge', async () => {
  const f = fixture();
  const state = {
    status: 'otp', generation: 'otp-state', challengeId: f.challengeId, otpGeneration: 3,
    maskedEmail: 'x***@example.test', expiresAt: '2027-01-01T00:10:00Z', resendAt: '2027-01-01T00:00:00Z',
  };
  const coordinator = f.make();
  f.storage.setItem(STORAGE_KEY, JSON.stringify(state));
  await assert.rejects(coordinator.cancelOtp({ ...state, otpGeneration: 2 }), { code: 'CHALLENGE_CHANGED' });
  assert.equal((await coordinator.cancelOtp(state)).success, true);
  assert.equal(coordinator.getState().status, 'signed_out');

  const verifier = createSessionCoordinator({
    storage: f.storage, locks: { request: (_name, _options, callback) => callback() },
    newGeneration: () => 'next', fetch: async () => new Response(JSON.stringify({
      success: false, code: 'PASSWORD_CHANGE_REQUIRED', data: { challengeId: f.challengeId },
    }), { status: 403 }),
  });
  f.storage.setItem(STORAGE_KEY, JSON.stringify(state));
  assert.equal((await verifier.verifyOtp(state, '000001', false)).code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal(verifier.getState().status, 'challenge');
});

test('OTP send failure retains disabled browser trust and verification cannot opt in', async () => {
  const values = new Map();
  const requests = [];
  const metadata = {
    challengeId: 'e'.repeat(32), generation: 1, maskedEmail: 'x***@example.test',
    expiresAt: '2027-01-01T00:10:00Z', resendAt: '2027-01-01T00:00:00Z', trustEnabled: false,
  };
  const coordinator = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _options, callback) => callback() },
    newGeneration: () => 'state',
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      if (url.endsWith('/login')) return new Response(JSON.stringify({
        success: false, code: 'OTP_SEND_FAILED', data: metadata,
      }), { status: 503 });
      return new Response(JSON.stringify({
        success: true, data: { sessionId: 'f'.repeat(32), accessToken: 'secret', expiresIn: 900 },
      }));
    },
  });
  assert.equal((await coordinator.login('user', 'password', false)).code, 'OTP_SEND_FAILED');
  assert.equal(coordinator.getState().trustEnabled, false);
  assert.equal((await coordinator.verifyOtp(coordinator.getState(), '012345', true)).success, true);
  assert.equal(requests.at(-1).body.trustBrowser, false);
});

test('keeps access tokens in memory and serializes refresh across tabs', async () => {
  const f = fixture();
  const first = f.make();
  const second = f.make();
  assert.equal((await first.login('user@example.test', 'password', false)).success, true);
  assert.equal(first.getToken(), 'access-secret');
  assert.ok(!f.storage.getItem(STORAGE_KEY).includes('access-secret'));
  f.advance(901000);
  const [a, b] = await Promise.all([first.refresh(), second.refresh()]);
  assert.match(a, /^rotated-/);
  assert.match(b, /^rotated-/);
  assert.equal(f.calls.filter(call => call.url.endsWith('/refresh')).length, 2);
  for (const call of f.calls.filter(call => call.url.endsWith('/refresh'))) {
    assert.deepEqual(call.body, { sessionId: f.sessionId });
    assert.equal(call.options.headers['X-TMT-Session'], '1');
  }
});

test('refuses mismatched cookie without adopting another session', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  f.advance(901000);
  f.setCookie('c'.repeat(32));
  await assert.rejects(first.refresh(), { code: 'SESSION_INVALID' });
  assert.equal(first.getState().status, 'signed_out');
  assert.equal(first.getState().reason, 'SESSION_INVALID');
  assert.equal(first.getToken(), null);
});

test('logout finalizes local state on other tabs even when the server is unreachable', async () => {
  const f = fixture();
  const first = f.make();
  const second = f.make();
  await first.login('user@example.test', 'password', false);
  await second.refresh();
  f.setOffline(true);
  const result = await first.logout(first.getState());
  assert.equal(result.success, true);
  assert.equal(result.confirmed, false);
  assert.match(result.message, /đăng xuất trên trình duyệt/);
  assert.equal(first.getState().status, 'signed_out');
  assert.equal(first.getState().pendingLogout, undefined);
  second.storageChanged();
  assert.equal(second.getToken(), null);
  assert.equal(second.getState().status, 'signed_out');
  await assert.rejects(second.refresh(), { code: 'SESSION_INVALID' });
  f.setOffline(false);
  assert.equal((await second.login('user@example.test', 'password', false)).success, true);
});

test('server-rejected logout still clears local state so login is not blocked', async () => {
  const f = fixture();
  const first = f.make();
  const second = f.make();
  await first.login('user@example.test', 'password', false);
  f.setCookie(null);
  const result = await first.logout(first.getState());
  assert.equal(result.success, true);
  assert.equal(result.alreadyRevoked, true);
  assert.equal(first.getState().status, 'signed_out');
  assert.equal(first.getState().pendingLogout, undefined);
  second.storageChanged();
  assert.equal(second.getToken(), null);
  assert.equal((await first.login('user@example.test', 'password', false)).success, true);
});

test('abandoning a legacy pending logout cannot overwrite a session changed while waiting for the lock', async () => {
  const f = fixture();
  const c = f.make();
  const pending = { status: 'signed_out', generation: 'legacy', pendingLogout: f.sessionId };
  f.storage.setItem(STORAGE_KEY, JSON.stringify(pending));
  const next = { status: 'active', generation: 'new-account', sessionId: 'c'.repeat(32), lastActivity: 0 };
  f.beforeNextLock(() => f.storage.setItem(STORAGE_KEY, JSON.stringify(next)));
  await assert.rejects(c.abandonPendingLogout(pending), { code: 'SESSION_CHANGED' });
  assert.deepEqual(c.getState(), next);
});

test('records only throttled activity and preserves the session generation', async () => {
  const f = fixture();
  const first = f.make();
  const second = f.make();
  await first.login('user@example.test', 'password', false);
  const generation = first.getState().generation;
  assert.equal(await first.activity(first.getState()), true);
  assert.equal(await second.activity(second.getState()), false);
  assert.equal(f.calls.filter(call => call.url.endsWith('/activity')).length, 1);
  assert.equal(f.calls.filter(call => call.url.endsWith('/refresh')).length, 0);
  assert.equal(first.getState().generation, generation);
  f.advance(60000);
  assert.equal(await second.activity(second.getState()), true);
});

test('does not send activity with a previous account token after the session changes', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  f.beforeNextLock(() => f.storage.setItem(STORAGE_KEY, JSON.stringify({
    status: 'active', generation: 'new-account', sessionId: 'c'.repeat(32), lastActivity: 0,
  })));
  await assert.rejects(first.activity(first.getState()), { code: 'SESSION_CHANGED' });
  assert.equal(f.calls.filter(call => call.url.endsWith('/activity')).length, 0);
  assert.equal(first.getState().generation, 'new-account');
});

test('refreshes an expired access token under the activity lock and notifies the tab', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  f.advance(901000);
  const tokens = [];
  first.subscribe(() => tokens.push(first.getToken()));
  assert.equal(await first.activity(first.getState()), true);
  const refresh = f.calls.find(call => call.url.endsWith('/refresh'));
  const activity = f.calls.find(call => call.url.endsWith('/activity'));
  assert.ok(refresh);
  assert.match(activity.options.headers.Authorization, /^Bearer rotated-/);
  assert.ok(tokens.includes(first.getToken()));
});

test('an invalid access token or rate limit does not silently sign out the session', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  f.setActivityError({ status: 401, code: 'ACCESS_TOKEN_INVALID' });
  await assert.rejects(first.activity(first.getState()), { code: 'ACCESS_TOKEN_INVALID' });
  assert.equal(first.getState().status, 'active');
  assert.equal(first.getToken(), null);
  f.setActivityError({ status: 429, code: 'RATE_LIMITED' });
  await assert.rejects(first.activity(first.getState()), { code: 'RATE_LIMITED' });
  assert.equal(first.getState().status, 'active');
  f.setActivityError(null);
  assert.equal(await first.activity(first.getState()), true);
});

test('refuses stale password challenges and clears a completed challenge', async () => {
  const f = fixture();
  const first = f.make();
  f.setExpired(true);
  assert.equal((await first.login('user@example.test', 'password', false)).code, 'PASSWORD_CHANGE_REQUIRED');
  await assert.rejects(first.changeExpiredPassword('c'.repeat(32), 'new-password'), { code: 'CHALLENGE_CHANGED' });
  assert.equal((await first.changeExpiredPassword(f.challengeId, 'new-password')).success, true);
  assert.equal(first.getState().status, 'signed_out');
});

test('transient refresh failure keeps the session active and a later refresh recovers', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  f.advance(901000);
  f.setOffline(true);
  await assert.rejects(first.refresh(), error => error.code === 'NETWORK_ERROR' && error.retryable === true);
  assert.equal(first.getState().status, 'active');
  f.setOffline(false);
  assert.match(await first.refresh(), /^rotated-/);
  assert.equal(first.getState().status, 'active');
  assert.equal(f.calls.filter(call => call.url.endsWith('/refresh')).length, 3);
  assert.equal(f.calls.filter(call => call.url.endsWith('/logout')).length, 0);
});

test('resumes a persisted uncertain session instead of signing out', async () => {
  const f = fixture();
  f.storage.setItem(STORAGE_KEY, JSON.stringify({
    status: 'uncertain', generation: 'legacy', sessionId: f.sessionId,
  }));
  f.setCookie(f.sessionId);
  const coordinator = f.make();
  const resumed = await coordinator.resumeSession(coordinator.getState());
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.sessionId, f.sessionId);
  assert.match(await coordinator.refresh(), /^rotated-/);
});

test('login from a legacy uncertain state resumes the session instead of revoking it', async () => {
  const f = fixture();
  f.storage.setItem(STORAGE_KEY, JSON.stringify({
    status: 'uncertain', generation: 'legacy', sessionId: f.sessionId,
  }));
  const coordinator = f.make();
  await assert.rejects(coordinator.login('user@example.test', 'password', false), { code: 'SESSION_ACTIVE' });
  assert.equal(coordinator.getState().status, 'active');
  assert.equal(f.calls.filter(call => call.url.endsWith('/logout')).length, 0);
});

test('retries a refresh once on 5xx and keeps the session active on persistent failure', async () => {
  let clock = 0;
  let refreshCalls = 0;
  let statuses = [];
  const values = new Map();
  const coordinator = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, callback) => callback() },
    newGeneration: () => 'state',
    now: () => clock,
    fetch: async url => {
      if (url.endsWith('/login')) {
        return new Response(JSON.stringify({
          success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-secret', expiresIn: 900 },
        }));
      }
      refreshCalls += 1;
      const status = statuses.shift() ?? 200;
      if (status !== 200) {
        return new Response(JSON.stringify({ success: false, code: 'AUTH_RESPONSE_UNAVAILABLE' }), { status });
      }
      return new Response(JSON.stringify({
        success: true, data: { sessionId: 'a'.repeat(32), accessToken: `rotated-${refreshCalls}`, expiresIn: 900 },
      }));
    },
  });
  await coordinator.login('user@example.test', 'password', false);
  clock = 901000;
  statuses = [502, 200];
  assert.match(await coordinator.refresh(), /^rotated-/);
  assert.equal(refreshCalls, 2);
  clock += 901000;
  statuses = [500, 500];
  await assert.rejects(coordinator.refresh(), error => error.code === 'UNCERTAIN' && error.retryable === true);
  assert.equal(refreshCalls, 4);
  assert.equal(coordinator.getState().status, 'active');
});

test('converts transient refresh failures into a retryable session error', async () => {
  const f = fixture();
  const coordinator = f.make();
  await coordinator.login('user@example.test', 'password', false);
  f.advance(901000);
  f.setOffline(true);
  let sends = 0;
  const transport = createSessionRequest({
    enabled: true, getCoordinator: () => coordinator,
    request: async () => { sends += 1; }, origin: 'http://localhost',
  });
  await assert.rejects(
    transport.fetchWithSession('/api/data', { headers: { Authorization: 'Bearer access-secret' } }),
    error => error.code === 'SESSION_TEMPORARILY_UNAVAILABLE' && error.retryable === true
  );
  assert.equal(sends, 0);
  assert.equal(coordinator.getState().status, 'active');
});

test('does not retry a refresh rejected with 429', async () => {
  let clock = 0;
  let refreshCalls = 0;
  const values = new Map();
  const coordinator = createSessionCoordinator({
    storage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) },
    locks: { request: (_name, _opts, callback) => callback() },
    newGeneration: () => 'state',
    now: () => clock,
    fetch: async url => {
      if (url.endsWith('/login')) {
        return new Response(JSON.stringify({
          success: true, data: { sessionId: 'a'.repeat(32), accessToken: 'access-secret', expiresIn: 900 },
        }));
      }
      refreshCalls += 1;
      return new Response(JSON.stringify({ success: false, code: 'AUTH_RATE_LIMITED', message: 'Chờ' }), {
        status: 429, headers: { 'Retry-After': '30' },
      });
    },
  });
  await coordinator.login('user@example.test', 'password', false);
  clock = 901000;
  await assert.rejects(coordinator.refresh(), error => error.status === 429);
  assert.equal(refreshCalls, 1);
  assert.equal(coordinator.getState().status, 'active');
});

test('rejects activity and logout from a previously displayed account before and after the lock', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  const displayed = first.getState();
  const next = { status: 'active', generation: 'new-account', sessionId: 'c'.repeat(32), lastActivity: 0 };
  f.storage.setItem(STORAGE_KEY, JSON.stringify(next));
  await assert.rejects(first.activity(displayed), { code: 'SESSION_CHANGED' });
  await assert.rejects(first.logout(displayed), { code: 'SESSION_CHANGED' });
  f.storage.setItem(STORAGE_KEY, JSON.stringify(displayed));
  f.beforeNextLock(() => f.storage.setItem(STORAGE_KEY, JSON.stringify(next)));
  await assert.rejects(first.logout(displayed), { code: 'SESSION_CHANGED' });
  assert.equal(f.calls.filter(call => call.url.endsWith('/activity') || call.url.endsWith('/logout')).length, 0);
  assert.deepEqual(first.getState(), next);
});
