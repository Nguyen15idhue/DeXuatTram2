const { createHmac, randomInt } = require('node:crypto');
const bcrypt = require('bcryptjs');
const pool = require('../../../utils/db');
const { createSessionId, createRefreshToken, parseRefreshToken, sameHash } = require('../sessions/refreshTokens');
const { getPasswordRecoveryConfig } = require('./passwordRecoveryConfig');
const mail = require('../../../integrations/mail/smtp');
const { phoneVariants } = require('../authentication/phoneVariants');
const abuse = require('../security/authAbuseService');

class RecoveryError extends Error {
  constructor(code, status, message, data) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

const invalid = () => new RecoveryError('RECOVERY_INVALID', 401, 'Yêu cầu không hợp lệ hoặc đã hết hạn.');
const stale = () => new RecoveryError('RECOVERY_STALE', 409, 'Yêu cầu đã thay đổi ở tab khác.');
const invalidCode = () => new RecoveryError('RECOVERY_CODE_INVALID', 400, 'Không thể xác minh mã. Vui lòng kiểm tra hoặc gửi lại.');
const ipLimit = retryAt => new RecoveryError('RECOVERY_RATE_LIMIT', 429, 'Quá nhiều yêu cầu. Vui lòng thử lại sau.', { retryAt });

async function transaction(work) {
  const c = await pool.getConnection();
  let result;
  try {
    await c.beginTransaction();
    result = await work(c);
    await c.commit();
  } catch (error) {
    await c.rollback();
    throw error;
  } finally { c.release(); }
  if (result?.error) throw result.error;
  return result;
}

function hmac(...values) {
  return createHmac('sha256', getPasswordRecoveryConfig().secret).update(JSON.stringify(values)).digest();
}

function normalizeIdentifier(identifier) {
  if (typeof identifier !== 'string') throw new RecoveryError('RECOVERY_INPUT_INVALID', 400, 'Nhập email hoặc số điện thoại hợp lệ.');
  const value = identifier.trim();
  if (value.length > 320) throw new RecoveryError('RECOVERY_INPUT_INVALID', 400, 'Nhập email hoặc số điện thoại hợp lệ.');
  if (/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) return { value: value.toLowerCase(), email: true };
  if (!/^\+?[\d\s().-]+$/.test(value)) throw new RecoveryError('RECOVERY_INPUT_INVALID', 400, 'Nhập email hoặc số điện thoại hợp lệ.');
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('84')) digits = `0${digits.slice(2)}`;
  if (!/^0\d{9,10}$/.test(digits)) throw new RecoveryError('RECOVERY_INPUT_INVALID', 400, 'Nhập email hoặc số điện thoại hợp lệ.');
  return { value: digits, email: false, raw: value };
}

async function lookup(c, identity) {
  let rows;
  if (identity.email) {
    [rows] = await c.query('SELECT id FROM users WHERE email=? LIMIT 2', [identity.value]);
  } else {
    const variants = recoveryPhoneVariants(identity);
    [rows] = await c.query(`SELECT id FROM users WHERE phone IN (${variants.map(() => '?').join(',')}) LIMIT 2`, variants);
  }
  return rows.length === 1 ? rows[0].id : null;
}

function recoveryPhoneVariants(identity) {
  const value = identity.value;
  return [...new Set([...phoneVariants(identity.raw), ...phoneVariants(value), ...phoneVariants(`+84${value.slice(1)}`)])];
}

async function bucketCount(c, scope, subject, kind, interval) {
  const minutes = { day: 1440, hour: 60, five: 5 }[interval];
  await c.query(`INSERT INTO auth_recovery_buckets(scope,subject_hash,kind,bucket_start,attempts)
    VALUES(?,?,?,'9999-12-31 00:00:00',0) ON DUPLICATE KEY UPDATE attempts=attempts`, [scope, subject, kind]);
  const [rows] = await c.query(`SELECT attempts FROM auth_recovery_buckets
    WHERE scope=? AND subject_hash=? AND kind=? AND bucket_start>='2000-01-01'
      AND bucket_start<='9999-12-30' AND bucket_start>=DATE_FORMAT(DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? MINUTE),'%Y-%m-%d %H:%i:00') FOR UPDATE`,
  [scope, subject, kind, minutes]);
  return rows.reduce((sum, row) => sum + row.attempts, 0);
}

