const { getMailConfig } = require('../../../integrations/mail/smtp');

function getPasswordRecoveryConfig(env = process.env) {
  const flag = env.AUTH_PASSWORD_RECOVERY_ENABLED || 'false';
  if (!['true', 'false'].includes(flag)) throw new Error('AUTH_PASSWORD_RECOVERY_ENABLED phải là true hoặc false');
  if (flag === 'false') return null;
  if (env.AUTH_SESSION_ENABLED !== 'true' || env.AUTH_SESSION_LOCAL_TEST === 'true') {
    throw new Error('Khôi phục mật khẩu yêu cầu phiên thông thường');
  }
  const secret = env.PASSWORD_RECOVERY_HMAC_SECRET || '';
  if (!/^[a-f0-9]{64}$/i.test(secret) ||
      [env.JWT_SECRET, env.ACCESS_TOKEN_SECRET, env.OTP_HMAC_SECRET].some(value => value && value.toLowerCase() === secret.toLowerCase())) {
    throw new Error('PASSWORD_RECOVERY_HMAC_SECRET phải riêng và gồm 64 ký tự hex');
  }
  if (!getMailConfig(env)) throw new Error('Khôi phục mật khẩu yêu cầu SMTP');
  return { secret };
}

async function validateRecoverySchema() {
  if (!getPasswordRecoveryConfig()) return;
  const pool = require('../../../utils/db');
  await pool.query('SELECT id,user_id,identifier_hash,token_version,email_version,secret_hash,otp_hash,generation,attempts,state,mail_state,claim_id,lease_until,created_at,updated_at,requested_at,code_expires_at,expires_at,verified_at,proof_expires_at,completed_at FROM auth_password_recoveries LIMIT 0');
  await pool.query('SELECT scope,subject_hash,kind,bucket_start,attempts FROM auth_recovery_buckets LIMIT 0');
  await pool.query('SELECT id,status,password,password_changed_at,token_version,email_version FROM users LIMIT 0');
  const [policy] = await pool.query('SELECT password_policy_enabled_at,legacy_token_cutoff_at FROM auth_security_policy WHERE id=1');
  if (!policy.length) throw new Error('Thiếu chính sách mật khẩu migration 269');
  await pool.query('SELECT user_id,revoked_at,revoke_reason FROM auth_sessions LIMIT 0');
  await pool.query('SELECT session_id,token_hash FROM auth_used_refresh_tokens LIMIT 0');
  await pool.query('SELECT user_id,token_version,consumed_at FROM auth_password_change_challenges LIMIT 0');
  await pool.query('SELECT user_id,token_version,email_version FROM auth_login_challenges LIMIT 0');
  await pool.query('SELECT id,enabled_at FROM auth_email_otp_policy LIMIT 0');
  await pool.query('SELECT user_id,revoked_at FROM auth_browser_trust LIMIT 0');
  await pool.query('SELECT actor_id,user_id,action,outcome,created_at FROM auth_security_events LIMIT 0');
  const [triggers] = await pool.query(`SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema=DATABASE()
    AND event_object_table='users' AND trigger_name IN ('trg_auth_user_password_update','trg_auth_user_email_update')`);
  if (triggers.length !== 2) throw new Error('Thiếu trigger bảo mật migration 269 hoặc 271');
}

module.exports = { getPasswordRecoveryConfig, validateRecoverySchema };
