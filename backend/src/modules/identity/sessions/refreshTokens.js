const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');

function createSessionId() {
  return randomBytes(16).toString('hex');
}

function createRefreshToken(sessionId) {
  if (!/^[0-9a-f]{32}$/.test(sessionId)) throw new Error('Invalid session ID');
  const secret = randomBytes(32).toString('base64url');
  return `${sessionId}.${secret}`;
}

function parseRefreshToken(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [sessionId, secret] = token.split('.');
  const bytes = Buffer.from(secret, 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== secret) return null;
  return { sessionId, hash: createHash('sha256').update(bytes).digest() };
}

function sameHash(a, b) {
  return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === 32 && b.length === 32 && timingSafeEqual(a, b);
}

module.exports = { createSessionId, createRefreshToken, parseRefreshToken, sameHash };
