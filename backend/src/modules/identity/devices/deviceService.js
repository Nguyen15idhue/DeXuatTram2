const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const pool = require('../../../utils/db');

const MAX_DEVICES = 3;
const ACTIVE_LEASE_MINUTES = 10;
const DEVICE_TYPES = new Set(['DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN']);

class DeviceError extends Error {
  constructor(code, message, status = 409, data) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

function newToken() {
  return randomBytes(32).toString('hex');
}

function detectDeviceType(userAgent) {
  const value = typeof userAgent === 'string' ? userAgent : '';
  if (/ipad|tablet|kindle|silk/i.test(value)) return 'TABLET';
  if (/mobile|iphone|ipod|android/i.test(value)) return 'MOBILE';
  return 'DESKTOP';
}

function deviceLabel(type) {
  return ({
    DESKTOP: 'Máy tính',
    MOBILE: 'Điện thoại',
    TABLET: 'Máy tính bảng',
    UNKNOWN: 'Thiết bị cũ',
  })[type] || 'Thiết bị';
}

async function getDevices(connection, userId) {
  const [rows] = await connection.query(
    `SELECT d.id, d.device_type, d.created_at, d.last_seen_at,
            p.lease_until > UTC_TIMESTAMP(3) AS is_active,
            CASE WHEN p.lease_until > UTC_TIMESTAMP(3)
                 THEN DATE_FORMAT(p.lease_until, '%Y-%m-%dT%H:%i:%s.%fZ')
                 ELSE NULL END AS active_until
       FROM auth_devices d
       LEFT JOIN auth_device_presence p ON p.user_id = d.user_id AND p.device_id = d.id
      WHERE d.user_id = ? AND d.revoked_at IS NULL
      ORDER BY d.last_seen_at DESC, d.created_at DESC, d.id DESC`,
    [userId]
  );
  return rows.map(row => ({
    id: row.id,
    type: row.device_type,
    label: deviceLabel(row.device_type),
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    isActive: Boolean(row.is_active),
    activeUntil: row.active_until,
  }));
}

async function getPresence(connection, userId, lock = false) {
  const [rows] = await connection.query(
    `SELECT device_id, lease_until > UTC_TIMESTAMP(3) AS is_active,
            DATE_FORMAT(lease_until, '%Y-%m-%dT%H:%i:%s.%fZ') AS active_until
       FROM auth_device_presence WHERE user_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [userId]
  );
  return rows[0] || null;
}

async function assertNoOtherActiveDevice(connection, userId, deviceId) {
  const presence = await getPresence(connection, userId, true);
  if (presence?.is_active && presence.device_id !== deviceId) {
    const [rows] = await connection.query(
      'SELECT device_type FROM auth_devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
      [presence.device_id, userId]
    );
    throw new DeviceError('DEVICE_IN_USE', 'Tài khoản đang hoạt động trên một thiết bị khác.', 409, {
      activeDevice: rows[0] ? { label: deviceLabel(rows[0].device_type), type: rows[0].device_type } : null,
      activeUntil: presence.active_until,
    });
  }
}

async function pruneInactiveDevices(connection, userId) {
  await connection.query(
    `UPDATE auth_devices d
       JOIN users u ON u.id = d.user_id
        SET d.revoked_at = UTC_TIMESTAMP(3)
      WHERE d.user_id = ? AND d.revoked_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM auth_sessions s
           WHERE s.user_id = d.user_id AND s.device_id = d.id
             AND s.token_version = u.token_version AND s.revoked_at IS NULL
             AND s.expires_at > UTC_TIMESTAMP(3)
        )`,
    [userId]
  );
  await connection.query(
    `DELETE p FROM auth_device_presence p
      JOIN auth_devices d ON d.id = p.device_id
      WHERE p.user_id = ? AND d.revoked_at IS NOT NULL`,
    [userId]
  );
}

async function claimDeviceForLogin(connection, userId, token, type) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token)) throw new TypeError('Invalid device token');
  const deviceType = DEVICE_TYPES.has(type) ? type : 'UNKNOWN';
  const keyHash = digest(token);
  await pruneInactiveDevices(connection, userId);
  const [matches] = await connection.query(
    `SELECT id FROM auth_devices
      WHERE user_id = ? AND device_key_hash = ? AND revoked_at IS NULL
      ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
    [userId, keyHash]
  );
  const existingId = matches[0]?.id || null;
  await assertNoOtherActiveDevice(connection, userId, existingId);
  let deviceId = existingId;
  if (!deviceId) {
    const devices = await getDevices(connection, userId);
    if (devices.length >= MAX_DEVICES) {
      throw new DeviceError('DEVICE_LIMIT_REACHED', 'Đã đăng nhập trên 3 thiết bị. Hãy chọn một thiết bị để đăng xuất.', 409, { devices });
    }
    deviceId = randomUUID().replace(/-/g, '');
    await connection.query(
      `INSERT INTO auth_devices (id, user_id, device_key_hash, device_type, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
      [deviceId, userId, keyHash, deviceType]
    );
  } else {
    await connection.query(
      'UPDATE auth_devices SET device_type = ?, last_seen_at = UTC_TIMESTAMP(3) WHERE id = ? AND user_id = ?',
      [deviceType, deviceId, userId]
    );
  }
  await connection.query(
    `INSERT INTO auth_device_presence (user_id, device_id, last_interaction_at, lease_until)
     VALUES (?, ?, UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE))
     ON DUPLICATE KEY UPDATE device_id = VALUES(device_id),
       last_interaction_at = VALUES(last_interaction_at), lease_until = VALUES(lease_until)`,
    [userId, deviceId, ACTIVE_LEASE_MINUTES]
  );
  return { deviceId, deviceToken: token };
}

async function claimDeviceForActivity(connection, userId, deviceId) {
  if (!deviceId) return;
  const [rows] = await connection.query(
    'SELECT id FROM auth_devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL FOR UPDATE',
    [deviceId, userId]
  );
  if (!rows.length) throw new DeviceError('DEVICE_SESSION_CONFLICT', 'Thiết bị này đã bị đăng xuất.', 401);
  await assertNoOtherActiveDevice(connection, userId, deviceId);
  await connection.query(
    `INSERT INTO auth_device_presence (user_id, device_id, last_interaction_at, lease_until)
     VALUES (?, ?, UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE))
     ON DUPLICATE KEY UPDATE device_id = VALUES(device_id),
       last_interaction_at = VALUES(last_interaction_at), lease_until = VALUES(lease_until)`,
    [userId, deviceId, ACTIVE_LEASE_MINUTES]
  );
  await connection.query('UPDATE auth_devices SET last_seen_at = UTC_TIMESTAMP(3) WHERE id = ?', [deviceId]);
}

async function createLoginReplacement({ userId, tokenVersion, remember, deviceToken, deviceType }) {
  if (!/^[0-9a-f]{64}$/i.test(deviceToken || '') || typeof remember !== 'boolean') {
    throw new TypeError('Invalid device replacement parameters');
  }
  const challengeId = randomUUID().replace(/-/g, '');
  const challengeToken = newToken();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.query('SELECT status, token_version FROM users WHERE id = ? FOR UPDATE', [userId]);
    if (!users.length || users[0].status !== 'ACTIVE' || users[0].token_version !== tokenVersion) {
      throw new DeviceError('SESSION_INVALID', 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại.', 401);
    }
    const devices = await getDevices(connection, userId);
    if (devices.length < MAX_DEVICES) {
      throw new DeviceError('DEVICE_RETRY_LOGIN', 'Số thiết bị đã thay đổi. Vui lòng thử đăng nhập lại.', 409);
    }
    await connection.query(
      `INSERT INTO auth_device_login_challenges
         (id, challenge_hash, user_id, token_version, remember, device_key_hash, device_type, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE))`,
      [challengeId, digest(challengeToken), userId, tokenVersion, remember ? 1 : 0, digest(deviceToken),
        DEVICE_TYPES.has(deviceType) ? deviceType : 'UNKNOWN']
    );
    await connection.commit();
    return { challengeId, challengeToken, devices };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function lockLoginReplacement(connection, challengeId, challengeToken, deviceToken) {
  if (!/^[0-9a-f]{32}$/i.test(challengeId || '') ||
      !/^[0-9a-f]{64}$/i.test(challengeToken || '') ||
      !/^[0-9a-f]{64}$/i.test(deviceToken || '')) {
    throw new DeviceError('DEVICE_CHALLENGE_INVALID', 'Yêu cầu chọn thiết bị không hợp lệ hoặc đã hết hạn.', 401);
  }
  const [rows] = await connection.query(
    `SELECT c.*, c.expires_at > UTC_TIMESTAMP(3) AS is_unexpired,
            u.status AS user_status, u.token_version AS current_token_version
       FROM auth_device_login_challenges c JOIN users u ON u.id = c.user_id
      WHERE c.id = ? FOR UPDATE`,
    [challengeId]
  );
  const challenge = rows[0];
  if (!challenge || challenge.consumed_at || !challenge.is_unexpired ||
      challenge.user_status !== 'ACTIVE' || challenge.token_version !== challenge.current_token_version ||
      !timingSafeEqual(digest(challengeToken), challenge.challenge_hash) ||
      !timingSafeEqual(digest(deviceToken), challenge.device_key_hash)) {
    throw new DeviceError('DEVICE_CHALLENGE_INVALID', 'Yêu cầu chọn thiết bị không hợp lệ hoặc đã hết hạn.', 401);
  }
  return challenge;
}

async function cancelLoginReplacement(challengeId, challengeToken) {
  if (!/^[0-9a-f]{32}$/i.test(challengeId || '') || !/^[0-9a-f]{64}$/i.test(challengeToken || '')) return false;
  const [result] = await pool.query(
    `UPDATE auth_device_login_challenges SET consumed_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND challenge_hash = ? AND consumed_at IS NULL`,
    [challengeId, digest(challengeToken)]
  );
  return result.affectedRows === 1;
}

async function revokeDeviceInTransaction(connection, userId, deviceId) {
  const [devices] = await connection.query(
    'SELECT id FROM auth_devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL FOR UPDATE',
    [deviceId, userId]
  );
  if (!devices.length) throw new DeviceError('DEVICE_NOT_FOUND', 'Thiết bị không còn trong danh sách đăng nhập.', 404);
  await connection.query(
    "UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'device_revoked' WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL",
    [userId, deviceId]
  );
  await connection.query('DELETE FROM auth_device_presence WHERE user_id = ? AND device_id = ?', [userId, deviceId]);
  await connection.query('UPDATE auth_devices SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ?', [deviceId]);
}

async function revokeDevice(userId, deviceId) {
  if (!/^[0-9a-f]{32}$/i.test(deviceId || '')) throw new DeviceError('DEVICE_NOT_FOUND', 'Thiết bị không tồn tại.', 404);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
    await revokeDeviceInTransaction(connection, userId, deviceId);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function listDevices(userId) {
  const [users] = await pool.query('SELECT id FROM users WHERE id = ?', [userId]);
  if (!users.length) throw new DeviceError('SESSION_INVALID', 'Tài khoản không tồn tại.', 401);
  return getDevices(pool, userId);
}

async function deleteExpiredLoginChallenges(limit = 100) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new TypeError('Invalid cleanup limit');
  const [result] = await pool.query(
    'DELETE FROM auth_device_login_challenges WHERE expires_at <= UTC_TIMESTAMP(3) OR consumed_at IS NOT NULL ORDER BY expires_at LIMIT ?',
    [limit]
  );
  return result.affectedRows;
}

async function deleteOldRevokedDevices(limit = 100) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new TypeError('Invalid cleanup limit');
  const [result] = await pool.query(
    `DELETE d FROM auth_devices d
      WHERE d.revoked_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 180 DAY)
        AND NOT EXISTS (SELECT 1 FROM auth_sessions s WHERE s.device_id = d.id)
        AND NOT EXISTS (SELECT 1 FROM auth_device_presence p WHERE p.device_id = d.id)
      ORDER BY d.revoked_at LIMIT ?`,
    [limit]
  );
  return result.affectedRows;
}

module.exports = {
  ACTIVE_LEASE_MINUTES,
  MAX_DEVICES,
  DeviceError,
  detectDeviceType,
  newToken,
  getDevices,
  getPresence,
  assertNoOtherActiveDevice,
  pruneInactiveDevices,
  claimDeviceForLogin,
  claimDeviceForActivity,
  createLoginReplacement,
  lockLoginReplacement,
  cancelLoginReplacement,
  revokeDeviceInTransaction,
  revokeDevice,
  listDevices,
  deleteExpiredLoginChallenges,
  deleteOldRevokedDevices,
};
