const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSessionId, createRefreshToken, parseRefreshToken, sameHash } = require('../src/modules/identity/sessions/refreshTokens');

test('refresh tokens have random canonical secrets and store only a digest', () => {
  const id = createSessionId();
  const first = createRefreshToken(id);
  const second = createRefreshToken(id);
  assert.notEqual(first, second);
  const parsed = parseRefreshToken(first);
  assert.equal(parsed.sessionId, id);
  assert.equal(parsed.hash.length, 32);
  assert.equal(sameHash(parsed.hash, parseRefreshToken(first).hash), true);
  assert.equal(sameHash(parsed.hash, parseRefreshToken(second).hash), false);
});

test('malformed or noncanonical refresh tokens are rejected', () => {
  const id = createSessionId();
  const token = createRefreshToken(id);
  for (const invalid of ['', null, token + '=', `${'A'.repeat(32)}.${token.split('.')[1]}`, `${id}.bad`, 'x'.repeat(10000)]) {
    assert.equal(parseRefreshToken(invalid), null);
  }
  assert.throws(() => createRefreshToken('invalid'));
  assert.equal(sameHash(Buffer.alloc(31), Buffer.alloc(32)), false);
});
