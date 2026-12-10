const { getMailConfig } = require('../../../integrations/mail/smtp');

function isEmailOtpEnabled() {
  return process.env.AUTH_EMAIL_OTP_ENABLED === 'true';
}

function getEmailOtpConfig(env = process.env) {
  for (const key of ['AUTH_EMAIL_OTP_ENABLED', 'AUTH_BROWSER_TRUST_ENABLED']) {
    if (env[key] && !['true', 'false'].includes(env[key])) throw new Error(`${key} phải là true hoặc false`);
  }
  if (env.AUTH_EMAIL_OTP_ENABLED !== 'true') {
    if (env.AUTH_BROWSER_TRUST_ENABLED === 'true') throw new Error('Tin cậy trình duyệt yêu cầu bật OTP');
    return null;
  }
  if (env.AUTH_SESSION_ENABLED !== 'true' && env.AUTH_SESSION_LOCAL_TEST !== 'true') {
    throw new Error('OTP yêu cầu chế độ phiên mới');
  }
  if (!/^[a-f0-9]{64}$/i.test(env.OTP_HMAC_SECRET || '') ||
      [env.JWT_SECRET, env.ACCESS_TOKEN_SECRET].some(value =>
        value && value.toLowerCase() === env.OTP_HMAC_SECRET.toLowerCase())) {
    throw new Error('OTP_HMAC_SECRET phải là 64 hex và khác khóa JWT/access');
  }
  if (!getMailConfig(env)) throw new Error('OTP yêu cầu cấu hình SMTP đã bật');
  return { secret: env.OTP_HMAC_SECRET, trustEnabled: env.AUTH_BROWSER_TRUST_ENABLED === 'true' };
}

async function initializeEmailOtpPolicy() {
  const config = getEmailOtpConfig();
  const pool = require('../../../utils/db');
  const [tables] = await pool.query(
    "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='auth_email_otp_policy'"
  );
  if (!tables.length) {
    if (config) throw new Error('Cần áp dụng migration 271 trước khi bật OTP');
    return;
  }
  const [rows] = await pool.query('SELECT enabled_at FROM auth_email_otp_policy WHERE id=1');
  if (!rows.length) throw new Error('Thiếu cấu hình chính sách OTP');
  if (rows[0].enabled_at && !config) throw new Error('DB đã yêu cầu OTP; không được tắt cờ để bỏ qua OTP');
  if (config) {
    await pool.query('SELECT email_version,email_verified_at FROM users LIMIT 0');
    await pool.query('SELECT browser_key_id,otp_verified_at,auth_method FROM auth_sessions LIMIT 0');
    for (const table of ['auth_login_challenges', 'auth_otp_buckets', 'auth_browser_keys', 'auth_browser_trust', 'auth_security_events']) {
      await pool.query(`SELECT 1 FROM ${table} LIMIT 0`);
    }
    await pool.query('UPDATE auth_email_otp_policy SET enabled_at=COALESCE(enabled_at,UTC_TIMESTAMP(3)) WHERE id=1');
  }
}

module.exports = { isEmailOtpEnabled, getEmailOtpConfig, initializeEmailOtpPolicy };