async function bucket(c, scope, subject, kind, max, interval) {
  const count = await bucketCount(c, scope, subject, kind, interval);
  if (count >= max) return false;
  await c.query(`INSERT INTO auth_recovery_buckets(scope,subject_hash,kind,bucket_start,attempts)
    VALUES(?,?,?,DATE_FORMAT(UTC_TIMESTAMP(),'%Y-%m-%d %H:%i:00'),1)
    ON DUPLICATE KEY UPDATE attempts=attempts+1`, [scope, subject, kind]);
  return true;
}

async function checkIp(c, ip, kind) {
  return bucket(c, 'IP', hmac('IP', ip || ''), kind, kind === 'SEND' ? 20 : 30, kind === 'SEND' ? 'hour' : 'five');
}

async function sendBudget(c, identifierHash, userId) {
  const checks = [];
  for (const [scope, hash] of [['IDENTIFIER', identifierHash], ...(userId ? [['USER', hmac('USER', userId)]] : [])]) {
    checks.push(await bucket(c, scope, hash, 'SEND_HOUR', 5, 'hour'));
    checks.push(await bucket(c, scope, hash, 'SEND_DAY', 10, 'day'));
  }
  return checks.every(Boolean);
}

async function failBudget(c, challenge) {
  const checks = [];
  for (const [scope, hash] of [['IDENTIFIER', challenge.identifier_hash], ...(challenge.user_id ? [['USER', hmac('USER', challenge.user_id)]] : [])]) {
    checks.push(await bucket(c, scope, hash, 'FAIL_HOUR', 20, 'hour'));
  }
  return checks.every(Boolean);
}

async function failuresExceeded(c, challenge) {
  for (const [scope, hash] of [['IDENTIFIER', challenge.identifier_hash], ...(challenge.user_id ? [['USER', hmac('USER', challenge.user_id)]] : [])]) {
    if (await bucketCount(c, scope, hash, 'FAIL_HOUR', 'hour') >= 20) return true;
  }
  return false;
}

async function enforceIp(ip, kind) {
  await transaction(async c => {
    if (!(await checkIp(c, ip, kind))) {
      const minutes = kind === 'SEND' ? 60 : 5, max = kind === 'SEND' ? 20 : 30;
      const [rows] = await c.query(`SELECT attempts,DATE_FORMAT(bucket_start,'%Y-%m-%dT%H:%i:%sZ') AS start_utc
        FROM auth_recovery_buckets WHERE scope='IP' AND subject_hash=? AND kind=?
        AND bucket_start<='9999-12-30' AND bucket_start>=DATE_FORMAT(DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? MINUTE),'%Y-%m-%d %H:%i:00')
        ORDER BY bucket_start`, [hmac('IP', ip || ''), kind, minutes]);
      let total = rows.reduce((sum, row) => sum + row.attempts, 0);
      let retryAt;
      for (const row of rows) {
        total -= row.attempts;
        if (total < max) {
          retryAt = new Date(Date.parse(row.start_utc) + (minutes + 1) * 60000).toISOString();
          break;
        }
      }
      if (!retryAt) throw new Error('RECOVERY_BUCKET_STATE_INVALID');
      return { error: ipLimit(retryAt) };
    }
  });
}

async function event(c, userId, action, outcome) {
  if (userId) await c.query('INSERT INTO auth_security_events(actor_id,user_id,action,outcome,created_at) VALUES(NULL,?,?,?,UTC_TIMESTAMP(3))', [userId, action, outcome]);
}

function parsedProof(id, token) {
  const parsed = parseRefreshToken(token);
  if (!parsed || parsed.sessionId !== id) throw invalid();
  return parsed;
}

