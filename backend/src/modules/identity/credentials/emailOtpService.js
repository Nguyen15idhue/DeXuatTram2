const { randomInt, createHmac } = require('node:crypto');
const pool = require('../../../utils/db');
const { createSessionId, createRefreshToken, parseRefreshToken, sameHash } = require('../sessions/refreshTokens');
const { getEmailOtpConfig } = require('./emailOtpConfig');
const sessions = require('../sessions/sessionService');
const passwordChanges = require('./passwordChangeService');
const { getPasswordStatus } = require('./passwordPolicy');
const mail = require('../../../integrations/mail/smtp');
const abuse = require('../security/authAbuseService');

class OtpError extends Error {
  constructor(code, message, status = 400, data) {
    super(message);
    Object.assign(this, { code, status, data });
  }
}

async function transaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    if (result?.error) throw result.error;
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

function digest(id, user, generation, code) {
  return createHmac('sha256', getEmailOtpConfig().secret)
    .update(JSON.stringify(['LOGIN', id, user.id, user.token_version, user.email_version, generation, code])).digest();
}

function validateIdentity(id, token) {
  const parsed = parseRefreshToken(token);
  if (!/^[a-f0-9]{32}$/.test(id || '') || !parsed || parsed.sessionId !== id) {
    throw new OtpError('OTP_INVALID', 'Yêu cầu OTP không hợp lệ. Vui lòng đăng nhập lại.', 401);
  }
  return parsed;
}

async function event(connection, userId, action, outcome, actorId = userId) {
  await connection.query(
    'INSERT INTO auth_security_events(actor_id,user_id,action,outcome,created_at) VALUES(?,?,?,?,UTC_TIMESTAMP(3))',
    [actorId, userId, action, outcome]
  );
}

