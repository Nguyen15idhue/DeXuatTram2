const pool = require('../../../utils/db');
const { isLocalSessionEnabled } = require('./localSessionConfig');

async function initializeSessionPolicy() {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('SELECT id FROM auth_sessions LIMIT 0');
    await connection.query('SELECT session_id FROM auth_used_refresh_tokens LIMIT 0');
    await connection.query('SELECT id FROM auth_password_change_challenges LIMIT 0');
    await connection.query('SELECT password_changed_at FROM users LIMIT 0');
    const [rows] = await connection.query('SELECT id FROM auth_security_policy WHERE id = 1 FOR UPDATE');
    if (!rows.length) throw new Error('Thiếu cấu hình chính sách phiên; cần áp dụng migration 268–270');
    await connection.query(
      `UPDATE auth_security_policy SET
       legacy_token_cutoff_at = COALESCE(legacy_token_cutoff_at, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 DAY)),
       password_policy_enabled_at = COALESCE(password_policy_enabled_at, UTC_TIMESTAMP(3))
       WHERE id = 1`
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getLegacyTransition() {
  const [rows] = await pool.query(
    `SELECT DATE_FORMAT(legacy_token_cutoff_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS cutoff,
       CASE WHEN legacy_token_cutoff_at IS NULL THEN 0
         ELSE UTC_TIMESTAMP(3) >= legacy_token_cutoff_at
       END AS expired
     FROM auth_security_policy WHERE id = 1`
  );
  if (!rows.length) throw new Error('Thiếu cấu hình chuyển tiếp phiên');
  return { cutoff: rows[0].cutoff, expired: !!rows[0].expired };
}

async function startLocalLegacyTransition() {
  if (!isLocalSessionEnabled()) throw new Error('Chuyển tiếp thử nghiệm chỉ dùng trong chế độ local');
  await pool.query(
    `UPDATE auth_security_policy
     SET legacy_token_cutoff_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 DAY)
     WHERE id = 1 AND legacy_token_cutoff_at IS NULL`
  );
  return getLegacyTransition();
}

module.exports = { getLegacyTransition, startLocalLegacyTransition, initializeSessionPolicy };