async function lock(c, id, proof, generation, checkVersion = true) {
  const parsed = parsedProof(id, proof);
  const [refs] = await c.query('SELECT user_id FROM auth_password_recoveries WHERE id=?', [id]);
  if (!refs.length) throw invalid();
  let user = null;
  if (refs[0].user_id) {
    const [users] = await c.query('SELECT id,status,email,password,token_version,email_version FROM users WHERE id=? FOR UPDATE', [refs[0].user_id]);
    user = users[0] || null;
  }
  const [rows] = await c.query(`SELECT *,expires_at>UTC_TIMESTAMP(3) AS live,
    code_expires_at>UTC_TIMESTAMP(3) AS code_live,
    proof_expires_at>UTC_TIMESTAMP(3) AS proof_live,
    requested_at<=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) AS can_resend
    FROM auth_password_recoveries WHERE id=? FOR UPDATE`, [id]);
  const challenge = rows[0];
  if (!challenge || !sameHash(parsed.hash, challenge.secret_hash) || !challenge.live ||
      ['CANCELLED', 'EXHAUSTED', 'EXPIRED'].includes(challenge.state) ||
      (['VERIFIED', 'CONSUMED'].includes(challenge.state) && !challenge.proof_live)) throw invalid();
  if (generation !== undefined && (!Number.isSafeInteger(generation) || generation !== challenge.generation)) throw stale();
  if (checkVersion && user && challenge.state !== 'CONSUMED' &&
      (user.status !== 'ACTIVE' || user.token_version !== challenge.token_version || user.email_version !== challenge.email_version)) throw invalid();
  return { user, challenge };
}

async function metadata(c, id) {
  const [rows] = await c.query(`SELECT id AS recoveryId,generation,state AS stage,
    DATE_FORMAT(IF(state IN ('VERIFIED','CONSUMED'),proof_expires_at,code_expires_at),'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,
    DATE_FORMAT(DATE_ADD(requested_at,INTERVAL 60 SECOND),'%Y-%m-%dT%H:%i:%s.%fZ') AS resendAt,
    user_id FROM auth_password_recoveries WHERE id=?`, [id]);
  const { user_id, ...data } = rows[0];
  return { enabled: true, ...data, ...(['VERIFIED', 'CONSUMED'].includes(data.stage) ? { verifiedUserId: user_id } : {}) };
}

async function request(identifier, ip) {
  const identity = normalizeIdentifier(identifier);
  await enforceIp(ip, 'SEND');
  const id = createSessionId();
  const token = createRefreshToken(id);
  await abuse.reserveMail(undefined, 'recovery', ip, id, 1);
  const result = await transaction(async c => {
    const userId = await lookup(c, identity);
    let user;
    if (userId) {
      const [users] = await c.query('SELECT id,status,email,phone,token_version,email_version FROM users WHERE id=? FOR UPDATE', [userId]);
      user = users[0];
    }
    const hash = hmac('IDENTIFIER', identity.value);
    const allowed = await sendBudget(c, hash, user?.id);
    const identityStillMatches = user && (identity.email
      ? String(user.email || '').toLowerCase() === identity.value
      : recoveryPhoneVariants(identity).includes(String(user.phone || '')));
    const eligible = allowed && identityStillMatches && user?.status === 'ACTIVE' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(user.email || '');
    await c.query(`INSERT INTO auth_password_recoveries
      (id,user_id,identifier_hash,token_version,email_version,secret_hash,state,mail_state,created_at,updated_at,requested_at,code_expires_at,expires_at)
      VALUES(?,?,?,?,?,?,'CODE',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),
      DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 MINUTE))`,
    [id, eligible ? user.id : null, hash, eligible ? user.token_version : null, eligible ? user.email_version : null, parseRefreshToken(token).hash, eligible ? 'QUEUED' : 'SKIPPED']);
    if (eligible) await event(c, user.id, 'recovery_request', 'QUEUED');
    return { token, data: await metadata(c, id) };
  });
  return result;
}