async function userLocked(connection, id) {
  const [users] = await connection.query('SELECT * FROM users WHERE id=? FOR UPDATE', [id]);
  const user = users[0];
  if (!user || user.status !== 'ACTIVE') throw new OtpError('OTP_INVALID', 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại.', 401);
  return user;
}

async function budget(connection, userId, kind, maximum) {
  const format = kind === 'SEND_DAY' ? '%Y-%m-%d 00:00:00' : '%Y-%m-%d %H:00:00';
  const [rows] = await connection.query(
    `SELECT attempts FROM auth_otp_buckets WHERE user_id=? AND kind=? AND bucket_start=DATE_FORMAT(UTC_TIMESTAMP(),?) FOR UPDATE`,
    [userId, kind, format]
  );
  if ((rows[0]?.attempts || 0) >= maximum) return false;
  await connection.query(
    `INSERT INTO auth_otp_buckets(user_id,kind,bucket_start,attempts) VALUES(?,?,DATE_FORMAT(UTC_TIMESTAMP(),?),1)
     ON DUPLICATE KEY UPDATE attempts=attempts+1`, [userId, kind, format]
  );
  return true;
}

async function rateError(connection, userId, message, sending = true) {
  const [[clock]] = await connection.query("SELECT DATE_FORMAT(UTC_TIMESTAMP(3),'%Y-%m-%dT%H:%i:%s.%fZ') AS now_utc");
  let until = Date.parse(clock.now_utc) + 1000;
  const [buckets] = await connection.query(`SELECT kind,attempts,DATE_FORMAT(bucket_start,'%Y-%m-%dT%H:%i:%sZ') AS start_utc
    FROM auth_otp_buckets WHERE user_id=? AND bucket_start>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 DAY)`, [userId]);
  for (const row of buckets) {
    const maximum = row.kind === 'SEND_DAY' ? 10 : row.kind === 'SEND_HOUR' ? 5 : 20;
    if ((sending ? row.kind.startsWith('SEND_') : row.kind === 'FAIL_HOUR') && row.attempts >= maximum) {
      until = Math.max(until, Date.parse(row.start_utc) + (row.kind === 'SEND_DAY' ? 86400000 : 3600000));
    }
  }
  if (sending) {
    const [[last]] = await connection.query(`SELECT DATE_FORMAT(MAX(last_sent_at),'%Y-%m-%dT%H:%i:%s.%fZ') AS last_utc
      FROM auth_login_challenges WHERE user_id=?`, [userId]);
    if (last.last_utc) until = Math.max(until, Date.parse(last.last_utc) + 60000);
  }
  return new OtpError('OTP_RATE_LIMIT', message, 429, { retryAt: new Date(until).toISOString() });
}

async function metadata(connection, challenge, email) {
  const [rows] = await connection.query(
    `SELECT id AS challengeId,generation,
       DATE_FORMAT(expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expiresAt,
       DATE_FORMAT(DATE_ADD(last_sent_at,INTERVAL 60 SECOND),'%Y-%m-%dT%H:%i:%s.%fZ') AS resendAt
     FROM auth_login_challenges WHERE id=?`, [challenge.id]
  );
  const [local, domain] = email.split('@');
  return {
    ...rows[0], maskedEmail: `${local.slice(0, 1)}***@${domain}`,
    trustEnabled: getEmailOtpConfig().trustEnabled,
  };
}

async function lockChallenge(connection, id, parsed, generation) {
  const [lookup] = await connection.query('SELECT user_id FROM auth_login_challenges WHERE id=?', [id]);
  if (!lookup.length) throw new OtpError('OTP_INVALID', 'Yêu cầu OTP không tồn tại. Vui lòng đăng nhập lại.', 401);
  const user = await userLocked(connection, lookup[0].user_id);
  const [rows] = await connection.query(
    `SELECT *,expires_at>UTC_TIMESTAMP(3) AS is_unexpired,
       TIMESTAMPDIFF(MINUTE,created_at,UTC_TIMESTAMP(3)) AS age_minutes,
       last_sent_at<=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) AS can_resend
     FROM auth_login_challenges WHERE id=? FOR UPDATE`, [id]
  );
  const challenge = rows[0];
  if (!sameHash(parsed.hash, challenge.secret_hash) || challenge.token_version !== user.token_version ||
      challenge.email_version !== user.email_version || challenge.consumed_at || challenge.state === 'CANCELLED') {
    throw new OtpError('OTP_INVALID', 'Yêu cầu OTP không còn hiệu lực. Vui lòng đăng nhập lại.', 401);
  }
  if (!Number.isSafeInteger(generation) || generation !== challenge.generation) {
    throw new OtpError('OTP_STALE', 'Mã OTP đã thay đổi ở tab khác. Vui lòng dùng yêu cầu mới nhất.', 409);
  }
  return { user, challenge };
}

async function sendReserved(reserved) {
  try {
    await mail.sendMail({
      to: reserved.email,
      subject: 'TMT-EGREEN - Mã xác thực đăng nhập',
      text: `Mã xác thực đăng nhập TMT-EGREEN của bạn: ${reserved.code}\nMã có hiệu lực 5 phút và chỉ dùng một lần.\nKhông chia sẻ mã này với bất kỳ ai. Nếu bạn không đăng nhập, hãy bỏ qua thư và kiểm tra bảo mật tài khoản.`,
    });
  } catch {
    await transaction(async connection => {
      await userLocked(connection, reserved.userId);
      await connection.query(
        "UPDATE auth_login_challenges SET state='FAILED' WHERE id=? AND generation=? AND state='PENDING_SEND'",
        [reserved.id, reserved.generation]
      );
      await event(connection, reserved.userId, 'otp_send', 'FAILED');
    });
    throw new OtpError('OTP_SEND_FAILED', 'Không thể xác nhận gửi email OTP. Vui lòng gửi lại sau thời gian chờ.', 503, reserved.data);
  }
  await transaction(async connection => {
    const user = await userLocked(connection, reserved.userId);
    const [result] = await connection.query(
      `UPDATE auth_login_challenges SET state='READY'
       WHERE id=? AND generation=? AND state='PENDING_SEND' AND token_version=? AND email_version=?
         AND expires_at>UTC_TIMESTAMP(3)`,
      [reserved.id, reserved.generation, user.token_version, user.email_version]
    );
    if (result.affectedRows !== 1) throw new OtpError('OTP_STALE', 'Yêu cầu đã thay đổi; email vừa gửi không còn hiệu lực.', 409);
    await event(connection, user.id, 'otp_send', 'ACCEPTED');
  });
  return { token: reserved.token, data: reserved.data };
}

async function begin(userSnapshot, remember, ip) {
  const id = createSessionId();
  const token = createRefreshToken(id);
  const parsed = parseRefreshToken(token);
  const code = String(randomInt(1000000)).padStart(6, '0');
  const reserved = await transaction(async connection => {
    const user = await userLocked(connection, userSnapshot.id);
    if (user.password !== userSnapshot.password || user.token_version !== userSnapshot.token_version) {
      throw new OtpError('OTP_INVALID', 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại.', 401);
    }
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(user.email || '')) {
      throw new OtpError('OTP_EMAIL_REQUIRED', 'Email tài khoản chưa hợp lệ. Vui lòng liên hệ quản trị viên.', 403);
    }
    const [recent] = await connection.query(
      'SELECT id FROM auth_login_challenges WHERE user_id=? AND last_sent_at>DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 60 SECOND) LIMIT 1',
      [user.id]
    );
    if (recent.length) throw await rateError(connection, user.id, 'Vui lòng đợi giữa các lần gửi.');
    if (!(await budget(connection, user.id, 'SEND_HOUR', 5)) || !(await budget(connection, user.id, 'SEND_DAY', 10))) {
      return { error: await rateError(connection, user.id, 'Đã hết lượt gửi OTP. Vui lòng thử lại sau.') };
    }
    await abuse.reserveMail(connection, 'otp', ip, id, 1);
    await connection.query(
      `INSERT INTO auth_login_challenges
       (id,user_id,token_version,email_version,secret_hash,otp_hash,remember,state,created_at,last_sent_at,expires_at)
       VALUES(?,?,?,?,?,?,?,'PENDING_SEND',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE))`,
      [id, user.id, user.token_version, user.email_version, parsed.hash, digest(id, user, 1, code), remember ? 1 : 0]
    );
    return { id, token, code, email: user.email, userId: user.id, generation: 1, data: await metadata(connection, { id }, user.email) };
  });
  try { return await sendReserved(reserved); }
  catch (error) {
    if (error instanceof OtpError) error.challengeToken = token;
    throw error;
  }
}

async function resend(id, token, generation, ip) {
  const parsed = validateIdentity(id, token);
  const code = String(randomInt(1000000)).padStart(6, '0');
  const reserved = await transaction(async connection => {
    const { user, challenge } = await lockChallenge(connection, id, parsed, generation);
    if (challenge.attempts >= 5) throw new OtpError('OTP_LOCKED', 'Đã nhập sai quá số lần. Vui lòng đăng nhập lại.', 429);
    if (!challenge.can_resend) throw await rateError(connection, user.id, 'Vui lòng đợi giữa các lần gửi.');
    if (challenge.age_minutes >= 30) {
      throw new OtpError('OTP_EXPIRED', 'Yêu cầu đã hết hạn. Vui lòng đăng nhập lại.', 401);
    }
    if (!(await budget(connection, user.id, 'SEND_HOUR', 5)) || !(await budget(connection, user.id, 'SEND_DAY', 10))) {
      return { error: await rateError(connection, user.id, 'Đã hết lượt gửi OTP. Vui lòng thử lại sau.') };
    }
    const next = generation + 1;
    await abuse.reserveMail(connection, 'otp', ip, id, next);
    await connection.query(
      `UPDATE auth_login_challenges SET generation=?,otp_hash=?,state='PENDING_SEND',last_sent_at=UTC_TIMESTAMP(3),
       expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 5 MINUTE) WHERE id=?`,
      [next, digest(id, user, next, code), id]
    );
    return { id, token, code, email: user.email, userId: user.id, generation: next, data: await metadata(connection, { id }, user.email) };
  });
  return sendReserved(reserved);
}

async function findBrowser(connection, token) {
  const parsed = parseRefreshToken(token);
  if (!parsed) return null;
  const [rows] = await connection.query('SELECT * FROM auth_browser_keys WHERE id=? AND revoked_at IS NULL FOR UPDATE', [parsed.sessionId]);
  return rows.length && sameHash(rows[0].secret_hash, parsed.hash) ? rows[0] : null;
}

async function trustedGrant(connection, user, browserToken) {
  const browser = await findBrowser(connection, browserToken);
  if (!browser) return null;
  const [grants] = await connection.query(
    `SELECT id,verified_at FROM auth_browser_trust WHERE user_id=? AND browser_key_id=? AND revoked_at IS NULL
     AND expires_at>UTC_TIMESTAMP(3) AND token_version=? AND email_version=? FOR UPDATE`,
    [user.id, browser.id, user.token_version, user.email_version]
  );
  return grants.length ? { browser, grant: grants[0] } : null;
}

async function trustedGrantId(userSnapshot, browserToken) {
  if (!getEmailOtpConfig().trustEnabled) return null;
  return transaction(async connection => {
    const user = await userLocked(connection, userSnapshot.id);
    if (user.token_version !== userSnapshot.token_version || user.email_version !== userSnapshot.email_version) return null;
    return (await trustedGrant(connection, user, browserToken))?.grant.id || null;
  });
}

async function authenticateTrusted(userSnapshot, browserToken, remember, enforcePasswordPolicy, ip, device) {
  if (!getEmailOtpConfig().trustEnabled) return null;
  return transaction(async connection => {
    const user = await userLocked(connection, userSnapshot.id);
    if (user.password !== userSnapshot.password || user.token_version !== userSnapshot.token_version) {
      throw new OtpError('OTP_INVALID', 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại.', 401);
    }
    if (enforcePasswordPolicy && (await getPasswordStatus(user.id, connection, true)).expired) return null;
    const trusted = await trustedGrant(connection, user, browserToken);
    if (!trusted) return null;
    const { browser, grant } = trusted;
    let session;
    try {
      session = await sessions.createSessionInTransaction(
        connection, user.id, user.token_version, remember, enforcePasswordPolicy,
        { ip, grantId: grant.id, ...device }
      );
    } catch (error) {
      if (error.code === 'DEVICE_LIMIT_REACHED') return { deviceLimit: error.loginContext };
      throw error;
    }
    await connection.query(
      `UPDATE auth_sessions SET browser_key_id=?,otp_verified_at=(SELECT verified_at FROM auth_browser_trust WHERE id=?),
       auth_method='PASSWORD_TRUSTED' WHERE id=?`,
      [browser.id, grant.id, session.id]
    );
    await event(connection, user.id, 'trusted_login', 'SUCCESS');
    return { ...session, userId: user.id, tokenVersion: user.token_version };
  });
}

async function verify(id, token, generation, code, trustBrowser, browserToken, enforcePasswordPolicy, ip, device) {
  const parsed = validateIdentity(id, token);
  if (typeof code !== 'string' || !/^\d{6}$/.test(code) || typeof trustBrowser !== 'boolean') {
    throw new OtpError('OTP_INVALID', 'Mã OTP phải gồm 6 chữ số.');
  }
  if (trustBrowser && !getEmailOtpConfig().trustEnabled) {
    throw new OtpError('OTP_TRUST_DISABLED', 'Tính năng tin cậy trình duyệt đang tắt. Vui lòng xác minh không kèm tin cậy.');
  }
  return transaction(async connection => {
    const { user, challenge } = await lockChallenge(connection, id, parsed, generation);
    if (challenge.attempts >= 5) throw new OtpError('OTP_LOCKED', 'Đã nhập sai quá số lần. Vui lòng đăng nhập lại.', 429);
    if (!challenge.is_unexpired) throw new OtpError('OTP_EXPIRED', 'Mã OTP đã hết hạn. Vui lòng gửi lại.');
    if (challenge.state !== 'READY') throw new OtpError('OTP_SEND_FAILED', 'Email chưa được xác nhận gửi. Vui lòng gửi lại.', 503);
    if (!sameHash(digest(id, user, generation, code), challenge.otp_hash)) {
      if (!(await budget(connection, user.id, 'FAIL_HOUR', 20))) {
        return { error: await rateError(connection, user.id, 'Đã quá số lần xác minh. Vui lòng thử lại sau.', false) };
      }
      await connection.query('UPDATE auth_login_challenges SET attempts=attempts+1 WHERE id=?', [id]);
      await event(connection, user.id, 'otp_verify', 'INVALID');
      return { error: new OtpError('OTP_INVALID', 'Mã OTP không đúng.') };
    }
    await connection.query('UPDATE users SET email_verified_at=COALESCE(email_verified_at,UTC_TIMESTAMP(3)) WHERE id=?', [user.id]);
    await connection.query("UPDATE auth_login_challenges SET state='CONSUMED',consumed_at=UTC_TIMESTAMP(3) WHERE id=?", [id]);
    if (enforcePasswordPolicy && (await getPasswordStatus(user.id, connection, true)).expired) {
      const passwordChallenge = await passwordChanges.createChallengeInTransaction(connection, user, true);
      await event(connection, user.id, 'otp_verify', 'PASSWORD_CHANGE_REQUIRED');
      return { passwordChallenge };
    }
    let browser = await findBrowser(connection, browserToken);
    let nextBrowserToken;
    if (trustBrowser && getEmailOtpConfig().trustEnabled) {
      if (browser) nextBrowserToken = browserToken;
      if (!browser) {
        const browserId = createSessionId();
        nextBrowserToken = createRefreshToken(browserId);
        await connection.query(
          'INSERT INTO auth_browser_keys(id,secret_hash,created_at) VALUES(?,?,UTC_TIMESTAMP(3))',
          [browserId, parseRefreshToken(nextBrowserToken).hash]
        );
        browser = { id: browserId };
      }
      await connection.query(
        `INSERT INTO auth_browser_trust(id,user_id,browser_key_id,token_version,email_version,created_at,verified_at,expires_at)
         VALUES(?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 DAY))
         ON DUPLICATE KEY UPDATE token_version=VALUES(token_version),email_version=VALUES(email_version),
           verified_at=UTC_TIMESTAMP(3),expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 DAY),revoked_at=NULL,version=version+1`,
        [createSessionId(), user.id, browser.id, user.token_version, user.email_version]
      );
    }
    let session;
    try {
      session = await sessions.createSessionInTransaction(
        connection, user.id, user.token_version, !!challenge.remember, enforcePasswordPolicy, { ip, ...device }
      );
    } catch (error) {
      if (error.code === 'DEVICE_LIMIT_REACHED') {
        return {
          deviceLimit: error.loginContext,
          userId: user.id,
          browserToken: nextBrowserToken,
        };
      }
      throw error;
    }
    await connection.query(
      "UPDATE auth_sessions SET browser_key_id=?,otp_verified_at=UTC_TIMESTAMP(3),auth_method='PASSWORD_OTP' WHERE id=?",
      [browser?.id || null, session.id]
    );
    await event(connection, user.id, 'otp_verify', 'SUCCESS');
    return { ...session, userId: user.id, tokenVersion: user.token_version, browserToken: nextBrowserToken };
  });
}

async function cancel(id, token, generation) {
  const parsed = validateIdentity(id, token);
  await transaction(async connection => {
    await lockChallenge(connection, id, parsed, generation);
    await connection.query("UPDATE auth_login_challenges SET state='CANCELLED' WHERE id=?", [id]);
  });
}

module.exports = { OtpError, begin, resend, verify, cancel, authenticateTrusted, trustedGrantId, findBrowser, event, transaction, userLocked };
