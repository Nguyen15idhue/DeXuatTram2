require('dotenv').config();
const pool = require('../src/utils/db');

async function main() {
  const apply = process.argv.includes('--apply');
  const localHosts = ['localhost', '127.0.0.1', '::1', '[::1]'];
  let origin;
  try { origin = new URL(process.env.AUTH_SESSION_ORIGIN || ''); } catch { throw new Error('AUTH_SESSION_ORIGIN không hợp lệ'); }
  const local = localHosts.includes(origin.hostname) && localHosts.includes(process.env.DB_HOST || 'localhost');
  if (!local && !process.argv.includes('--confirm-production')) {
    throw new Error('Môi trường ngoài loopback yêu cầu --confirm-production.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query("SELECT COUNT(*) AS count FROM auth_password_recoveries WHERE state IN ('CODE','VERIFIED')");
    if (apply) {
      await connection.query(`UPDATE auth_password_recoveries SET state='CANCELLED',otp_hash=NULL,
        claim_id=NULL,lease_until=NULL,updated_at=UTC_TIMESTAMP(3) WHERE state IN ('CODE','VERIFIED')`);
      await connection.commit();
    } else {
      await connection.rollback();
    }
    console.log(JSON.stringify({ applied: apply, openChallenges: rows[0].count }));
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

main().catch(error => {
  console.error('[PasswordRecovery] MAINTENANCE_FAILED', error.code || error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
