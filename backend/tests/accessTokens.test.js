const { test } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { signAccessToken, verifyAccessToken } = require('../src/modules/identity/sessions/accessTokens');

const secret = 'a1'.repeat(32);
const claims = { userId: 7, sessionId: '0123456789abcdef'.repeat(2), tokenVersion: 3 };

test('access tokens expire after 15 minutes and contain a session identifier', () => {
  const token = signAccessToken(claims, secret);
  const decoded = jwt.decode(token);
  assert.equal(decoded.exp - decoded.iat, 900);
  assert.deepEqual(verifyAccessToken(token, secret), claims);
  assert.throws(() => verifyAccessToken(token, 'b1'.repeat(32)));
});

test('access verification rejects other tokens and expired credentials', () => {
  const key = Buffer.from(secret, 'hex');
  const options = { algorithm: 'HS256', issuer: 'tmt-egreen', audience: 'tmt-egreen-web', subject: '7' };
  const invalidType = jwt.sign({ type: 'refresh', sid: claims.sessionId, tokenVersion: 3 }, key, { ...options, expiresIn: 900 });
  const expired = jwt.sign({ type: 'access', sid: claims.sessionId, tokenVersion: 3, iat: Math.floor(Date.now() / 1000) - 901 }, key, { ...options, expiresIn: 900 });
  assert.throws(() => verifyAccessToken(invalidType, secret));
  assert.throws(() => verifyAccessToken(expired, secret));
  assert.throws(() => signAccessToken(claims, 'short'));
});
