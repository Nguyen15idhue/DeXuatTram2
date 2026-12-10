const bcrypt = require('bcryptjs');
const pool = require('../../../utils/db');
const { createSessionId, createRefreshToken, parseRefreshToken, sameHash } = require('../sessions/refreshTokens');
const { getPasswordStatus } = require('./passwordPolicy');
const abuse = require('../security/authAbuseService');

class PasswordChangeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function transaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function createChallenge(user) {
  return transaction(connection => createChallengeInTransaction(connection, user));
}

async function createChallengeInTransaction(connection, user, otpVerified = false) {
  const id = createSessionId();
  const token = createRefreshToken(id);
  const hash = parseRefreshToken(token).hash;
  const [users] = await connection.query('SELECT status, token_version, password FROM users WHERE id = ? FOR UPDATE', [user.id]);
  const current = users[0];
  if (!current || current.status !== 'ACTIVE' || current.token_version !== user.token_version || current.password !== user.password) {
    throw new PasswordChangeError('ACCOUNT_CHANGED');
  }
  if (!(await getPasswordStatus(user.id, connection, true)).expired) throw new PasswordChangeError('ACCOUNT_CHANGED');
  await connection.query(
    `INSERT INTO auth_password_change_challenges (id, user_id, token_version, secret_hash, created_at, expires_at)
     VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE))`,
    [id, user.id, user.token_version, hash]
  );
  if (otpVerified) await connection.query('UPDATE auth_password_change_challenges SET otp_verified_at=UTC_TIMESTAMP(3) WHERE id=?', [id]);
  const [rows] = await connection.query(
    "SELECT DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expires_at_utc FROM auth_password_change_challenges WHERE id = ?",
    [id]
  );
  const expiresAt = new Date(rows[0].expires_at_utc);
  if (Number.isNaN(expiresAt.getTime())) throw new Error('Invalid challenge expiry');
  return { id, token, expiresAt };
}

async function changePassword(token, expectedId, newPassword) {
  const parsed = parseRefreshToken(token);
  if (!parsed || typeof expectedId !== 'string' || parsed.sessionId !== expectedId) {
    throw new PasswordChangeError('CHALLENGE_INVALID');
  }
  if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 1024) {
    throw new PasswordChangeError('PASSWORD_INVALID');
  }
  const validate = async connection => {
    const [lookup] = await connection.query('SELECT user_id FROM auth_password_change_challenges WHERE id = ?', [expectedId]);
    if (!lookup.length) throw new PasswordChangeError('CHALLENGE_INVALID');
    const [users] = await connection.query('SELECT id, status, token_version, password FROM users WHERE id = ? FOR UPDATE', [lookup[0].user_id]);
    const [rows] = await connection.query(
      `SELECT *, expires_at > UTC_TIMESTAMP(3) AS is_unexpired FROM auth_password_change_challenges
       WHERE id = ? AND user_id = ? FOR UPDATE`, [expectedId, lookup[0].user_id]
    );
    const user = users[0];
    const challenge = rows[0];
    if (!user || user.status !== 'ACTIVE' || !challenge || challenge.consumed_at || !challenge.is_unexpired ||
        (require('./emailOtpConfig').isEmailOtpEnabled() && !challenge.otp_verified_at) ||
        user.token_version !== challenge.token_version || !sameHash(parsed.hash, challenge.secret_hash)) {
      throw new PasswordChangeError('CHALLENGE_INVALID');
    }
    if (!(await getPasswordStatus(user.id, connection, true)).expired) throw new PasswordChangeError('CHALLENGE_INVALID');
    return user;
  };
  const snapshot = await transaction(validate);
  await abuse.work(false, async () => {
    if (await bcrypt.compare(newPassword, snapshot.password)) throw new PasswordChangeError('PASSWORD_UNCHANGED');
    const newHash = await bcrypt.hash(newPassword, 10);
    await transaction(async connection => {
      const current = await validate(connection);
      if (current.password !== snapshot.password) throw new PasswordChangeError('ACCOUNT_CHANGED');
      await connection.query(
        'UPDATE users SET password = ?, token_version = token_version + 1, updated_at = NOW() WHERE id = ?',
        [newHash, current.id]
      );
      await connection.query('UPDATE auth_password_change_challenges SET consumed_at = UTC_TIMESTAMP(3) WHERE id = ?', [expectedId]);
    });
  });
  const audit = require('../security/securityAuditService');
  const recorded = await audit.recordBestEffort({ actorId: snapshot.id, userId: snapshot.id, action: 'password_change' });
  return recorded ? {} : { audit_warning: audit.AUDIT_WARNING };
}

async function deleteExpiredChallenges(limit = 100) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new TypeError('Invalid cleanup limit');
  const [result] = await pool.query(
    'DELETE FROM auth_password_change_challenges WHERE expires_at <= UTC_TIMESTAMP(3) ORDER BY expires_at LIMIT ?', [limit]
  );
  return result.affectedRows;
}

module.exports = { PasswordChangeError, createChallenge, createChallengeInTransaction, changePassword, deleteExpiredChallenges };
