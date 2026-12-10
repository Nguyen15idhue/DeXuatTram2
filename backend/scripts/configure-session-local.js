const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const dotenv = require('dotenv');

const originArgument = process.argv.find(value => value.startsWith('--origin='));
if (!process.argv.includes('--apply') || !originArgument) {
  throw new Error('Dùng: node backend\\scripts\\configure-session-local.js --apply --origin=http://localhost:5173');
}
const origin = originArgument.slice('--origin='.length);
const url = new URL(origin);
if (url.origin !== origin || url.username || url.password || url.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
  throw new Error('Script cấu hình local chỉ nhận origin HTTP loopback');
}
const filename = path.resolve(__dirname, '../../.env');
const original = fs.readFileSync(filename, 'utf8');
const parsed = dotenv.parse(original);
const enableOtp = process.argv.includes('--enable-email-otp');
const enableRecovery = process.argv.includes('--enable-password-recovery');
if (!parsed.JWT_SECRET) throw new Error('Cần giữ JWT_SECRET hiện có để chuyển tiếp JWT cũ');
if (parsed.ACCESS_TOKEN_SECRET &&
    (!/^[0-9a-f]{64}$/i.test(parsed.ACCESS_TOKEN_SECRET) ||
     parsed.ACCESS_TOKEN_SECRET.toLowerCase() === parsed.JWT_SECRET.toLowerCase())) {
  throw new Error('ACCESS_TOKEN_SECRET hiện có không hợp lệ; không tự ghi đè khóa');
}
const updates = {
  AUTH_SESSION_ENABLED: 'true',
  AUTH_SESSION_ORIGIN: origin,
  AUTH_SESSION_ALLOW_HTTP_LOCAL: 'true',
  AUTH_SESSION_LOCAL_TEST: 'false',
  VITE_LOCAL_SESSION_TEST: 'false',
  VITE_LOCAL_SESSION_MANUAL: 'false',
  VITE_AUTH_SESSION_ENABLED: 'true',
  VITE_API_URL: '/api',
  ACCESS_TOKEN_SECRET: parsed.ACCESS_TOKEN_SECRET || randomBytes(32).toString('hex'),
};
if (enableOtp) {
  const { getMailConfig } = require('../src/integrations/mail/smtp');
  if (!getMailConfig(parsed)) throw new Error('Cần bật cấu hình SMTP trước khi bật OTP');
  const secret = parsed.OTP_HMAC_SECRET || randomBytes(32).toString('hex');
  if (!/^[a-f0-9]{64}$/i.test(secret) || [parsed.JWT_SECRET, updates.ACCESS_TOKEN_SECRET].some(value =>
    value.toLowerCase() === secret.toLowerCase())) throw new Error('OTP_HMAC_SECRET không hợp lệ; không tự ghi đè khóa');
  Object.assign(updates, {
    AUTH_EMAIL_OTP_ENABLED: 'true', AUTH_BROWSER_TRUST_ENABLED: 'true', OTP_HMAC_SECRET: secret,
  });
}
if (enableRecovery) {
  const { getPasswordRecoveryConfig } = require('../src/modules/identity/credentials/passwordRecoveryConfig');
  const recoveryUpdates = {
    AUTH_PASSWORD_RECOVERY_ENABLED: 'true',
    PASSWORD_RECOVERY_HMAC_SECRET: parsed.PASSWORD_RECOVERY_HMAC_SECRET || randomBytes(32).toString('hex'),
  };
  getPasswordRecoveryConfig({ ...parsed, ...updates, ...recoveryUpdates });
  Object.assign(updates, recoveryUpdates);
}
const seen = new Set();
const newline = original.includes('\r\n') ? '\r\n' : '\n';
const lines = original.split(/\r?\n/).flatMap(line => {
  const key = /^\s*(?:export\s+)?([A-Z_][A-Z_0-9]*)\s*=/.exec(line)?.[1];
  if (!Object.hasOwn(updates, key)) return [line];
  if (seen.has(key)) return [];
  seen.add(key);
  return [`${key}=${updates[key]}`];
});
for (const [key, value] of Object.entries(updates)) if (!seen.has(key)) lines.push(`${key}=${value}`);
fs.writeFileSync(filename, lines.join(newline), { encoding: 'utf8', mode: 0o600 });
console.log('Đã cấu hình phiên cho Docker local; giữ nguyên JWT_SECRET, DB và các cấu hình khác. Không in khóa.');
