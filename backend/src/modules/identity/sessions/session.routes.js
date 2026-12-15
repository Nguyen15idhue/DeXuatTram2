const express = require('express');
const { randomUUID } = require('node:crypto');
const { validateLogin, validateRegister, validateEmail, validateFullName, validatePassword } = require('../../../middlewares/validators');
const { requireAuth } = require('../../../middlewares/auth');
const { sessionLoginLimiter, sessionRefreshLimiter, sessionActivityLimiter, sessionLogoutLimiter, sessionPasswordLimiter } = require('../../../middlewares/rateLimits');
const authService = require('../authentication/auth.service');
const sessions = require('./sessionService');
const passwordChanges = require('../credentials/passwordChangeService');
const { getPasswordStatus } = require('../credentials/passwordPolicy');
const pool = require('../../../utils/db');
const { signAccessToken, ACCESS_LIFETIME_SECONDS } = require('./accessTokens');
const { parseRefreshToken } = require('./refreshTokens');
const { isEmailOtpEnabled } = require('../credentials/emailOtpConfig');
const otp = require('../credentials/emailOtpService');
const abuse = require('../security/authAbuseService');
const protection = require('../security/authAbuse.middleware');
const devices = require('../devices/deviceService');

const COOKIE_NAME = 'tmt_refresh';
const CHALLENGE_COOKIE_NAME = 'tmt_password_change';
const COOKIE_PATH = '/api/auth/session';

