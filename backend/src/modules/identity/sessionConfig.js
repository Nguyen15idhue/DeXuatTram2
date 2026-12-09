const { isLocalSessionEnabled, validateLocalSessionConfig } = require('./localSessionConfig');

function isSessionEnabled() {
  return process.env.AUTH_SESSION_ENABLED === 'true' || isLocalSessionEnabled();
}

function validateSessionConfig() {
  for (const key of ['AUTH_SESSION_ENABLED', 'AUTH_SESSION_LOCAL_TEST', 'AUTH_SESSION_ALLOW_HTTP_LOCAL']) {
    if (process.env[key] && !['true', 'false'].includes(process.env[key])) {
      throw new Error(`${key} chỉ nhận true hoặc false`);
    }
  }
  if (process.env.AUTH_SESSION_ENABLED !== 'true') return validateLocalSessionConfig();
  if (isLocalSessionEnabled()) throw new Error('Không bật đồng thời phiên chính thức và phiên thử cô lập');
  const origin = process.env.AUTH_SESSION_ORIGIN;
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('AUTH_SESSION_ORIGIN phải là origin frontend hợp lệ');
  }
  const localHttp = url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    process.env.AUTH_SESSION_ALLOW_HTTP_LOCAL === 'true';
  if (url.origin !== origin || url.username || url.password || (url.protocol !== 'https:' && !localHttp)) {
    throw new Error('Phiên chính thức yêu cầu HTTPS; HTTP chỉ cho frontend loopback với AUTH_SESSION_ALLOW_HTTP_LOCAL=true');
  }
  if (!/^[0-9a-f]{64}$/i.test(process.env.ACCESS_TOKEN_SECRET || '')) {
    throw new Error('ACCESS_TOKEN_SECRET phải gồm 64 ký tự hexadecimal');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.toLowerCase() === process.env.ACCESS_TOKEN_SECRET.toLowerCase()) {
    throw new Error('JWT_SECRET phải được giữ riêng và khác ACCESS_TOKEN_SECRET');
  }
  return { origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: localHttp };
}

module.exports = { isSessionEnabled, validateSessionConfig };
