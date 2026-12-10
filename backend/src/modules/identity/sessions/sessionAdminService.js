const pool = require('../../../utils/db');
const { isEmailOtpEnabled } = require('../credentials/emailOtpConfig');

class SessionAdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function integer(value, label, { min = 1, max = 2147483647 } = {}) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value)) ||
      !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    throw new SessionAdminError(400, `${label} không hợp lệ`);
  }
  return Number(value);
}

function sessionId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/.test(value)) {
    throw new SessionAdminError(400, 'Mã phiên không hợp lệ');
  }
  return value;
}

const STATE_SQL = `CASE
  WHEN s.revoked_at IS NOT NULL OR u.status <> 'ACTIVE' OR s.token_version <> u.token_version THEN 'REVOKED'
  WHEN s.expires_at <= UTC_TIMESTAMP(3) THEN 'EXPIRED'
  ELSE 'ACTIVE' END`;
const utc = column => `DATE_FORMAT(${column}, '%Y-%m-%dT%H:%i:%s.%fZ')`;

async function list(query, actor) {
  const otpEnabled = isEmailOtpEnabled();
  const stateSql = otpEnabled
    ? `CASE WHEN s.otp_verified_at IS NULL THEN 'REVOKED' ELSE (${STATE_SQL}) END`
    : STATE_SQL;
  const page = integer(query.page ?? 1, 'Trang', { max: 1000000 });
  const limit = integer(query.limit ?? 20, 'Số dòng', { max: 100 });
  const status = query.status ?? 'ACTIVE';
  if (!['ACTIVE', 'REVOKED', 'EXPIRED', 'ALL'].includes(status)) {
    throw new SessionAdminError(400, 'Trạng thái phiên không hợp lệ');
  }
  const search = query.search ?? '';
  if (typeof search !== 'string' || search.length > 100) {
    throw new SessionAdminError(400, 'Tìm kiếm tối đa 100 ký tự');
  }
  const where = [];
  const params = [];
  let account = null;
  if (query.user_id !== undefined) {
    const userId = integer(query.user_id, 'Tài khoản');
    const [users] = await pool.query(
      'SELECT id, full_name, email, role, token_version FROM users WHERE id = ?', [userId]
    );
    if (!users.length) throw new SessionAdminError(404, 'Tài khoản không tồn tại');
    account = users[0];
    where.push('s.user_id = ?');
    params.push(userId);
  }
  if (search.trim()) {
    where.push("(u.full_name LIKE ? ESCAPE '!' OR u.email LIKE ? ESCAPE '!')");
    const term = `%${search.trim().replace(/[!%_]/g, '!$&')}%`;
    params.push(term, term);
  }
  if (status !== 'ALL') {
    where.push(`(${stateSql}) = ?`);
    params.push(status);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = `FROM auth_sessions s JOIN users u ON u.id = s.user_id ${clause}`;
  const [[count]] = await pool.query(`SELECT COUNT(*) AS total ${from}`, params);
  const [rows] = await pool.query(
    `SELECT s.id, s.user_id, u.full_name, u.email, u.role,
       u.token_version AS user_token_version, s.remember,
       ${utc('s.created_at')} AS created_at, ${utc('s.last_activity_at')} AS last_activity_at,
       ${utc('s.expires_at')} AS expires_at, ${utc('s.revoked_at')} AS revoked_at,
       CASE WHEN s.revoked_at IS NULL AND (u.status <> 'ACTIVE' OR s.token_version <> u.token_version)
         THEN 'account_changed' ELSE s.revoke_reason END AS revoke_reason,
       ${stateSql} AS status
       ${otpEnabled ? `,s.auth_method,${utc('s.otp_verified_at')} AS otp_verified_at,
         (s.browser_key_id IS NOT NULL) AS has_browser` : ''}
     ${from} ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit]
  );
  return {
    data: rows.map(row => ({ ...row, remember: Boolean(row.remember), is_current: row.id === actor.sessionId })),
    account,
    pagination: { page, limit, total: count.total, totalPages: Math.ceil(count.total / limit) },
  };
}

async function revoke({ id, userId, expectedVersion }, actor) {
  const targetId = integer(userId, 'Tài khoản');
  const all = id === undefined;
  if (!all) sessionId(id);
  const version = all ? integer(expectedVersion, 'Phiên bản tài khoản', { min: 0 }) : null;
  const connection = await pool.getConnection();
  let result;
  try {
    await connection.beginTransaction();
    const users = new Map();
    for (const userId of [...new Set([actor.id, targetId])].sort((a, b) => a - b)) {
      const [rows] = await connection.query(
        'SELECT id, role, status, token_version FROM users WHERE id = ? FOR UPDATE', [userId]
      );
      if (rows.length) users.set(userId, rows[0]);
    }
    const administrator = users.get(actor.id);
    if (!administrator || administrator.role !== 'SUPER_ADMIN' || administrator.status !== 'ACTIVE' ||
        administrator.token_version !== actor.tokenVersion) {
      throw new SessionAdminError(403, 'Quyền quản lý phiên đã thay đổi. Vui lòng đăng nhập lại');
    }
    if (actor.sessionId) {
      const [active] = await connection.query(
        `SELECT id FROM auth_sessions WHERE id = ? AND user_id = ? AND token_version = ?
         AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE`,
        [actor.sessionId, actor.id, actor.tokenVersion]
      );
      if (!active.length) throw new SessionAdminError(409, 'Phiên thực hiện đã bị thu hồi hoặc hết hạn');
    }
    const target = users.get(targetId);
    if (!target) throw new SessionAdminError(404, 'Tài khoản không tồn tại');
    if (all) {
      if (target.token_version !== version) {
        throw new SessionAdminError(409, 'Tài khoản đã thay đổi. Tải lại và xác nhận lại thao tác');
      }
      await connection.query(
        'UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = ?', [targetId]
      );
    } else {
      const [rows] = await connection.query(
        `SELECT token_version, revoked_at, expires_at > UTC_TIMESTAMP(3) AS is_unexpired
         FROM auth_sessions WHERE id = ? AND user_id = ? FOR UPDATE`, [id, targetId]
      );
      if (!rows.length) throw new SessionAdminError(404, 'Không tìm thấy phiên của tài khoản');
      const session = rows[0];
      if (session.revoked_at || !session.is_unexpired || target.status !== 'ACTIVE' ||
          session.token_version !== target.token_version) {
        throw new SessionAdminError(409, 'Phiên đã hết hạn hoặc bị thu hồi. Vui lòng tải lại');
      }
    }
    const [updated] = await connection.query(
      `UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ?
       WHERE user_id = ? AND revoked_at IS NULL${all ? '' : ' AND id = ?'}`,
      [all ? 'admin_revoke_all' : 'admin_revoke', targetId, ...(all ? [] : [id])]
    );
    result = {
      affected_sessions: updated.affectedRows,
      current_revoked: all ? actor.id === targetId : actor.sessionId === id,
    };
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  console.info('[SessionAdmin]', {
    action: all ? 'revoke_all' : 'revoke_session',
    actor_id: actor.id, user_id: targetId, affected_sessions: result.affected_sessions,
  });
  const audit = require('../security/securityAuditService');
  const recorded = await audit.recordBestEffort({
    actorId: actor.id, userId: targetId, action: all ? 'admin_revoke_all' : 'admin_revoke_session',
  });
  if (!recorded) result.audit_warning = audit.AUDIT_WARNING;
  return result;
}

module.exports = { SessionAdminError, list, revoke };