async function state(id, token) {
  if (!id) return { enabled: !!getPasswordRecoveryConfig() };
  return transaction(async c => {
    await lock(c, id, token, undefined);
    await abuse.consume([abuse.rate('recovery_state_proof', id, 30, abuse.MINUTE)], c);
    return metadata(c, id);
  });
}

async function resend(id, token, generation, ip) {
  await enforceIp(ip, 'SEND');
  return transaction(async c => {
    const { user, challenge } = await lock(c, id, token, generation);
    if (challenge.state !== 'CODE') throw invalid();
    if (!challenge.can_resend) {
      return { error: new RecoveryError('RECOVERY_COOLDOWN', 429, 'Vui lòng đợi trước khi gửi lại.',
        { retryAt: (await metadata(c, id)).resendAt }) };
    }
    await abuse.reserveMail(c, 'recovery', ip, id, challenge.generation + 1);
    const allowed = await sendBudget(c, challenge.identifier_hash, user?.id);
    await c.query(`UPDATE auth_password_recoveries SET generation=generation+1,otp_hash=NULL,claim_id=NULL,lease_until=NULL,
      mail_state=?,requested_at=UTC_TIMESTAMP(3),updated_at=UTC_TIMESTAMP(3),
      code_expires_at=LEAST(expires_at,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE)) WHERE id=?`,
    [allowed && user ? 'QUEUED' : 'SKIPPED', id]);
    return { data: await metadata(c, id) };
  });
}

