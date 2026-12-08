import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionCoordinator, STORAGE_KEY } from './sessionCoordinator.js';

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
      if (expiredPassword) {
        status = 403;
        payload = { success: false, code: 'PASSWORD_CHANGE_REQUIRED', data: { challengeId } };
      } else {
        cookie = sessionId;
        payload = { success: true, data: { sessionId, accessToken: 'access-secret', expiresIn: 900 } };
      }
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
  };
}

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

test('logout invalidates other tabs and reports an unconfirmed offline logout', async () => {
  const f = fixture();
  const first = f.make();
  const second = f.make();
  await first.login('user@example.test', 'password', false);
  await second.refresh();
  f.setOffline(true);
  const result = await first.logout(first.getState());
  assert.equal(result.success, false);
  assert.match(result.message, /chưa xác nhận/);
  second.storageChanged();
  assert.equal(second.getToken(), null);
  assert.equal(second.getState().pendingLogout, f.sessionId);
  await assert.rejects(second.refresh(), { code: 'SESSION_INVALID' });
  await assert.rejects(second.login('user@example.test', 'password', false), { code: 'LOGOUT_UNCONFIRMED' });
  assert.equal((await second.logout(second.getState())).success, false);
  f.setOffline(false);
  assert.equal((await second.logout(second.getState())).success, true);
  assert.equal(second.getState().pendingLogout, undefined);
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

test('does not silently retry an uncertain refresh', async () => {
  const f = fixture();
  const first = f.make();
  await first.login('user@example.test', 'password', false);
  f.advance(901000);
  f.setOffline(true);
  await assert.rejects(first.refresh(), { code: 'NETWORK_ERROR' });
  assert.equal(first.getState().status, 'uncertain');
  f.setOffline(false);
  await assert.rejects(first.refresh(), { code: 'SESSION_INVALID' });
  await assert.rejects(first.login('user@example.test', 'password', false), { code: 'LOGOUT_UNCONFIRMED' });
  assert.equal(f.calls.filter(call => call.url.endsWith('/refresh')).length, 1);
  assert.equal((await first.logout(first.getState())).success, true);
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
