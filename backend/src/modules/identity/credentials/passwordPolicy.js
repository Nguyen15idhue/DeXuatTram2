const pool = require('../../../utils/db');

async function getPasswordStatus(userId, connection = pool, lock = false) {
  if (!Number.isSafeInteger(userId) || userId < 1) throw new TypeError('Invalid user ID');
  const [rows] = await connection.query(
    `SELECT p.id AS policy_id, p.password_policy_enabled_at IS NOT NULL AS enabled,
       CASE WHEN p.password_policy_enabled_at IS NULL THEN 0
         ELSE DATE_ADD(COALESCE(u.password_changed_at, p.password_policy_enabled_at), INTERVAL 90 DAY) <= UTC_TIMESTAMP(3)
       END AS expired
     FROM users u LEFT JOIN auth_security_policy p ON p.id = 1
     WHERE u.id = ?${lock ? ' FOR SHARE' : ''}`,
    [userId]
  );
  if (!rows.length) throw Object.assign(new Error('Tài khoản không tồn tại'), { code: 'USER_NOT_FOUND' });
  if (rows[0].policy_id == null) throw new Error('Thiếu cấu hình chính sách mật khẩu');
  return { enabled: !!rows[0].enabled, expired: !!rows[0].expired };
}

module.exports = { getPasswordStatus };