async function verify(id, token, generation, code, ip) {
  await enforceIp(ip, 'VERIFY');
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw invalidCode();
  return transaction(async c => {
    const { user, challenge } = await lock(c, id, token, generation);
    if (challenge.state !== 'CODE') throw invalid();
    if (await failuresExceeded(c, challenge)) return { error: invalidCode() };
    const matches = user && challenge.code_live && challenge.mail_state === 'READY' &&
      sameHash(challenge.otp_hash, hmac('PASSWORD_RECOVERY', id, user.id, user.token_version, user.email_version, generation, code));
    if (!matches) {
      await failBudget(c, challenge);
      await c.query(`UPDATE auth_password_recoveries SET state=IF(attempts+1>=5,'EXHAUSTED',state),
        attempts=attempts+1,updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [id]);
      if (challenge.attempts + 1 >= 5) await event(c, user?.id, 'recovery_verify', 'EXHAUSTED');
      return { error: invalidCode() };
    }
    const nextToken = createRefreshToken(id);
    await c.query(`UPDATE auth_password_recoveries SET state='VERIFIED',otp_hash=NULL,secret_hash=?,
      verified_at=UTC_TIMESTAMP(3),proof_expires_at=LEAST(expires_at,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 10 MINUTE)),
      updated_at=UTC_TIMESTAMP(3) WHERE id=?`, [parseRefreshToken(nextToken).hash, id]);
    await event(c, user.id, 'recovery_verify', 'SUCCESS');
    return { token: nextToken, data: await metadata(c, id) };
  });
}

async function confirm(id, token, generation, password, ip) {
  await enforceIp(ip, 'VERIFY');
  if (typeof password !== 'string' || password.length < 6 || password.length > 1024) {
    throw new RecoveryError('PASSWORD_INVALID', 400, 'Mật khẩu mới phải có từ 6 đến 1024 ký tự.');
  }
  const snapshot = await transaction(async c => {
    const { user, challenge } = await lock(c, id, token, generation);
    if (challenge.state === 'CONSUMED') throw new RecoveryError('RECOVERY_ALREADY_COMPLETED', 409, 'Mật khẩu đã được đổi.');
    if (challenge.state !== 'VERIFIED' || !user) throw invalid();
    return user;
  });
  return abuse.work(false, async () => {
    if (await bcrypt.compare(password, snapshot.password)) throw new RecoveryError('PASSWORD_UNCHANGED', 400, 'Mật khẩu mới phải khác mật khẩu hiện tại.');
    const hash = await bcrypt.hash(password, 10);
    return transaction(async c => {
      const { user, challenge } = await lock(c, id, token, generation);
      if (challenge.state === 'CONSUMED') throw new RecoveryError('RECOVERY_ALREADY_COMPLETED', 409, 'Mật khẩu đã được đổi.');
      if (challenge.state !== 'VERIFIED' || !user) throw invalid();
      if (user.password !== snapshot.password) throw invalid();
      await c.query('UPDATE users SET password=?,password_changed_at=UTC_TIMESTAMP(3),token_version=token_version+1,updated_at=NOW() WHERE id=?', [hash, user.id]);
      await c.query("UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3),revoke_reason='PASSWORD_RECOVERY' WHERE user_id=? AND revoked_at IS NULL", [user.id]);
      await c.query('UPDATE auth_browser_trust SET revoked_at=UTC_TIMESTAMP(3),version=version+1 WHERE user_id=? AND revoked_at IS NULL', [user.id]);
      await c.query("UPDATE auth_password_recoveries SET state='CANCELLED',otp_hash=NULL,updated_at=UTC_TIMESTAMP(3) WHERE user_id=? AND id<>? AND state IN ('CODE','VERIFIED')", [user.id, id]);
      await c.query("UPDATE auth_password_recoveries SET state='CONSUMED',completed_at=UTC_TIMESTAMP(3),updated_at=UTC_TIMESTAMP(3) WHERE id=?", [id]);
      await event(c, user.id, 'recovery_completed', 'SUCCESS');
      return { data: await metadata(c, id) };
    });
  });
}

async function cancel(id, token, generation) {
  return transaction(async c => {
    const { user, challenge } = await lock(c, id, token, generation);
    if (!['CODE', 'VERIFIED'].includes(challenge.state)) throw invalid();
    await c.query("UPDATE auth_password_recoveries SET state='CANCELLED',otp_hash=NULL,updated_at=UTC_TIMESTAMP(3) WHERE id=?", [id]);
    await event(c, user?.id, 'recovery_cancelled', 'SUCCESS');
    return { enabled: true, stage: 'CANCELLED' };
  });
}

async function processOne() {
  const [candidates] = await pool.query("SELECT id,user_id FROM auth_password_recoveries WHERE mail_state='QUEUED' AND state='CODE' ORDER BY requested_at,id LIMIT 1");
  if (!candidates.length) return false;
  const { id, user_id: userId } = candidates[0];
  const claim = createSessionId();
  const code = String(randomInt(1000000)).padStart(6, '0');
  const job = await transaction(async c => {
    const [users] = await c.query('SELECT id,status,email,token_version,email_version FROM users WHERE id=? FOR UPDATE', [userId]);
    const [rows] = await c.query(`SELECT *,code_expires_at>UTC_TIMESTAMP(3) AS live FROM auth_password_recoveries WHERE id=? FOR UPDATE`, [id]);
    const user = users[0], row = rows[0];
    if (!row || row.state !== 'CODE' || row.mail_state !== 'QUEUED') return null;
    if (!user || user.status !== 'ACTIVE' || user.token_version !== row.token_version || user.email_version !== row.email_version || !row.live ||
        !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(user.email || '')) {
      await c.query("UPDATE auth_password_recoveries SET mail_state='SKIPPED',updated_at=UTC_TIMESTAMP(3) WHERE id=?", [id]);
      return null;
    }
    await abuse.reserveMail(c, 'recovery', undefined, id, row.generation);
    await c.query(`UPDATE auth_password_recoveries SET otp_hash=?,claim_id=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 2 MINUTE),
      mail_state='PENDING_SEND',updated_at=UTC_TIMESTAMP(3) WHERE id=?`,
    [hmac('PASSWORD_RECOVERY', id, user.id, user.token_version, user.email_version, row.generation, code), claim, id]);
    return { email: user.email, generation: row.generation };
  });
  if (!job) return true;
  let sent = false;
  try {
    await mail.sendMail({ to: job.email, subject: 'TMT-EGREEN - Mã khôi phục mật khẩu',
      text: `Mã khôi phục mật khẩu TMT-EGREEN của bạn: ${code}\nMã có hiệu lực tối đa 5 phút. Không chia sẻ mã này với bất kỳ ai.` });
    sent = true;
  } catch { console.warn('[PasswordRecovery] SMTP_SEND_FAILED'); }
  await transaction(async c => {
    const [users] = await c.query('SELECT id,status,token_version,email_version FROM users WHERE id=? FOR UPDATE', [userId]);
    const user = users[0];
    const [result] = await c.query(`UPDATE auth_password_recoveries SET mail_state=?,otp_hash=IF(?,otp_hash,NULL),claim_id=NULL,lease_until=NULL,updated_at=UTC_TIMESTAMP(3)
      WHERE id=? AND user_id=? AND generation=? AND state='CODE' AND mail_state='PENDING_SEND' AND claim_id=?
      AND code_expires_at>UTC_TIMESTAMP(3) AND lease_until>UTC_TIMESTAMP(3)
      AND token_version=? AND email_version=? AND ?='ACTIVE'`,
    [sent ? 'READY' : 'FAILED', sent, id, userId, job.generation, claim, user?.token_version ?? null, user?.email_version ?? null, user?.status ?? null]);
    if (result.affectedRows && !sent) await event(c, userId, 'recovery_send', 'FAILED');
  });
  return true;
}

async function maintain() {
  const [expiredLeases] = await pool.query(`SELECT id,user_id FROM auth_password_recoveries
    WHERE mail_state='PENDING_SEND' AND lease_until<=UTC_TIMESTAMP(3) ORDER BY lease_until LIMIT 100`);
  for (const row of expiredLeases) {
    await transaction(async c => {
      if (row.user_id) await c.query('SELECT id FROM users WHERE id=? FOR UPDATE', [row.user_id]);
      const [result] = await c.query(`UPDATE auth_password_recoveries
        SET mail_state='SEND_UNCERTAIN',otp_hash=NULL,claim_id=NULL,lease_until=NULL,updated_at=UTC_TIMESTAMP(3)
        WHERE id=? AND mail_state='PENDING_SEND' AND lease_until<=UTC_TIMESTAMP(3)`, [row.id]);
      if (result.affectedRows) await event(c, row.user_id, 'recovery_send', 'UNCERTAIN');
    });
  }
  await pool.query('DELETE FROM auth_recovery_buckets WHERE bucket_start<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 48 HOUR) LIMIT 100');
  const [mutexes] = await pool.query(`SELECT scope,subject_hash,kind FROM auth_recovery_buckets m
    WHERE bucket_start='9999-12-31 00:00:00' AND NOT EXISTS (
      SELECT 1 FROM auth_recovery_buckets b WHERE b.scope=m.scope AND b.subject_hash=m.subject_hash
      AND b.kind=m.kind AND b.bucket_start<>'9999-12-31 00:00:00') LIMIT 100`);
  for (const row of mutexes) {
    await transaction(async c => {
      const params = [row.scope, row.subject_hash, row.kind];
      await c.query("SELECT attempts FROM auth_recovery_buckets WHERE scope=? AND subject_hash=? AND kind=? AND bucket_start='9999-12-31 00:00:00' FOR UPDATE", params);
      const [recent] = await c.query("SELECT 1 FROM auth_recovery_buckets WHERE scope=? AND subject_hash=? AND kind=? AND bucket_start<>'9999-12-31 00:00:00' LIMIT 1 FOR UPDATE", params);
      if (!recent.length) await c.query("DELETE FROM auth_recovery_buckets WHERE scope=? AND subject_hash=? AND kind=? AND bucket_start='9999-12-31 00:00:00'", params);
    });
  }
  await pool.query('DELETE FROM auth_password_recoveries WHERE expires_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 24 HOUR) LIMIT 100');
  await pool.query('DELETE FROM auth_security_events WHERE created_at<DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 90 DAY) LIMIT 100');
}

module.exports = { RecoveryError, normalizeIdentifier, request, state, resend, verify, confirm, cancel, processOne, maintain };
