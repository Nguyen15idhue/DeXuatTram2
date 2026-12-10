const { createHmac, randomBytes } = require('node:crypto');
const { getAuthAbuseConfig, normalizeIp, normalizeIdentifier } = require('./authAbuseConfig');

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const LIMIT_ROWS = 250000;
let lastUnavailableLog = 0;

class AuthAbuseError extends Error {
  constructor(status, retryAt) {
    super(status === 429 ? 'Quá nhiều yêu cầu. Vui lòng đợi rồi thử lại.' : 'Bảo vệ đăng nhập tạm thời không khả dụng. Vui lòng thử lại sau.');
    this.status = status;
    this.code = status === 429 ? 'AUTH_RATE_LIMITED' : 'AUTH_PROTECTION_UNAVAILABLE';
    this.data = { retryAt: new Date(retryAt || Date.now() + 2000).toISOString() };
  }
}

function respond(res, error) {
  if (!(error instanceof AuthAbuseError)) return false;
  if (error.status === 503 && Date.now() - lastUnavailableLog >= MINUTE) {
    console.error('[AuthAbuse] PROTECTION_UNAVAILABLE');
    lastUnavailableLog = Date.now();
  }
  res.set('Cache-Control', 'no-store');
  res.set('Retry-After', String(Math.max(1, Math.ceil((Date.parse(error.data.retryAt) - Date.now()) / 1000))));
  return res.status(error.status).json({ success: false, code: error.code, message: error.message, data: error.data });
}

