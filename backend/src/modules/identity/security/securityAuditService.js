const pool = require('../../../utils/db');
const { getAuthAbuseConfig } = require('./authAbuseConfig');

const ACTIONS = new Set([
  'otp_send', 'otp_verify', 'trusted_login', 'browser_revoke',
  'recovery_request', 'recovery_verify', 'recovery_completed',
  'recovery_cancelled', 'recovery_send',
  'admin_revoke_session', 'admin_revoke_all', 'refresh_reuse',
  'password_change', 'password_reset', 'account_locked', 'account_unlocked', 'role_changed',
  'login_success',
]);
const WRITABLE_ACTIONS = new Set([
  'admin_revoke_session', 'admin_revoke_all', 'refresh_reuse',
  'password_change', 'password_reset', 'account_locked', 'account_unlocked', 'role_changed',
  'login_success',
]);
const AUDIT_WARNING = 'Thao tác đã hoàn tất nhưng không ghi được nhật ký bảo mật. Liên hệ quản trị hệ thống; không thực hiện lại thao tác.';
let writePool;
let lastWriteError = 0;

function positiveInteger(value, name, maximum) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) ||
      Number(value) < 1 || Number(value) > maximum) {
    const error = new Error(`${name} không hợp lệ`);
    error.status = 400;
    throw error;
  }
  return Number(value);
}

function date(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    const error = new Error(`${name} không hợp lệ`);
    error.status = 400;
    throw error;
  }
  return value;
}

