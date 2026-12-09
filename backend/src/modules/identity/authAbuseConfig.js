const { isIP } = require('node:net');
const { ipKeyGenerator } = require('express-rate-limit');

function getAuthAbuseConfig(env = process.env) {
  const mode = env.AUTH_ABUSE_MODE;
  if (mode === undefined || mode === '') return null;
  if (!['observe', 'enforce'].includes(mode)) throw new Error('AUTH_ABUSE_MODE phải là observe hoặc enforce');
  const secret = env.AUTH_ABUSE_HMAC_SECRET || '';
  if (!/^[a-f0-9]{64}$/i.test(secret) ||
      [env.JWT_SECRET, env.ACCESS_TOKEN_SECRET, env.OTP_HMAC_SECRET, env.PASSWORD_RECOVERY_HMAC_SECRET]
        .some(value => value && value.toLowerCase() === secret.toLowerCase())) {
    throw new Error('AUTH_ABUSE_HMAC_SECRET phải riêng và gồm 64 ký tự hex');
  }
  if (env.NODE_ENV === 'production' &&
      (typeof env.AUTH_TRUST_PROXY !== 'string' || !env.AUTH_TRUST_PROXY.trim())) {
    throw new Error('Phải cấu hình AUTH_TRUST_PROXY theo topology production đã xác minh');
  }
  let trustProxy;
  try { trustProxy = JSON.parse(env.AUTH_TRUST_PROXY || '[]'); }
  catch { throw new Error('AUTH_TRUST_PROXY phải là JSON array địa chỉ IP/CIDR'); }
  if (!Array.isArray(trustProxy) || trustProxy.length > 32 || trustProxy.some(value => {
    if (typeof value !== 'string') return true;
    const parts = value.split('/');
    const family = isIP(parts[0]);
    return !family || parts.length > 2 || (parts.length === 2 &&
      (!/^\d+$/.test(parts[1]) || Number(parts[1]) === 0 || Number(parts[1]) > (family === 4 ? 32 : 128)));
  })) throw new Error('AUTH_TRUST_PROXY chỉ nhận địa chỉ IP/CIDR, không nhận hop count hoặc trust-all');
  return { mode, secret, trustProxy };
}

function normalizeIp(ip) {
  const family = typeof ip === 'string' ? isIP(ip) : 0;
  if (family === 4) return ip;
  if (family !== 6) throw new TypeError('Địa chỉ IP không hợp lệ');
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/i.exec(canonical);
  if (mapped) {
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return ipKeyGenerator(canonical, 56);
}

function normalizeIdentifier(identifier) {
  if (typeof identifier !== 'string' || Buffer.byteLength(identifier) > 1280) throw new TypeError('Định danh không hợp lệ');
  const value = identifier.trim().toLowerCase();
  if (value.includes('@')) return value;
  if (/^\+?[\d\s().-]+$/.test(value)) {
    let digits = value.replace(/\D/g, '');
    if (digits.startsWith('84') && digits.length > 9) digits = `0${digits.slice(2)}`;
    if (!digits.startsWith('0') && /^\d{9,10}$/.test(digits)) digits = `0${digits}`;
    return digits;
  }
  return value;
}

module.exports = { getAuthAbuseConfig, normalizeIp, normalizeIdentifier };
