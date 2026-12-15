const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

module.exports = async function deviceLimitChecks(setup) {
  const pool = require('../src/utils/db');
  const sessions = require('../src/modules/identity/sessions/sessionService');
  const devices = require('../src/modules/identity/devices/deviceService');
  const userId = 80;
  const password = randomBytes(16).toString('hex');
  await setup.query(
    "INSERT INTO users (id, email, phone, password, role, status, token_version) VALUES (?, ?, ?, ?, 'CTV', 'ACTIVE', 0)",
    [userId, `device-test-${userId}@example.test`, `090000${userId}`, password]
  );
  const newDeviceToken = () => randomBytes(32).toString('hex');
  const create = async deviceToken => sessions.createSession(userId, 0, false, false, {
    deviceToken, deviceType: 'DESKTOP',
  });
  const firstToken = newDeviceToken();
  const first = await create(firstToken);
  const [firstRow] = await setup.query('SELECT device_id FROM auth_sessions WHERE id = ?', [first.id]);
  const sameDeviceSession = await create(firstToken);
  const [sameDeviceRow] = await setup.query('SELECT device_id FROM auth_sessions WHERE id = ?', [sameDeviceSession.id]);
  assert.equal(sameDeviceRow[0].device_id, firstRow[0].device_id);

  const secondToken = newDeviceToken();
  await setup.query('UPDATE auth_device_presence SET lease_until = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE user_id = ?', [userId]);
  const second = await create(secondToken);
  const [secondRow] = await setup.query('SELECT device_id FROM auth_sessions WHERE id = ?', [second.id]);

  const thirdToken = newDeviceToken();
  await setup.query('UPDATE auth_device_presence SET lease_until = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE user_id = ?', [userId]);
  const third = await create(thirdToken);
  const [thirdRow] = await setup.query('SELECT device_id FROM auth_sessions WHERE id = ?', [third.id]);

  const fourthToken = newDeviceToken();
  await setup.query('UPDATE auth_device_presence SET lease_until = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE user_id = ?', [userId]);
  await assert.rejects(create(fourthToken), error => {
    assert.equal(error.code, 'DEVICE_LIMIT_REACHED');
    assert.equal(error.loginContext.deviceToken, fourthToken);
    assert.equal(error.data.devices.length, 3);
    return true;
  });

  const pending = await devices.createLoginReplacement({
    userId, tokenVersion: 0, remember: false, deviceToken: fourthToken, deviceType: 'DESKTOP',
  });
  const connection = await pool.getConnection();
  let replacement;
  try {
    await connection.beginTransaction();
    const challenge = await devices.lockLoginReplacement(connection, pending.challengeId, pending.challengeToken, fourthToken);
    await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
    const presence = await devices.getPresence(connection, userId, true);
    assert.equal(presence.device_id, thirdRow[0].device_id);
    await devices.revokeDeviceInTransaction(connection, userId, thirdRow[0].device_id);
    replacement = await sessions.createSessionInTransaction(
      connection, userId, challenge.token_version, false, false,
      { deviceToken: fourthToken, deviceType: challenge.device_type }
    );
    await connection.query(
      'UPDATE auth_device_login_challenges SET consumed_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [challenge.id]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  assert.equal((await devices.listDevices(userId)).length, 3);
  await assert.rejects(sessions.recordActivity(second.token, second.id, userId, 0), {
    code: 'DEVICE_SESSION_CONFLICT',
  });
  await setup.query('UPDATE auth_device_presence SET lease_until = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 SECOND) WHERE user_id = ?', [userId]);
  await sessions.recordActivity(second.token, second.id, userId, 0);
  await assert.rejects(sessions.assertActiveSession(replacement.id, userId, 0), {
    code: 'DEVICE_SESSION_CONFLICT',
  });
};