function createSessionRoutes({ origin, secret, allowInsecureLocal = false, enforcePasswordPolicy = false }) {
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.origin !== origin || parsedOrigin.username || parsedOrigin.password ||
      (parsedOrigin.protocol !== 'https:' &&
       !(allowInsecureLocal && (process.env.NODE_ENV !== 'production' || process.env.AUTH_SESSION_ALLOW_HTTP_LOCAL === 'true') &&
         parsedOrigin.protocol === 'http:' &&
         ['localhost', '127.0.0.1', '[::1]'].includes(parsedOrigin.hostname)))) {
    throw new Error('Origin phiên đăng nhập không hợp lệ');
  }
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('ACCESS_TOKEN_SECRET phải gồm 64 ký tự hexadecimal');
  }
  const cookieOptions = {
    httpOnly: true,
    secure: parsedOrigin.protocol === 'https:',
    sameSite: 'strict',
    path: COOKIE_PATH,
  };
  const browserCookieOptions = { ...cookieOptions, path: '/' };
  const localCookies = parsedOrigin.protocol === 'http:';
  const otpCookieName = localCookies ? 'tmt_login_local' : '__Host-tmt_login';
  const browserCookieName = localCookies ? 'tmt_browser_local' : '__Host-tmt_browser';
  const deviceCookieName = localCookies ? 'tmt_device_local' : '__Host-tmt_device';
  const pendingDeviceCookieName = localCookies ? 'tmt_device_pending_local' : '__Host-tmt_device_pending';
  const deviceLoginCookieName = localCookies ? 'tmt_device_login_local' : '__Host-tmt_device_login';
  const deviceCookieOptions = { ...browserCookieOptions, maxAge: 365 * 86400000 };
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.get('Origin') !== origin || req.get('X-TMT-Session') !== '1') {
      return res.status(403).json({ success: false, code: 'INVALID_ORIGIN', message: 'Yêu cầu không hợp lệ' });
    }
    return next();
  });
  router.use('/recovery', require('../credentials/passwordRecovery.routes').createRecoveryRoutes({ origin }));

  const readCookieValues = (req, name = COOKIE_NAME) => (req.headers.cookie || '').split(';')
    .map(part => part.trim())
    .filter(part => part.startsWith(`${name}=`))
    .map(part => part.slice(name.length + 1));
  const readCookie = (req, name = COOKIE_NAME) => {
    const values = readCookieValues(req, name);
    return values.length === 1 ? values[0] : null;
  };
  // Trình duyệt có thể còn cookie trùng tên ở path khác; chọn đúng cookie của phiên đang đăng xuất.
  const readSessionCookie = (req, sessionId) => {
    const values = readCookieValues(req);
    if (values.length === 1) return values[0];
    if (!values.length) return null;
    const matches = values.filter(value => parseRefreshToken(value)?.sessionId === sessionId);
    return matches.length === 1 ? matches[0] : null;
  };
  const clearCookies = (res) => {
    res.clearCookie(COOKIE_NAME, cookieOptions);
    res.clearCookie(COOKIE_NAME, { ...cookieOptions, path: '/' });
  };
  const setCookie = (res, token, expiresAt) => {
    const maxAge = expiresAt.getTime() - Date.now();
    if (!Number.isFinite(maxAge) || maxAge <= 0) throw new sessions.SessionError('SESSION_INVALID');
    res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge });
  };
  const getDeviceContext = req => ({
    deviceToken: readCookie(req, deviceCookieName) || devices.newToken(),
    deviceType: devices.detectDeviceType(req.get('User-Agent')),
  });
  const clearDeviceLoginCookies = res => {
    res.clearCookie(pendingDeviceCookieName, browserCookieOptions);
    res.clearCookie(deviceLoginCookieName, browserCookieOptions);
  };
  const deviceSelectionRequired = async (res, context, browserToken) => {
    const pending = await devices.createLoginReplacement(context);
    res.cookie(pendingDeviceCookieName, context.deviceToken, { ...browserCookieOptions, maxAge: 10 * 60000 });
    res.cookie(deviceLoginCookieName, pending.challengeToken, { ...browserCookieOptions, maxAge: 10 * 60000 });
    if (browserToken) res.cookie(browserCookieName, browserToken, { ...browserCookieOptions, maxAge: 30 * 86400000 });
    return res.status(409).json({
      success: false,
      code: 'DEVICE_LIMIT_REACHED',
      message: 'Đã đăng nhập trên 3 thiết bị. Hãy chọn một thiết bị để đăng xuất.',
      data: { challengeId: pending.challengeId, devices: pending.devices, expiresIn: 600 },
    });
  };
  const accessToken = ({ id, userId, tokenVersion }) =>
    signAccessToken({ userId, sessionId: id, tokenVersion }, secret);
  const fail = (res, error, req) => {
    if (abuse.respond(res, error)) return;
    if (error instanceof otp.OtpError) {
      if (error.data?.retryAt) res.set('Retry-After', String(Math.max(1, Math.ceil((Date.parse(error.data.retryAt) - Date.now()) / 1000))));
      if (error.challengeToken) {
        res.cookie(otpCookieName, error.challengeToken, { ...browserCookieOptions, maxAge: 30 * 60000 });
      }
      return res.status(error.status).json({ success: false, code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) });
    }
    if (error instanceof sessions.SessionError) {
      const requestId = randomUUID();
      res.set('X-Auth-Request-Id', requestId);
      console.warn('[AuthSession] Session rejected:', {
        requestId, operation: req?.route?.path || 'authentication', reason: error.diagnostic
      });
      if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
        return res.status(403).json({ success: false, code: error.code, message: 'Mật khẩu đã hết hạn. Vui lòng đăng nhập để đổi mật khẩu' });
      }
      if (error.code === 'DEVICE_SESSION_CONFLICT') {
        return res.status(401).json({ success: false, code: error.code, message: 'Phiên này đã được đăng xuất vì tài khoản đang hoạt động trên thiết bị khác.' });
      }
      return res.status(401).json({ success: false, code: 'SESSION_INVALID', message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn' });
    }
    if (error instanceof devices.DeviceError) {
      return res.status(error.status).json({
        success: false, code: error.code, message: error.message,
        ...(error.data ? { data: error.data } : {}),
      });
    }
    if (error instanceof passwordChanges.PasswordChangeError) {
      if (error.code === 'ACCOUNT_CHANGED') return res.status(409).json({ success: false, code: error.code, message: 'Tài khoản đã thay đổi. Vui lòng đăng nhập lại' });
      if (error.code === 'PASSWORD_INVALID') return res.status(400).json({ success: false, code: error.code, message: 'Mật khẩu mới phải có từ 6 đến 1024 ký tự' });
      if (error.code === 'PASSWORD_UNCHANGED') return res.status(400).json({ success: false, code: error.code, message: 'Mật khẩu mới phải khác mật khẩu hiện tại' });
      return res.status(401).json({ success: false, code: 'CHALLENGE_INVALID', message: 'Yêu cầu đổi mật khẩu không hợp lệ hoặc đã hết hạn' });
    }
    console.error('[AuthSession] Lỗi xử lý phiên:', error.code || error.name);
    return res.status(500).json({ success: false, code: 'SESSION_SERVER_ERROR', message: 'Không thể xử lý phiên đăng nhập' });
  };
  const requireSession = (req, res, next) => {
    if (!req.user.sessionId) return res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ' });
    return next();
  };
  const otpRequired = (res, result) => {
    res.cookie(otpCookieName, result.token, { ...browserCookieOptions, maxAge: 30 * 60000 });
    return res.status(403).json({ success: false, code: 'OTP_REQUIRED', message: 'Vui lòng nhập mã OTP đã gửi tới email.', data: result.data });
  };
  const finishSession = (res, session, status = 200) => {
    setCookie(res, session.token, session.expiresAt);
    if (session.deviceToken) {
      res.cookie(deviceCookieName, session.deviceToken, deviceCookieOptions);
    }
    clearDeviceLoginCookies(res);
    return res.status(status).json({ success: true, data: {
      accessToken: accessToken(session), sessionId: session.id, expiresIn: ACCESS_LIFETIME_SECONDS,
    } });
  };

  /**
   * @swagger
   * /api/auth/session/login:
   *   post:
   *     tags: [Auth]
   *     summary: Đăng nhập bằng access token và refresh cookie
   *     description: Cần Origin đã cấu hình và header X-TMT-Session là 1. Mật khẩu hết hạn trả PASSWORD_CHANGE_REQUIRED và cookie đổi mật khẩu một lần.
   *     parameters:
   *       - in: header
   *         name: X-TMT-Session
   *         required: true
   *         schema:
   *           type: string
   *           enum: ['1']
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [email, password]
   *             properties:
   *               email:
   *                 type: string
   *                 description: Email hoặc số điện thoại
   *               password:
   *                 type: string
   *               remember:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: Trả access token và cookie refresh HttpOnly
   *       403:
   *         description: Origin không hợp lệ, tài khoản bị khóa hoặc mật khẩu hết hạn
   *       413:
   *         description: Body auth vượt 16 KiB khi bật bảo vệ mới
   *       429:
   *         description: Giới hạn đăng nhập; đọc Retry-After và data.retryAt, không tự gửi lại
   *       503:
   *         description: AUTH_PROTECTION_UNAVAILABLE; giữ challenge hiện có và thử lại thủ công
   */
  router.post('/login', protection.existing(sessionLoginLimiter), (req, res, next) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ success: false, message: 'Thông tin đăng nhập không hợp lệ' });
    }
    return next();
  }, validateLogin, async (req, res) => {
    const identifier = req.body.email || req.body.identifier || req.body.phone;
    const { password, remember = false } = req.body;
    if (typeof identifier !== 'string' || identifier.length > 320 ||
        typeof password !== 'string' || password.length > 1024 || typeof remember !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Thông tin đăng nhập không hợp lệ' });
    }
    try {
      const user = await authService.findByEmailOrPhone(identifier);
      const checked = await protection.verifyPassword(req, user, readCookie(req, browserCookieName));
      if (!checked.valid) {
        return res.status(400).json({ success: false, code: 'INVALID_CREDENTIALS', message: 'Email/Số điện thoại hoặc mật khẩu không đúng' });
      }
      if (user.status !== 'ACTIVE') return res.status(403).json({ success: false, code: 'ACCOUNT_LOCKED', message: 'Tài khoản đã bị khóa' });
      const device = getDeviceContext(req);
      if (isEmailOtpEnabled()) {
        const trusted = await otp.authenticateTrusted(
          user, readCookie(req, browserCookieName), remember, enforcePasswordPolicy, req.ip, device
        );
        if (trusted?.deviceLimit) {
          return await deviceSelectionRequired(res, trusted.deviceLimit, trusted.browserToken);
        }
        if (trusted) return finishSession(res, trusted);
        return otpRequired(res, await otp.begin(user, remember, req.ip));
      }
      if (enforcePasswordPolicy && (await getPasswordStatus(user.id)).expired) {
        const challenge = await passwordChanges.createChallenge(user);
        const maxAge = challenge.expiresAt.getTime() - Date.now();
        if (!Number.isFinite(maxAge) || maxAge <= 0) throw new Error('Invalid challenge expiry');
        res.cookie(CHALLENGE_COOKIE_NAME, challenge.token, { ...cookieOptions, maxAge });
        return res.status(403).json({
          success: false, code: 'PASSWORD_CHANGE_REQUIRED', message: 'Mật khẩu đã hết hạn. Vui lòng đổi mật khẩu',
          data: { challengeId: challenge.id },
        });
      }
      const session = await sessions.createSession(user.id, user.token_version || 0, remember, enforcePasswordPolicy, { ip: req.ip, ...device });
      void require('../security/securityAuditService').recordBestEffort({
        actorId: user.id, userId: user.id, action: 'login_success',
      }).catch(error => console.error('[SecurityAudit] Lỗi sự kiện đăng nhập:', error.name));
      return finishSession(res, { ...session, userId: user.id, tokenVersion: user.token_version || 0 });
    } catch (error) {
      if (error.code === 'DEVICE_LIMIT_REACHED' && error.loginContext) {
        try {
          return await deviceSelectionRequired(res, error.loginContext);
        } catch (selectionError) {
          return fail(res, selectionError, req);
        }
      }
      return fail(res, error);
    }
  });

  /**
   * @swagger
   * /api/auth/session/register:
   *   post:
   *     tags: [Auth]
   *     summary: Đăng ký tài khoản và tạo phiên mới
   *     description: Cần Origin đã cấu hình và header X-TMT-Session là 1.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [full_name, email, password]
   *             properties:
   *               full_name:
   *                 type: string
   *               email:
   *                 type: string
   *               phone:
   *                 type: string
   *               password:
   *                 type: string
   *               remember:
   *                 type: boolean
   *     responses:
   *       201:
   *         description: Tài khoản và phiên đã được tạo
   *       400:
   *         description: Dữ liệu không hợp lệ hoặc email đã tồn tại
   */
  router.post('/register', protection.existing(sessionLoginLimiter), (req, res, next) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
        (req.body.remember !== undefined && typeof req.body.remember !== 'boolean')) {
      return res.status(400).json({ success: false, message: 'Thông tin đăng ký không hợp lệ' });
    }
    const error = validateFullName(req.body.full_name) || validateEmail(req.body.email) || validatePassword(req.body.password);
    if (error || req.body.password.length > 1024) {
      return res.status(400).json({ success: false, message: error || 'Mật khẩu quá dài' });
    }
    return next();
  }, validateRegister, async (req, res) => {
    try { return await protection.registration(req, () => register(req, res)); }
    catch (error) { return fail(res, error); }
  });

  async function register(req, res) {
    const { full_name, email, phone, password, remember = false } = req.body;
    let connection;
    try {
      const hashedPassword = await authService.hashPassword(password);
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const [existing] = await connection.query('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
      if (existing.length) {
        await connection.rollback();
        return res.status(400).json({ success: false, message: 'Email đã được sử dụng' });
      }
      const user = await authService.createUserWithHash(full_name, email, phone, hashedPassword, connection);
      if (isEmailOtpEnabled()) {
        await connection.commit();
        const [created] = await pool.query('SELECT * FROM users WHERE id=?', [user.id]);
        return otpRequired(res, await otp.begin(created[0], remember, req.ip));
      }
      const session = await sessions.createSessionInTransaction(
        connection, user.id, 0, remember, enforcePasswordPolicy, { ...getDeviceContext(req) }
      );
      const token = accessToken({ id: session.id, userId: user.id, tokenVersion: 0 });
      await connection.commit();
      setCookie(res, session.token, session.expiresAt);
      return res.status(201).json({ success: true, data: { accessToken: token, sessionId: session.id, expiresIn: ACCESS_LIFETIME_SECONDS } });
    } catch (error) {
      if (connection) await connection.rollback();
      if (error.code === 'ER_DUP_ENTRY') return res.status(400).json({ success: false, message: 'Email đã được sử dụng' });
      return fail(res, error);
    } finally {
      if (connection) connection.release();
    }
  }

  router.use('/otp', (req, res, next) => {
    if (!isEmailOtpEnabled()) return res.status(404).json({ success: false, message: 'OTP chưa được bật' });
    next();
  });

  /**
   * @swagger
   * /api/auth/session/otp/verify:
   *   post:
   *     tags: [Auth]
   *     summary: Xác minh OTP một lần bằng challenge cookie
   *     description: Cần Origin và X-TMT-Session. Body gồm challengeId, generation, code và trustBrowser; không cấp phiên trước khi xác minh.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [challengeId, generation, code, trustBrowser]
   *             properties:
   *               challengeId:
   *                 type: string
   *               generation:
   *                 type: integer
   *                 minimum: 1
   *               code:
   *                 type: string
   *                 pattern: '^[0-9]{6}$'
   *               trustBrowser:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: Đã tạo access token và refresh cookie
   *       403:
   *         description: Cần đổi mật khẩu hết hạn sau xác minh
   *       400:
   *         description: Mã sai hoặc hết hạn
   */
  router.post('/otp/verify', protection.existing(sessionPasswordLimiter), async (req, res) => {
    try {
      const result = await otp.verify(req.body?.challengeId, readCookie(req, otpCookieName),
        req.body?.generation, req.body?.code, req.body?.trustBrowser,
        readCookie(req, browserCookieName), enforcePasswordPolicy, req.ip, getDeviceContext(req));
      res.clearCookie(otpCookieName, browserCookieOptions);
      if (result.passwordChallenge) {
        const challenge = result.passwordChallenge;
        res.cookie(CHALLENGE_COOKIE_NAME, challenge.token, { ...cookieOptions, maxAge: 10 * 60000 });
        return res.status(403).json({ success: false, code: 'PASSWORD_CHANGE_REQUIRED',
          message: 'Mật khẩu đã hết hạn. Vui lòng đổi mật khẩu.', data: { challengeId: challenge.id } });
      }
      if (result.deviceLimit) {
        return await deviceSelectionRequired(res, result.deviceLimit, result.browserToken);
      }
      if (result.browserToken) res.cookie(browserCookieName, result.browserToken, { ...browserCookieOptions, maxAge: 30 * 86400000 });
      return finishSession(res, {
        ...result, userId: challenge.user_id, tokenVersion: challenge.token_version,
      });
    } catch (error) { return fail(res, error); }
  });

  /**
   * @swagger
   * /api/auth/session/device-login/complete:
   *   post:
   *     tags: [Auth]
   *     summary: Đăng xuất một thiết bị cũ và hoàn tất đăng nhập trên thiết bị mới
   *     description: Cần challenge cookie HttpOnly, device-pending cookie, Origin chính xác và X-TMT-Session là 1.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [challengeId, deviceId]
   *             properties:
   *               challengeId:
   *                 type: string
   *               deviceId:
   *                 type: string
   *     responses:
   *       200:
   *         description: Đã thu hồi thiết bị cũ và tạo phiên đăng nhập mới
   *       401:
   *         description: Challenge không hợp lệ hoặc đã hết hạn
   *       409:
   *         description: Đang có thiết bị khác hoạt động
   */
  router.post('/device-login/complete', protection.existing(sessionLoginLimiter), async (req, res) => {
    const challengeId = req.body?.challengeId;
    const deviceId = req.body?.deviceId;
    if (!/^[0-9a-f]{32}$/i.test(challengeId || '') || !/^[0-9a-f]{32}$/i.test(deviceId || '')) {
      return res.status(400).json({ success: false, code: 'DEVICE_CHALLENGE_INVALID', message: 'Yêu cầu chọn thiết bị không hợp lệ.' });
    }
    const challengeToken = readCookie(req, deviceLoginCookieName);
    const deviceToken = readCookie(req, pendingDeviceCookieName);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const challenge = await devices.lockLoginReplacement(connection, challengeId, challengeToken, deviceToken);
      await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [challenge.user_id]);
      const presence = await devices.getPresence(connection, challenge.user_id, true);
      if (presence?.is_active && presence.device_id !== deviceId) {
        throw new devices.DeviceError('DEVICE_IN_USE', 'Tài khoản đang hoạt động trên một thiết bị khác.', 409);
      }
      await devices.revokeDeviceInTransaction(connection, challenge.user_id, deviceId);
      const session = await sessions.createSessionInTransaction(
        connection, challenge.user_id, challenge.token_version, Boolean(challenge.remember),
        enforcePasswordPolicy, { ip: req.ip, deviceToken, deviceType: challenge.device_type }
      );
      await connection.query(
        'UPDATE auth_device_login_challenges SET consumed_at = UTC_TIMESTAMP(3) WHERE id = ? AND consumed_at IS NULL',
        [challenge.id]
      );
      await connection.commit();
      return finishSession(res, { ...session, userId: user.id, tokenVersion: 0 }, 201);
    } catch (error) {
      await connection.rollback();
      return fail(res, error, req);
    } finally {
      connection.release();
    }
  });

  router.post('/device-login/cancel', protection.existing(sessionLoginLimiter), async (req, res) => {
    try {
      await devices.cancelLoginReplacement(
        req.body?.challengeId, readCookie(req, deviceLoginCookieName)
      );
      clearDeviceLoginCookies(res);
      return res.json({ success: true });
    } catch (error) {
      return fail(res, error, req);
    }
  });

  /**
   * @swagger
   * /api/auth/session/otp/resend:
   *   post:
   *     tags: [Auth]
   *     summary: Gửi lại OTP với cooldown và generation
   *     description: Cần challenge cookie, Origin chính xác và X-TMT-Session là 1.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [challengeId, generation]
   *             properties:
   *               challengeId:
   *                 type: string
   *               generation:
   *                 type: integer
   *                 minimum: 1
   *     responses:
   *       403:
   *         description: OTP_REQUIRED kèm generation mới
   *       429:
   *         description: Chưa hết thời gian chờ hoặc hết ngân sách
   *       503:
   *         description: SMTP chưa xác nhận gửi thư
   */
  router.post('/otp/resend', protection.existing(sessionPasswordLimiter), async (req, res) => {
    try {
      return otpRequired(res, await otp.resend(req.body?.challengeId, readCookie(req, otpCookieName), req.body?.generation, req.ip));
    } catch (error) { return fail(res, error); }
  });

  /**
   * @swagger
   * /api/auth/session/otp/cancel:
   *   post:
   *     tags: [Auth]
   *     summary: Hủy challenge OTP của browser hiện tại
   *     description: Cần challenge cookie, Origin chính xác và X-TMT-Session là 1.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [challengeId, generation]
   *             properties:
   *               challengeId:
   *                 type: string
   *               generation:
   *                 type: integer
   *                 minimum: 1
   *     responses:
   *       200:
   *         description: Đã hủy
   */
  router.post('/otp/cancel', protection.existing(sessionPasswordLimiter), async (req, res) => {
    try {
      await otp.cancel(req.body?.challengeId, readCookie(req, otpCookieName), req.body?.generation);
      res.clearCookie(otpCookieName, browserCookieOptions);
      return res.json({ success: true });
    } catch (error) { return fail(res, error); }
  });

  /**
   * @swagger
   * /api/auth/session/change-expired-password:
   *   post:
   *     tags: [Auth]
   *     summary: Đổi mật khẩu hết hạn bằng chứng thực một lần
   *     description: Cần Origin, header X-TMT-Session là 1 và cookie chứng thực nhận từ login. Sau khi đổi, đăng nhập lại.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [challengeId, new_password]
   *             properties:
   *               challengeId:
   *                 type: string
   *               new_password:
   *                 type: string
   *                 minLength: 6
   *                 maxLength: 1024
   *     responses:
   *       200:
   *         description: Đã đổi mật khẩu; yêu cầu đăng nhập lại
   *       401:
   *         description: Chứng thực hết hạn hoặc không hợp lệ
   */
  router.post('/change-expired-password', protection.existing(sessionPasswordLimiter), async (req, res) => {
    try {
      const auditResult = await passwordChanges.changePassword(readCookie(req, CHALLENGE_COOKIE_NAME), req.body?.challengeId, req.body?.new_password);
      res.clearCookie(CHALLENGE_COOKIE_NAME, cookieOptions);
      return res.json({ success: true, message: 'Đã đổi mật khẩu. Vui lòng đăng nhập lại', ...auditResult });
    } catch (error) {
      return fail(res, error);
    }
  });

  /**
   * @swagger
   * /api/auth/session/refresh:
   *   post:
   *     tags: [Auth]
   *     summary: Làm mới access token và rotation refresh token
   *     description: Cần Origin, header X-TMT-Session là 1, cookie refresh và ID phiên dự kiến. Mỗi lần refresh được tính là hoạt động nên phiên được gia hạn thêm 7 ngày (không ghi nhớ) hoặc 30 ngày (ghi nhớ). Token refresh liền trước còn trong grace (mặc định 60 giây) được chấp nhận để phục hồi khi response trước mất Set-Cookie.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [sessionId]
   *             properties:
   *               sessionId:
   *                 type: string
   *     responses:
   *       200:
   *         description: Trả access token và cookie refresh mới
   *       401:
   *         description: Phiên không hợp lệ hoặc hết hạn
   */
  router.post('/refresh', protection.existing(sessionRefreshLimiter), async (req, res) => {
    try {
      const cookieCount = readCookieValues(req).length;
      const cookie = readSessionCookie(req, req.body?.sessionId);
      const parsed = parseRefreshToken(cookie);
      if (!parsed || typeof req.body?.sessionId !== 'string' || parsed.sessionId !== req.body.sessionId) {
        throw new sessions.SessionError('SESSION_INVALID',
          cookieCount === 0 ? 'refresh_cookie_missing' : cookieCount > 1 ? 'refresh_cookie_duplicate'
            : !parsed ? 'refresh_cookie_invalid' : 'refresh_session_mismatch');
      }
      // Refresh là hoạt động của người dùng: xoay token và gia hạn phiên trong cùng transaction.
      // Không gọi recordActivity sau khi xoay vì hash đã đổi, token cũ không còn hợp lệ.
      const session = await sessions.rotateRefreshToken(cookie, true, enforcePasswordPolicy);
      const token = accessToken(session);
      setCookie(res, session.token, session.expiresAt);
      if (session.grace) {
        console.warn('[AuthSession] Grace refresh accepted:', {
          operation: '/refresh', sessionId: session.id, graceSeconds: sessions.refreshGraceSeconds()
        });
      }
      return res.json({ success: true, data: { accessToken: token, sessionId: session.id, expiresIn: ACCESS_LIFETIME_SECONDS } });
    } catch (error) {
      return fail(res, error, req);
    }
  });

  /**
   * @swagger
   * /api/auth/session/activity:
   *   post:
   *     tags: [Auth]
   *     summary: Gia hạn phiên sau tương tác của người dùng
   *     description: Cần Origin, header X-TMT-Session là 1, cookie refresh và access token Bearer. Nếu cookie refresh đang là token liền trước trong grace (Set-Cookie của lần refresh trước bị mất), server rotate và trả cookie mới để tự phục hồi.
   *     responses:
   *       200:
   *         description: Đã ghi nhận hoạt động
   *       401:
   *         description: Phiên không hợp lệ hoặc hết hạn
   */
  router.post('/activity', protection.existing(sessionActivityLimiter), requireAuth, requireSession, async (req, res) => {
    try {
      const token = readSessionCookie(req, req.user.sessionId);
      const result = await sessions.recordActivity(token, req.user.sessionId, req.user.id, req.user.tokenVersion, enforcePasswordPolicy);
      setCookie(res, result.token || token, result.expiresAt);
      if (result.grace) {
        console.warn('[AuthSession] Grace refresh accepted:', {
          operation: '/activity', sessionId: req.user.sessionId, graceSeconds: sessions.refreshGraceSeconds()
        });
      }
      return res.json({ success: true });
    } catch (error) {
      return fail(res, error, req);
    }
  });

  /**
   * @swagger
   * /api/auth/session/logout:
   *   post:
   *     tags: [Auth]
   *     summary: Thu hồi phiên đăng nhập theo cookie và ID phiên dự kiến
   *     description: Cần Origin, header X-TMT-Session là 1 và cookie refresh đúng phiên; không cần access token. Đăng xuất có tính idempotent — phiên đã hết hạn, đã thu hồi hoặc đã bị xóa vẫn trả thành công và xóa cookie.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [sessionId]
   *             properties:
   *               sessionId:
   *                 type: string
   *     responses:
   *       200:
   *         description: Phiên đã được thu hồi
   *       401:
   *         description: Phiên không hợp lệ hoặc hết hạn
   */
  router.post('/logout', protection.existing(sessionLogoutLimiter), async (req, res) => {
    try {
      const cookieCount = readCookieValues(req).length;
      const cookie = readSessionCookie(req, req.body?.sessionId);
      if (!cookie) {
        if (cookieCount > 1) {
          console.warn('[AuthSession] Logout gặp cookie trùng tên nhưng không khớp phiên:', { cookieCount });
        }
        clearCookies(res);
        return res.json({ success: true });
      }
      await sessions.revokeSessionWithCookie(cookie, req.body?.sessionId);
      clearCookies(res);
      return res.json({ success: true });
    } catch (error) {
      return fail(res, error, req);
    }
  });

  return router;
}

module.exports = { createSessionRoutes };