async function listEvents(query, db = pool) {
  const page = positiveInteger(query.page ?? 1, 'Trang', 1000000);
  const limit = positiveInteger(query.limit ?? 20, 'Số dòng', 100);
  const conditions = ['e.created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY)'];
  const params = [];
  if (query.action) {
    if (!ACTIONS.has(query.action)) {
      const error = new Error('Loại sự kiện không hợp lệ');
      error.status = 400;
      throw error;
    }
    conditions.push('e.action = ?');
    params.push(query.action);
  }
  if (query.user_id) {
    conditions.push('e.user_id = ?');
    params.push(positiveInteger(query.user_id, 'Tài khoản', 2147483647));
  }
  if (query.from) {
    conditions.push('e.created_at >= ?');
    params.push(`${date(query.from, 'Ngày bắt đầu')} 00:00:00`);
  }
  if (query.to) {
    conditions.push('e.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
    params.push(`${date(query.to, 'Ngày kết thúc')} 00:00:00`);
  }
  if (query.from && query.to && query.from > query.to) {
    const error = new Error('Ngày bắt đầu phải trước ngày kết thúc');
    error.status = 400;
    throw error;
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const [[count]] = await db.query(`SELECT COUNT(*) AS total FROM auth_security_events e ${where}`, params);
  const [rows] = await db.query(
    `SELECT e.id, e.user_id, u.full_name AS user_name,
       CASE WHEN e.action IN ('admin_revoke_session','admin_revoke_all','browser_revoke',
         'password_change','password_reset','account_locked','account_unlocked','role_changed','login_success')
         THEN e.actor_id ELSE NULL END AS actor_id,
       e.action, e.outcome, DATE_FORMAT(e.created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at
     FROM auth_security_events e LEFT JOIN users u ON u.id = e.user_id
     ${where} ORDER BY e.created_at DESC, e.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit]
  );
  const total = Number(count.total);
  return { data: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function metrics(db = pool, config = getAuthAbuseConfig()) {
  if (!config) return { enabled: false, mode: null, data: [] };
  const [rows] = await db.query(
    `SELECT action, outcome, SUM(attempts) AS attempts FROM auth_abuse_metrics
     WHERE hour_ms >= (TIMESTAMPDIFF(MICROSECOND, '1970-01-01', UTC_TIMESTAMP(3)) DIV 1000) - 86400000
     GROUP BY action, outcome ORDER BY action, outcome`
  );
  return { enabled: true, mode: config.mode, data: rows };
}

async function listAlerts(query, db = pool) {
  const page = positiveInteger(query.page ?? 1, 'Trang', 1000000);
  const limit = positiveInteger(query.limit ?? 20, 'Số dòng', 100);
  const status = query.status ?? 'OPEN';
  if (!['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'ALL'].includes(status)) {
    const error = new Error('Trạng thái cảnh báo không hợp lệ');
    error.status = 400;
    throw error;
  }
  const state = "COALESCE(r.state, 'OPEN')";
  const from = `FROM auth_security_events e
    LEFT JOIN users u ON u.id = e.user_id
    LEFT JOIN security_alert_reviews r ON r.event_id = e.id
      AND r.version = (SELECT MAX(last_review.version) FROM security_alert_reviews last_review WHERE last_review.event_id = e.id)
    WHERE e.action IN ('admin_revoke_all', 'refresh_reuse')
      AND e.created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY)`;
  const filter = status === 'ALL' ? '' : ` AND ${state} = ?`;
  const params = status === 'ALL' ? [] : [status];
  const [[count]] = await db.query(`SELECT COUNT(*) AS total ${from}${filter}`, params);
  const [rows] = await db.query(
    `SELECT e.id, e.action, e.user_id, u.full_name AS user_name,
       CASE WHEN e.action = 'admin_revoke_all' THEN e.actor_id ELSE NULL END AS actor_id,
       DATE_FORMAT(e.created_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
       ${state} AS state, COALESCE(r.version, 0) AS version
     ${from}${filter} ORDER BY e.created_at DESC, e.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit]
  );
  const total = Number(count.total);
  return { data: rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function reviewAlert(id, input, actorId, db = pool) {
  const eventId = positiveInteger(id, 'Cảnh báo', Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(actorId) || actorId < 1 ||
      !['ACKNOWLEDGED', 'RESOLVED'].includes(input.state) ||
      !Number.isSafeInteger(input.expected_version) || input.expected_version < 0 ||
      input.expected_version >= 4294967295) {
    const error = new Error('Trạng thái hoặc phiên bản không hợp lệ');
    error.status = 400;
    throw error;
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [events] = await connection.query(
      `SELECT id FROM auth_security_events WHERE id = ?
       AND action IN ('admin_revoke_all', 'refresh_reuse')
       AND created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 90 DAY) FOR UPDATE`, [eventId]
    );
    if (!events.length) {
      const error = new Error('Không tìm thấy cảnh báo');
      error.status = 404;
      throw error;
    }
    const [reviews] = await connection.query(
      'SELECT state, version FROM security_alert_reviews WHERE event_id = ? ORDER BY version DESC LIMIT 1', [eventId]
    );
    const currentVersion = reviews[0]?.version ?? 0;
    if (currentVersion !== input.expected_version || reviews[0]?.state === 'RESOLVED' ||
        (reviews[0]?.state === 'ACKNOWLEDGED' && input.state === 'ACKNOWLEDGED')) {
      const error = new Error('Cảnh báo đã thay đổi. Vui lòng tải lại');
      error.status = 409;
      throw error;
    }
    const version = currentVersion + 1;
    await connection.query(
      `INSERT INTO security_alert_reviews(event_id,version,state,actor_id,created_at)
       VALUES(?,?,?,?,UTC_TIMESTAMP(3))`, [eventId, version, input.state, actorId]
    );
    await connection.commit();
    return { state: input.state, version };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function recordBestEffort({ actorId = null, userId, action }, db) {
  if (!WRITABLE_ACTIONS.has(action) || !Number.isSafeInteger(userId) || userId < 1 ||
      (actorId !== null && (!Number.isSafeInteger(actorId) || actorId < 1))) {
    throw new TypeError('Invalid security audit event');
  }
  try {
    if (!db) {
      if (!writePool) writePool = pool.createBoundedPool({
        connectionLimit: 2, waitForConnections: false, queueLimit: 0, connectTimeout: 2000,
      });
      db = writePool;
    }
    await db.query({
      sql: `INSERT INTO auth_security_events(actor_id,user_id,action,outcome,created_at)
            VALUES(?,?,?,'SUCCESS',UTC_TIMESTAMP(3))`,
      values: [actorId, userId, action],
      timeout: 2000,
    });
    return true;
  } catch (error) {
    if (Date.now() - lastWriteError >= 60000) {
      console.error('[SecurityAudit] Không ghi được sự kiện:', error.code || error.name);
      lastWriteError = Date.now();
    }
    return false;
  }
}

async function close() {
  if (!writePool) return;
  const current = writePool;
  writePool = undefined;
  await current.end();
}

module.exports = { listEvents, metrics, listAlerts, reviewAlert, recordBestEffort, close, AUDIT_WARNING };