function createAuthAbuseService({ config = getAuthAbuseConfig, pool: suppliedPool } = {}) {
  let pool = suppliedPool;
  let activeWork = 0;
  let activeStore = 0;
  let lastErrorLog = 0;
  const getPool = () => {
    if (!pool) pool = require('../../../utils/db').createBoundedPool({
      connectionLimit: 2, waitForConnections: false, queueLimit: 0, connectTimeout: 2000,
    });
    return pool;
  };
  const digest = (kind, value) => createHmac('sha256', Buffer.from(config().secret, 'hex'))
    .update(JSON.stringify(['AUTH_ABUSE_V1', kind, value])).digest('hex');
  const query = (c, sql, values = []) => c.query({ sql, values, timeout: 3000 });
  const failed = error => {
    if (error instanceof AuthAbuseError) return error;
    if (Date.now() - lastErrorLog > MINUTE) {
      console.error('[AuthAbuse] STORE_UNAVAILABLE', error.code || error.name);
      lastErrorLog = Date.now();
    }
    return new AuthAbuseError(503);
  };

  async function transaction(work, connection) {
    if (!config()) return;
    if (activeStore >= 16) throw new AuthAbuseError(503);
    activeStore++;
    let c = connection;
    try {
      if (!c) {
        c = await getPool().getConnection();
        await query(c, 'SET SESSION innodb_lock_wait_timeout=2');
        await c.beginTransaction();
      }
      const [controls] = await query(c, 'SELECT * FROM auth_abuse_control WHERE id=1 FOR UPDATE');
      const control = controls[0];
      if (!control) throw new Error('ABUSE_SCHEMA_MISSING');
      const tag = Buffer.from(digest('KEY_TAG', 'policy'), 'hex');
      if (control.key_tag && !control.key_tag.equals(tag)) throw new Error('ABUSE_KEY_CHANGED');
      const [[clock]] = await query(c, "SELECT TIMESTAMPDIFF(MICROSECOND,'1970-01-01',UTC_TIMESTAMP(3)) DIV 1000 AS now_ms");
      const now = Number(clock.now_ms);
      if (!Number.isSafeInteger(now)) throw new Error('ABUSE_CLOCK_INVALID');
      const hour = Math.floor(now / HOUR) * HOUR;
      if (Number(control.hour_ms) !== hour) Object.assign(control, { hour_ms: hour, new_subjects: 0 });
      const result = await work({ c, control, now });
      await query(c, 'UPDATE auth_abuse_control SET key_tag=?,detail_rows=?,hour_ms=?,new_subjects=? WHERE id=1',
        [tag, control.detail_rows, control.hour_ms, control.new_subjects]);
      if (!connection) await c.commit();
      if (result instanceof AuthAbuseError) throw result;
      return result;
    } catch (error) {
      if (c && !connection) {
        try { await c.rollback(); }
        catch (rollbackError) { c.destroy(); c = null; console.error('[AuthAbuse] ROLLBACK_FAILED', rollbackError.code || rollbackError.name); }
      }
      throw failed(error);
    } finally {
      if (c && !connection) c.release();
      activeStore--;
    }
  }

  function allocate(tx, count = 1) {
    if (Number(tx.control.detail_rows) + count > LIMIT_ROWS) throw new AuthAbuseError(503);
    tx.control.detail_rows = Number(tx.control.detail_rows) + count;
  }

  async function subject(tx, kind, value) {
    const key = digest(kind, value);
    const [rows] = await query(tx.c, 'SELECT * FROM auth_abuse_subjects WHERE subject_key=UNHEX(?)', [key]);
    let row = rows[0];
    if (!row) {
      if (tx.control.new_subjects >= 5000) throw new AuthAbuseError(503);
      allocate(tx);
      tx.control.new_subjects++;
      await query(tx.c, `INSERT INTO auth_abuse_subjects(subject_key,kind,cycle_ms,touched_ms) VALUES(UNHEX(?),?,?,?)`,
        [key, kind, tx.now, tx.now]);
      row = { version: 1, cycle_ms: tx.now, failures: 0, pending: 0, blocked_until_ms: 0 };
    } else {
      await query(tx.c, 'UPDATE auth_abuse_subjects SET touched_ms=? WHERE subject_key=UNHEX(?)', [tx.now, key]);
    }
    return { ...row, key };
  }

  async function metric(tx, action, outcome) {
    await query(tx.c, `INSERT INTO auth_abuse_metrics(hour_ms,action,outcome) VALUES(?,?,?)
      ON DUPLICATE KEY UPDATE attempts=attempts+1`, [Math.floor(tx.now / HOUR) * HOUR, action, outcome]);
  }

  async function rates(tx, specs) {
    const updates = [];
    let retry = 0;
    for (const spec of specs) {
      const row = await subject(tx, spec.kind, spec.value);
      const [buckets] = await query(tx.c, `SELECT minute_ms,attempts FROM auth_abuse_buckets
        WHERE subject_key=UNHEX(?) AND minute_ms>=? ORDER BY minute_ms`, [row.key, Math.floor((tx.now - spec.window) / MINUTE) * MINUTE]);
      const total = buckets.reduce((sum, item) => sum + item.attempts, 0);
      if (total >= spec.max) {
        let remaining = total;
        let until = tx.now + spec.window;
        for (const item of buckets) {
          remaining -= item.attempts;
          if (remaining < spec.max) { until = Number(item.minute_ms) + spec.window + MINUTE; break; }
        }
        await metric(tx, spec.kind, config().mode === 'enforce' || spec.hard ? 'BLOCKED' : 'WOULD_BLOCK');
        if (config().mode === 'enforce' || spec.hard) retry = Math.max(retry, until);
      }
      updates.push({ key: row.key, exists: buckets.some(item => Number(item.minute_ms) === Math.floor(tx.now / MINUTE) * MINUTE) });
    }
    if (retry) return new AuthAbuseError(429, retry);
    for (const update of updates) {
      if (!update.exists) allocate(tx);
      await query(tx.c, `INSERT INTO auth_abuse_buckets(subject_key,minute_ms,attempts) VALUES(UNHEX(?),?,1)
        ON DUPLICATE KEY UPDATE attempts=attempts+1`, [update.key, Math.floor(tx.now / MINUTE) * MINUTE]);
    }
    return null;
  }

  const consume = (specs, connection) => transaction(tx => rates(tx, specs), connection);
  const rate = (kind, value, max, window, hard = false) => ({ kind, value, max, window, hard });

  async function cycle(tx, kind, value) {
    const row = await subject(tx, kind, value);
    if (Number(row.blocked_until_ms) <= tx.now &&
        (Number(row.blocked_until_ms) > 0 || tx.now - Number(row.cycle_ms) >= 15 * MINUTE)) {
      row.version = Number(row.version) + 1;
      Object.assign(row, { cycle_ms: tx.now, blocked_until_ms: 0, failures: 0, pending: 0 });
      await query(tx.c, `UPDATE auth_abuse_subjects SET cycle_ms=?,version=?,blocked_until_ms=0,failures=0,pending=0 WHERE subject_key=UNHEX(?)`,
        [tx.now, row.version, row.key]);
    }
    return row;
  }

  async function reserveLogin(ip, identifier, userId, grantId) {
    if (!config()) return null;
    const network = normalizeIp(ip);
    const identity = userId ? `user:${userId}` : `identifier:${normalizeIdentifier(identifier)}`;
    return transaction(async tx => {
      const pair = await cycle(tx, 'login_pair', [network, identity, grantId || 'ordinary']);
      const account = grantId ? null : await cycle(tx, 'login_account', identity);
      const spray = await cycle(tx, 'login_spray', network);
      const rows = [
        { row: pair, max: 5, cooldown: MINUTE },
        ...(account ? [{ row: account, max: 20, cooldown: 5 * MINUTE }] : []),
      ];
      let until = Math.max(...[pair, account, spray].filter(Boolean).map(row => Number(row.blocked_until_ms)));
      if (until <= tx.now) until = 0;
      if (until) {
        await metric(tx, 'login', config().mode === 'enforce' ? 'BLOCKED' : 'WOULD_BLOCK');
        if (config().mode === 'enforce') return new AuthAbuseError(429, until);
      }
      if (config().mode === 'enforce' && rows.some(({ row, max }) => row.failures + row.pending >= max)) {
        return new AuthAbuseError(503);
      }
      const subjects = [];
      for (const { row, max, cooldown } of rows) {
        await query(tx.c, 'UPDATE auth_abuse_subjects SET pending=pending+1 WHERE subject_key=UNHEX(?)', [row.key]);
        subjects.push({ key: row.key, version: Number(row.version), max, cooldown });
      }
      const id = randomBytes(16).toString('hex');
      allocate(tx);
      await query(tx.c, `INSERT INTO auth_abuse_reservations(id,subjects,state,expires_ms,created_ms) VALUES(?,?,'PENDING',?,?)`,
        [id, JSON.stringify({ cycles: subjects, spray: spray.key, identity: digest('spray_identity', identity) }), tx.now + MINUTE, tx.now]);
      await metric(tx, 'login', 'ADMITTED');
      return id;
    });
  }

  async function finishInTransaction(tx, ticket, valid) {
    const [rows] = await query(tx.c, 'SELECT * FROM auth_abuse_reservations WHERE id=?', [ticket]);
    if (!rows.length) throw new Error('ABUSE_RESERVATION_INVALID');
    const reservation = rows[0];
    if (reservation.state !== 'PENDING') {
      return reservation.state === (valid ? 'VALID' : 'FAILED') ? null : new AuthAbuseError(503);
    }
    const expiredValid = valid && Number(reservation.expires_ms) <= tx.now;
    if (expiredValid) valid = false;
    const data = typeof reservation.subjects === 'string' ? JSON.parse(reservation.subjects) : reservation.subjects;
    for (const entry of data.cycles) {
      const [states] = await query(tx.c, 'SELECT * FROM auth_abuse_subjects WHERE subject_key=UNHEX(?)', [entry.key]);
      const row = states[0];
      if (!row || Number(row.version) !== entry.version) continue;
      const failures = row.failures + (!valid && tx.now - Number(row.cycle_ms) < 15 * MINUTE ? 1 : 0);
      const blocked = failures >= entry.max && !Number(row.blocked_until_ms) ? tx.now + entry.cooldown : Number(row.blocked_until_ms);
      await query(tx.c, `UPDATE auth_abuse_subjects SET pending=GREATEST(0,pending-1),failures=?,blocked_until_ms=? WHERE subject_key=UNHEX(?)`,
        [failures, blocked, entry.key]);
    }
    if (!valid && tx.now - Number(reservation.created_ms) < 15 * MINUTE) {
      const [existing] = await query(tx.c, 'SELECT 1 FROM auth_abuse_spray WHERE ip_key=UNHEX(?) AND identity_key=UNHEX(?)', [data.spray, data.identity]);
      if (!existing.length) allocate(tx);
      await query(tx.c, `INSERT INTO auth_abuse_spray(ip_key,identity_key,failed_ms) VALUES(UNHEX(?),UNHEX(?),?)
        ON DUPLICATE KEY UPDATE failed_ms=VALUES(failed_ms)`, [data.spray, data.identity, tx.now]);
      const [states] = await query(tx.c, 'SELECT cycle_ms,blocked_until_ms FROM auth_abuse_subjects WHERE subject_key=UNHEX(?)', [data.spray]);
      const [[count]] = await query(tx.c, 'SELECT COUNT(*) AS n FROM auth_abuse_spray WHERE ip_key=UNHEX(?) AND failed_ms>=?',
        [data.spray, Math.max(Number(states[0].cycle_ms), tx.now - 15 * MINUTE)]);
      if (count.n >= 30 && !Number(states[0].blocked_until_ms)) {
        await query(tx.c, 'UPDATE auth_abuse_subjects SET blocked_until_ms=? WHERE subject_key=UNHEX(?)', [tx.now + 5 * MINUTE, data.spray]);
      }
    }
    await query(tx.c, 'UPDATE auth_abuse_reservations SET state=? WHERE id=?', [valid ? 'VALID' : 'FAILED', ticket]);
    await metric(tx, 'password', valid ? 'VALID' : 'INVALID');
    if (expiredValid) return new AuthAbuseError(503);
    return null;
  }

  const finishLogin = (ticket, valid) => !ticket ? Promise.resolve() : transaction(tx => finishInTransaction(tx, ticket, valid));

  async function clearPair(connection, userId, ip, grantId) {
    if (!config() || !ip) return;
    await transaction(async tx => {
      const keys = [digest('login_pair', [normalizeIp(ip), `user:${userId}`, grantId || 'ordinary'])];
      for (const key of keys) {
        await query(tx.c, `UPDATE auth_abuse_subjects SET failures=0,blocked_until_ms=0,cycle_ms=?,version=version+1,pending=0
          WHERE subject_key=UNHEX(?)`, [tx.now, key]);
      }
    }, connection);
  }

  async function work(trusted, callback) {
    if (!config()) return callback();
    if (activeWork >= 2) throw new AuthAbuseError(503);
    activeWork++;
    try {
      await consume([rate('work_all', 'all', 120, MINUTE, true),
        ...(!trusted ? [rate('work_ordinary', 'all', 100, MINUTE, true)] : [])]);
      return await callback();
    } finally { activeWork--; }
  }

  async function reserveMail(connection, purpose, ip, id, generation) {
    if (!config()) return;
    return transaction(async tx => {
      const key = digest('mail_operation', [purpose, id, generation]);
      const [existing] = await query(tx.c, 'SELECT 1 FROM auth_abuse_mail WHERE operation_key=UNHEX(?)', [key]);
      if (existing.length) return;
      const error = await rates(tx, [rate(`mail_${purpose}`, 'all', 100, HOUR, true),
        ...(purpose === 'otp' ? [rate('mail_otp_ip', normalizeIp(ip), 60, HOUR, true)] : [])]);
      if (error) return error;
      allocate(tx);
      await query(tx.c, 'INSERT INTO auth_abuse_mail(operation_key,created_ms) VALUES(UNHEX(?),?)', [key, tx.now]);
      await metric(tx, `mail_${purpose}`, 'RESERVED');
    }, connection);
  }

  async function maintain() {
    if (!config()) return;
    await transaction(async tx => {
      const [pending] = await query(tx.c, "SELECT id FROM auth_abuse_reservations WHERE state='PENDING' AND expires_ms<=? ORDER BY expires_ms LIMIT 25", [tx.now]);
      for (const ticket of pending) await finishInTransaction(tx, ticket.id, false);
      for (const [table, column, cutoff, extra] of [
        ['auth_abuse_buckets', 'minute_ms', tx.now - 2 * DAY, ''],
        ['auth_abuse_mail', 'created_ms', tx.now - 2 * DAY, ''],
        ['auth_abuse_spray', 'failed_ms', tx.now - 2 * DAY, ''],
        ['auth_abuse_reservations', 'created_ms', tx.now - 2 * DAY, " AND state<>'PENDING'"],
      ]) {
        const [result] = await query(tx.c, `DELETE FROM ${table} WHERE ${column}<?${extra} LIMIT 100`, [cutoff]);
        tx.control.detail_rows = Math.max(0, Number(tx.control.detail_rows) - result.affectedRows);
      }
      const [subjects] = await query(tx.c, `SELECT HEX(s.subject_key) AS k FROM auth_abuse_subjects s
        WHERE touched_ms<? AND pending=0 AND blocked_until_ms<? AND NOT EXISTS
        (SELECT 1 FROM auth_abuse_buckets b WHERE b.subject_key=s.subject_key) LIMIT 100`, [tx.now - 2 * DAY, tx.now]);
      for (const row of subjects) {
        await query(tx.c, 'DELETE FROM auth_abuse_subjects WHERE subject_key=UNHEX(?)', [row.k]);
        tx.control.detail_rows = Math.max(0, Number(tx.control.detail_rows) - 1);
      }
      await query(tx.c, 'DELETE FROM auth_abuse_metrics WHERE hour_ms<? LIMIT 100', [tx.now - 30 * DAY]);
    });
  }

  async function initialize() {
    if (!config()) return;
    for (const table of ['auth_abuse_subjects', 'auth_abuse_buckets', 'auth_abuse_reservations', 'auth_abuse_mail', 'auth_abuse_spray', 'auth_abuse_metrics']) {
      await getPool().query(`SELECT * FROM ${table} LIMIT 0`);
    }
    await transaction(async () => {});
  }

  return {
    consume, rate, reserveLogin, finishLogin, clearPair, work, reserveMail, maintain, initialize,
    config, digest,
    close: async () => { if (pool && !suppliedPool) await pool.end(); pool = suppliedPool; },
  };
}

const service = createAuthAbuseService();
module.exports = { ...service, createAuthAbuseService, AuthAbuseError, respond, MINUTE, HOUR, DAY };
