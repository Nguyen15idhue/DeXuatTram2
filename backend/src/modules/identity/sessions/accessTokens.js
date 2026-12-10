const jwt = require('jsonwebtoken');

const ISSUER = 'tmt-egreen';
const AUDIENCE = 'tmt-egreen-web';
const ACCESS_LIFETIME_SECONDS = 15 * 60;

function keyFromSecret(secret) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('ACCESS_TOKEN_SECRET phải gồm 64 ký tự hexadecimal');
  }
  return Buffer.from(secret, 'hex');
}

function signAccessToken({ userId, sessionId, tokenVersion }, secret) {
  if (!Number.isSafeInteger(userId) || userId < 1 ||
      typeof sessionId !== 'string' || !/^[0-9a-f]{32}$/.test(sessionId) ||
      !Number.isSafeInteger(tokenVersion) || tokenVersion < 0) {
    throw new TypeError('Invalid access token claims');
  }
  return jwt.sign({ sid: sessionId, tokenVersion, type: 'access' }, keyFromSecret(secret), {
    algorithm: 'HS256',
    subject: String(userId),
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: ACCESS_LIFETIME_SECONDS,
  });
}

function verifyAccessToken(token, secret) {
  const claims = jwt.verify(token, keyFromSecret(secret), {
    algorithms: ['HS256'],
    issuer: ISSUER,
    audience: AUDIENCE,
  });
  if (!claims || typeof claims !== 'object' ||
      typeof claims.sub !== 'string' || !/^[1-9]\d*$/.test(claims.sub) ||
      !Number.isSafeInteger(Number(claims.sub)) ||
      typeof claims.sid !== 'string' || !/^[0-9a-f]{32}$/.test(claims.sid) ||
      !Number.isSafeInteger(claims.tokenVersion) || claims.tokenVersion < 0 ||
      claims.type !== 'access' || !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) ||
      claims.exp - claims.iat !== ACCESS_LIFETIME_SECONDS) {
    throw new jwt.JsonWebTokenError('Invalid access token claims');
  }
  return { userId: Number(claims.sub), sessionId: claims.sid, tokenVersion: claims.tokenVersion };
}

module.exports = { ACCESS_LIFETIME_SECONDS, signAccessToken, verifyAccessToken };
