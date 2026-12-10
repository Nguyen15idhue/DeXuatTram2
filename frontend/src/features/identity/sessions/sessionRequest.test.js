import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionRequest } from './sessionRequest.js';

function fixture() {
  let generation = 'A';
  let fresh = 'fresh-A';
  const calls = [];
  const coordinator = {
    sessionForToken(token) {
      if (token !== 'old-A' || generation !== 'A') throw Object.assign(new Error('changed'), { code: 'SESSION_CHANGED' });
      return { generation: 'A', sessionId: 'session-A' };
    },
    assertCurrent(expected) {
      if (expected.generation !== generation) throw Object.assign(new Error('changed'), { code: 'SESSION_CHANGED' });
    },
    async refresh(expected) {
      this.assertCurrent(expected);
      return fresh;
    },
    async observeAuthFailure(expected, token, code) {
      this.assertCurrent(expected);
      calls.push({ failure: code, token });
      throw Object.assign(new Error(code), { code });
    },
  };
  let respond = async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
  const transport = createSessionRequest({
    enabled: true, getCoordinator: () => coordinator, origin: 'http://localhost:5173',
    request: async (url, options) => { calls.push({ url, options }); return respond(); },
  });
  return {
    ...transport, calls,
    switchAccount: () => { generation = 'B'; fresh = 'fresh-B'; },
    setResponse: value => { respond = value; },
  };
}

test('preflights bearer requests while preserving method and body', async () => {
  const f = fixture();
  const response = await f.fetchWithSession('/api/admin/items', {
    method: 'POST', headers: { Authorization: 'Bearer old-A' }, body: 'payload', cache: 'force-cache',
  });
  assert.equal(f.calls[0].options.headers.get('authorization'), 'Bearer fresh-A');
  assert.equal(f.calls[0].options.body, 'payload');
  assert.equal(f.calls[0].options.cache, 'no-store');
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(f.calls.length, 1);
});

test('rejects stale accounts and bearer requests to other origins', async () => {
  const f = fixture();
  await assert.rejects(f.fetchWithSession('https://outside.test/api/items', {
    headers: { Authorization: 'Bearer old-A' },
  }), { code: 'UNTRUSTED_REQUEST' });
  f.switchAccount();
  await assert.rejects(f.fetchWithSession('/api/admin/items', {
    headers: { Authorization: 'Bearer old-A' },
  }), { code: 'SESSION_CHANGED' });
  assert.equal(f.calls.length, 0);
});

test('discards late responses and body data after account changes', async () => {
  const f = fixture();
  let complete;
  f.setResponse(() => new Promise(resolve => { complete = resolve; }));
  const pending = f.fetchWithSession('/api/admin/items', { headers: { Authorization: 'Bearer old-A' } });
  while (!complete) await new Promise(resolve => setImmediate(resolve));
  f.switchAccount();
  complete(new Response('{}'));
  await assert.rejects(pending, { code: 'SESSION_CHANGED' });

  const second = fixture();
  const response = await second.fetchWithSession('/api/admin/items', { headers: { Authorization: 'Bearer old-A' } });
  second.switchAccount();
  await assert.rejects(response.json(), { code: 'SESSION_CHANGED' });
});

test('guards stream chunks and never repeats a failed mutation', async () => {
  const f = fixture();
  f.setResponse(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('chunk')); controller.close(); },
  })));
  const response = await f.fetchWithSession('/api/assistant/ask-stream', {
    method: 'POST', headers: { Authorization: 'Bearer old-A' }, body: '{}',
  });
  const reader = response.body.getReader();
  f.switchAccount();
  await assert.rejects(reader.read(), { code: 'SESSION_CHANGED' });
  assert.equal(f.calls.length, 1);
});

test('retries once after refreshing when the access token expired', async () => {
  const f = fixture();
  let count = 0;
  f.setResponse(async () => (++count === 1
    ? new Response(JSON.stringify({ code: 'ACCESS_TOKEN_INVALID', message: 'hết hạn' }), {
      status: 401, headers: { 'content-type': 'application/json' },
    })
    : new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } })));
  const response = await f.fetchWithSession('/api/admin/items', {
    method: 'POST', headers: { Authorization: 'Bearer old-A' }, body: 'payload',
  });
  assert.deepEqual(await response.json(), { ok: true });
  const sends = f.calls.filter(call => call.url);
  assert.equal(sends.length, 2);
  assert.equal(sends[1].options.headers.get('authorization'), 'Bearer fresh-A');
  assert.equal(sends[1].options.body, 'payload');
});

test('reports invalid session without replaying and keeps guest requests anonymous', async () => {
  const f = fixture();
  f.setResponse(async () => new Response(JSON.stringify({ code: 'SESSION_INVALID' }), {
    status: 401, headers: { 'content-type': 'application/json' },
  }));
  const response = await f.fetchWithSession('/api/admin/items', {
    method: 'POST', headers: { Authorization: 'Bearer old-A' },
  });
  assert.equal(response.status, 401);
  assert.deepEqual(f.calls[1], { failure: 'SESSION_INVALID', token: 'fresh-A' });
  assert.equal(f.calls.filter(call => call.url).length, 1);
  await f.fetchWithSession('https://outside.test/file');
  assert.deepEqual(f.calls[f.calls.length - 1].options, {});
});
