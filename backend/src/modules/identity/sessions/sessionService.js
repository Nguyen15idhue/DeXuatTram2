const pool = require('../../../utils/db');
const { createSessionId, createRefreshToken, parseRefreshToken, sameHash } = require('./refreshTokens');
const { getPasswordStatus } = require('../credentials/passwordPolicy');

class SessionError extends Error {
  constructor(code, diagnostic = code) {
    super('Phiên đăng nhập không hợp lệ hoặc đã hết hạn');
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

function refreshGraceSeconds() {
  const raw = Number(process.env.REFRESH_ROTATION_GRACE_SECONDS);
  if (!Number.isFinite(raw)) return 60;
  return Math.min(300, Math.max(0, Math.floor(raw)));
}

function isPreviousRefreshToken(session, hash) {
  return Boolean(session.previous_in_grace) && sameHash(hash, session.previous_refresh_hash);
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

async function getExpiry(connection, id) {
  const [rows] = await connection.query(
    "SELECT DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i:%s.%fZ') AS expires_at_utc FROM auth_sessions WHERE id = ?",
    [id]
  );
  const expiresAt = new Date(rows[0]?.expires_at_utc);
  if (Number.isNaN(expiresAt.getTime())) throw new Error('Invalid session expiry');
  return expiresAt;
}

async function createSessionInTransaction(connection, userId, tokenVersion, remember, enforcePasswordPolicy = false, protection) {
  if (!Number.isSafeInteger(userId) || userId < 1 || !Number.isSafeInteger(tokenVersion) || tokenVersion < 0 || typeof remember !== 'boolean') {
    throw new TypeError('Invalid session parameters');
  }
  const id = createSessionId();
  const token = createRefreshToken(id);
  const hash = parseRefreshToken(token).hash;
  const [users] = await connection.query('SELECT status, token_version FROM users WHERE id = ? FOR UPDATE', [userId]);
  if (!users.length || users[0].status !== 'ACTIVE' || users[0].token_version !== tokenVersion) {
    throw new SessionError('SESSION_INVALID');
  }
  if (enforcePasswordPolicy && (await getPasswordStatus(userId, connection, true)).expired) throw new SessionError('PASSWORD_CHANGE_REQUIRED');
  let device = null;
  if (protection?.deviceToken) {
    try {
      device = await require('../devices/deviceService').claimDeviceForLogin(
        connection, userId, protection.deviceToken, protection.deviceType
      );
    } catch (error) {
      if (error.code === 'DEVICE_LIMIT_REACHED') {
        error.loginContext = {
          userId, tokenVersion, remember, deviceToken: protection.deviceToken,
          deviceType: protection.deviceType,
        };
      }
      throw error;
    }
  }
  await connection.query(
    `INSERT INTO auth_sessions (id, user_id, device_id, token_version, refresh_hash, remember, created_at, last_activity_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY))`,
    [id, userId, device?.deviceId || null, tokenVersion, hash, remember ? 1 : 0, remember ? 30 : 7]
  );
  if (protection?.ip) await require('../security/authAbuseService').clearPair(connection, userId, protection.ip, protection.grantId);
  const expiresAt = await getExpiry(connection, id);
  return { id, token, expiresAt, ...(device ? { deviceToken: device.deviceToken } : {}) };
}

async function createSession(userId, tokenVersion, remember, enforcePasswordPolicy = false, protection) {
  return transaction(connection => createSessionInTransaction(connection, userId, tokenVersion, remember, enforcePasswordPolicy, protection));
}

async function releaseDeviceIfUnused(connection, userId, deviceId) {
  if (!deviceId) return;
  const [rows] = await connection.query(
    `SELECT 1 FROM auth_sessions
      WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL
        AND expires_at > UTC_TIMESTAMP(3) LIMIT 1`,
    [userId, deviceId]
  );
  if (!rows.length) {
    await connection.query('DELETE FROM auth_device_presence WHERE user_id = ? AND device_id = ?', [userId, deviceId]);
    await connection.query(
      'UPDATE auth_devices SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND id = ? AND revoked_at IS NULL',
      [userId, deviceId]
    );
  }
}

async function rotateRefreshToken(token, interacted, enforcePasswordPolicy = false) {
  if (typeof interacted !== 'boolean') throw new TypeError('Invalid activity flag');
  const parsed = parseRefreshToken(token);
  if (!parsed) throw new SessionError('SESSION_INVALID', 'refresh_cookie_invalid');
  const result = await transaction(async connection => {
    const [lookup] = await connection.query('SELECT user_id FROM auth_sessions WHERE id = ?', [parsed.sessionId]);
    if (!lookup.length) return { error: 'SESSION_INVALID', diagnostic: 'session_missing' };
    const [users] = await connection.query('SELECT id, status, token_version FROM users WHERE id = ? FOR UPDATE', [lookup[0].user_id]);
    const graceSeconds = refreshGraceSeconds();
    const [rows] = await connection.query(
      `SELECT *, expires_at > UTC_TIMESTAMP(3) AS is_unexpired,
              (previous_used_at IS NOT NULL AND previous_used_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? SECOND)) AS previous_in_grace
       FROM auth_sessions WHERE id = ? AND user_id = ? FOR UPDATE`,
      [graceSeconds, parsed.sessionId, lookup[0].user_id]
    );
    const session = rows[0];
    if (!session || session.revoked_at || !session.is_unexpired) return {
      error: 'SESSION_INVALID', diagnostic: !session ? 'session_missing' : session.revoked_at ? 'session_revoked' : 'session_expired'
    };
    if (require('../credentials/emailOtpConfig').isEmailOtpEnabled() && !session.otp_verified_at) {
      return { error: 'SESSION_INVALID', diagnostic: 'otp_unverified' };
    }
    if (!users.length || users[0].status !== 'ACTIVE' || users[0].token_version !== session.token_version) {
      await connection.query(
        "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'account_changed' WHERE id = ?",
        [session.id]
      );
      return { error: 'SESSION_INVALID', diagnostic: 'account_changed' };
    }
    let grace = false;
    if (!sameHash(parsed.hash, session.refresh_hash)) {
      grace = isPreviousRefreshToken(session, parsed.hash);
      if (!grace) {
        const [used] = await connection.query(
          'SELECT 1 FROM auth_used_refresh_tokens WHERE session_id = ? AND token_hash = ? FOR UPDATE',
          [session.id, parsed.hash]
        );
        if (used.length) {
          // Race condition giữa nhiều tab: không revoke toàn bộ session.
          // Chỉ từ chối token cũ, client sẽ dùng token mới đã được set qua cookie.
          return { error: 'SESSION_INVALID', diagnostic: 'refresh_token_reused' };
        }
        return { error: 'SESSION_INVALID', diagnostic: 'refresh_hash_mismatch' };
      }
      // Token liền trước còn trong grace: response rotate trước đó có thể đã mất
      // Set-Cookie (timeout/abort). Chấp nhận rotate lại để client tự phục hồi.
    }
    if (enforcePasswordPolicy && (await getPasswordStatus(session.user_id, connection, true)).expired) {
      return { error: 'PASSWORD_CHANGE_REQUIRED' };
    }
    if (session.device_id) {
      try {
        await require('../devices/deviceService').assertNoOtherActiveDevice(connection, session.user_id, session.device_id);
      } catch (error) {
        if (error.code === 'DEVICE_IN_USE') return { error: 'DEVICE_SESSION_CONFLICT', diagnostic: 'another_device_active' };
        throw error;
      }
    }
    const abuse = require('../security/authAbuseService');
    await abuse.consume([abuse.rate('refresh_session', session.id, 30, abuse.MINUTE)], connection);
    const nextToken = createRefreshToken(session.id);
    const nextHash = parseRefreshToken(nextToken).hash;
    await connection.query(
      'INSERT IGNORE INTO auth_used_refresh_tokens (session_id, token_hash, used_at) VALUES (?, ?, UTC_TIMESTAMP(3))',
      [session.id, parsed.hash]
    );
    await connection.query(
      `UPDATE auth_sessions SET previous_refresh_hash = refresh_hash,
       previous_used_at = UTC_TIMESTAMP(3),
       refresh_hash = ?,
       last_activity_at = IF(?, UTC_TIMESTAMP(3), last_activity_at),
       expires_at = IF(?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY), expires_at)
       WHERE id = ?`,
      [nextHash, interacted, interacted, session.remember ? 30 : 7, session.id]
    );
    const expiresAt = await getExpiry(connection, session.id);
    return { id: session.id, userId: session.user_id, tokenVersion: session.token_version, token: nextToken, expiresAt, grace };
  });
  if (result.error) throw new SessionError(result.error, result.diagnostic);
  return result;
}

function parseSessionCredential(token, id, userId, tokenVersion) {
  const parsed = parseRefreshToken(token);
  if (!parsed || parsed.sessionId !== id ||
      !Number.isSafeInteger(userId) || userId < 1 ||
      !Number.isSafeInteger(tokenVersion) || tokenVersion < 0) {
    throw new SessionError('SESSION_INVALID');
  }
  return parsed;
}

async function lockValidSession(connection, parsed, id, userId, tokenVersion, { allowGrace = false } = {}) {
  const [users] = await connection.query(
    'SELECT status, token_version FROM users WHERE id = ? FOR UPDATE', [userId]
  );
  const [rows] = await connection.query(
    `SELECT *, expires_at > UTC_TIMESTAMP(3) AS is_unexpired,
            (previous_used_at IS NOT NULL AND previous_used_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? SECOND)) AS previous_in_grace
     FROM auth_sessions WHERE id = ? AND user_id = ? FOR UPDATE`,
    [refreshGraceSeconds(), id, userId]
  );
  const session = rows[0];
  if (!session) return null;
  const matches = sameHash(parsed.hash, session.refresh_hash);
  const grace = !matches && allowGrace && isPreviousRefreshToken(session, parsed.hash);
  if (session.revoked_at || !session.is_unexpired ||
      (require('../credentials/emailOtpConfig').isEmailOtpEnabled() && !session.otp_verified_at) ||
      !users.length || users[0].status !== 'ACTIVE' ||
      users[0].token_version !== tokenVersion || session.token_version !== tokenVersion ||
      (!matches && !grace)) {
    return null;
  }
  return { session, grace };
}

async function recordActivity(token, id, userId, tokenVersion, enforcePasswordPolicy = false) {
  const parsed = parseSessionCredential(token, id, userId, tokenVersion);
  const result = await transaction(async connection => {
    const locked = await lockValidSession(connection, parsed, id, userId, tokenVersion, { allowGrace: true });
    if (!locked) return null;
    const { session, grace } = locked;
    const abuse = require('../security/authAbuseService');
    await abuse.consume([abuse.rate('activity_session', session.id, 6, abuse.MINUTE)], connection);
    if (enforcePasswordPolicy && (await getPasswordStatus(userId, connection, true)).expired) {
      throw new SessionError('PASSWORD_CHANGE_REQUIRED');
    }
    if (session.device_id) {
      try {
        await require('../devices/deviceService').claimDeviceForActivity(connection, userId, session.device_id);
      } catch (error) {
        if (error.code === 'DEVICE_IN_USE' || error.code === 'DEVICE_SESSION_CONFLICT') {
          throw new SessionError('DEVICE_SESSION_CONFLICT', 'another_device_active');
        }
        throw error;
      }
    }
    if (grace) {
      // Cookie trong browser bị mất bản mới (Set-Cookie của refresh trước không tới).
      // Rotate tại đây để trả cookie mới và tự chữa phiên ngay lần tương tác kế tiếp.
      const nextToken = createRefreshToken(id);
      const nextHash = parseRefreshToken(nextToken).hash;
      await connection.query(
        `UPDATE auth_sessions SET previous_refresh_hash = refresh_hash,
         previous_used_at = UTC_TIMESTAMP(3),
         refresh_hash = ?,
         last_activity_at = UTC_TIMESTAMP(3),
         expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY) WHERE id = ?`,
        [nextHash, session.remember ? 30 : 7, id]
      );
      return { id, token: nextToken, expiresAt: await getExpiry(connection, id), grace: true };
    }
    await connection.query(
      `UPDATE auth_sessions SET last_activity_at = UTC_TIMESTAMP(3),
       expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? DAY) WHERE id = ?`,
      [session.remember ? 30 : 7, id]
    );
    return { id, token: null, expiresAt: await getExpiry(connection, id), grace: false };
  });
  if (!result) throw new SessionError('SESSION_INVALID');
  return result;
}

async function deleteExpiredSessions(limit = 100) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new TypeError('Invalid cleanup limit');
  const [result] = await pool.query(
    'DELETE FROM auth_sessions WHERE expires_at <= UTC_TIMESTAMP(3) ORDER BY expires_at LIMIT ?',
    [limit]
  );
  return result.affectedRows;
}

async function revokeSession(id, userId) {
  if (!/^[0-9a-f]{32}$/.test(id) || !Number.isSafeInteger(userId) || userId < 1) throw new TypeError('Invalid session parameters');
  await transaction(async connection => {
    await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
    await connection.query(
      "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'logout' WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
      [id, userId]
    );
    const [rows] = await connection.query('SELECT device_id FROM auth_sessions WHERE id = ? AND user_id = ?', [id, userId]);
    await releaseDeviceIfUnused(connection, userId, rows[0]?.device_id);
  });
}

async function revokeSessionWithToken(token, id, userId, tokenVersion) {
  const parsed = parseSessionCredential(token, id, userId, tokenVersion);
  const revoked = await transaction(async connection => {
    const locked = await lockValidSession(connection, parsed, id, userId, tokenVersion);
    if (!locked) return false;
    await connection.query(
      "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'logout' WHERE id = ?",
      [id]
    );
    await releaseDeviceIfUnused(connection, userId, locked.session.device_id);
    return true;
  });
  if (!revoked) throw new SessionError('SESSION_INVALID');
}

async function revokeSessionWithCookie(token, expectedId) {
  const parsed = parseRefreshToken(token);
  if (!parsed) throw new SessionError('SESSION_INVALID', 'logout_cookie_invalid');
  if (typeof expectedId !== 'string' || parsed.sessionId !== expectedId) {
    throw new SessionError('SESSION_INVALID', 'logout_session_mismatch');
  }
  const revoked = await transaction(async connection => {
    const [lookup] = await connection.query('SELECT user_id FROM auth_sessions WHERE id = ?', [expectedId]);
    // Phiên đã bị xóa (hết hạn/dọn dữ liệu) thì không còn gì để thu hồi: coi như đăng xuất thành công.
    if (!lookup.length) return true;
    const [users] = await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [lookup[0].user_id]);
    if (!users.length) return true;
    const [rows] = await connection.query(
      `SELECT refresh_hash, revoked_at, device_id
       FROM auth_sessions WHERE id = ? AND user_id = ? FOR UPDATE`,
      [expectedId, lookup[0].user_id]
    );
    const session = rows[0];
    if (!session) return true;
    // Nếu session đã bị revoked trước đó, coi như logout thành công
    if (session.revoked_at) return true;
    // Nếu hash không khớp (cookie cũ sau khi refresh race giữa nhiều tab),
    // vẫn cho phép thu hồi session này thay vì chặn đăng xuất.
    if (!sameHash(parsed.hash, session.refresh_hash)) {
      await connection.query(
        "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'logout_hash_mismatch' WHERE id = ? AND revoked_at IS NULL",
        [expectedId]
      );
      await releaseDeviceIfUnused(connection, lookup[0].user_id, session.device_id);
      return true;
    }
    await connection.query(
      "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'logout' WHERE id = ? AND revoked_at IS NULL",
      [expectedId]
    );
    await releaseDeviceIfUnused(connection, lookup[0].user_id, session.device_id);
    return true;
  });
  if (!revoked) throw new SessionError('SESSION_INVALID', 'logout_session_or_credential_invalid');
}

async function assertActiveSession(id, userId, tokenVersion) {
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) ||
      !Number.isSafeInteger(userId) || userId < 1 || !Number.isSafeInteger(tokenVersion) || tokenVersion < 0) {
    throw new SessionError('SESSION_INVALID');
  }
  const [rows] = await pool.query(
    `SELECT s.device_id,
            p.device_id AS active_device_id,
            (p.lease_until > UTC_TIMESTAMP(3)) AS other_device_active
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN auth_device_presence p ON p.user_id = s.user_id AND p.device_id <> s.device_id
     WHERE s.id = ? AND s.user_id = ? AND s.token_version = ?
       AND u.token_version = s.token_version AND u.status = 'ACTIVE'
       AND s.revoked_at IS NULL AND s.expires_at > UTC_TIMESTAMP(3)
       ${require('../credentials/emailOtpConfig').isEmailOtpEnabled() ? 'AND s.otp_verified_at IS NOT NULL' : ''}`,
    [id, userId, tokenVersion]
  );
  if (!rows.length) throw new SessionError('SESSION_INVALID');
  if (rows[0].device_id && rows[0].other_device_active) {
    throw new SessionError('DEVICE_SESSION_CONFLICT', 'another_device_active');
  }
}

module.exports = { SessionError, refreshGraceSeconds, createSession, createSessionInTransaction, rotateRefreshToken, recordActivity, deleteExpiredSessions, revokeSession, revokeSessionWithToken, revokeSessionWithCookie, assertActiveSession };
