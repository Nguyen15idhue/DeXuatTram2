require('dotenv').config();
const { getEmailOtpConfig } = require('../src/modules/identity/credentials/emailOtpConfig');
const pool = require('../src/utils/db');

async function main() {
  const origin = new URL(process.env.AUTH_SESSION_ORIGIN);
  if (!process.argv.includes('--apply') || !getEmailOtpConfig() ||
      process.env.AUTH_SESSION_ENABLED !== 'true' || process.env.AUTH_SESSION_LOCAL_TEST === 'true' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
    throw new Error('Chỉ chạy --apply khi đã bật OTP/phiên thông thường trên origin loopback.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [policies] = await connection.query('SELECT legacy_revoked_at FROM auth_email_otp_policy WHERE id=1 FOR UPDATE');
    if (!policies.length) throw new Error('Thiếu migration 271.');
    if (policies[0].legacy_revoked_at) {
      await connection.commit();
      console.log('Đã thực hiện chuyển đổi OTP trước đó; không thu hồi lại.');
      return;
    }
    const [users] = await connection.query('UPDATE users SET token_version=token_version+1 ORDER BY id');
    const [sessions] = await connection.query(
      "UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3),revoke_reason='otp_activation' WHERE revoked_at IS NULL"
    );
    await connection.query(
      'UPDATE auth_email_otp_policy SET enabled_at=COALESCE(enabled_at,UTC_TIMESTAMP(3)),legacy_revoked_at=UTC_TIMESTAMP(3) WHERE id=1'
    );
    await connection.commit();
    console.log(JSON.stringify({ activated: true, accountsInvalidated: users.affectedRows, sessionsRevoked: sessions.affectedRows }));
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

main().catch(error => {
  console.error('[EmailOTP] Không thể chuyển đổi local:', error.code || error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
