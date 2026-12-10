const express = require('express');
const abuse = require('./authAbuseService');
const { normalizeIp, normalizeIdentifier } = require('./authAbuseConfig');

const DUMMY_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const smallJson = express.json({ limit: '16kb' });

function actionFor(path) {
  const action = path.toLowerCase().replace(/\/+$/, '');
  if (['/login', '/session/login'].includes(action)) return ['login_ip', 20, abuse.MINUTE, 'credentials'];
  if (['/register', '/session/register'].includes(action)) return ['register_ip', 5, abuse.HOUR, 'credentials'];
  if (action === '/session/otp/verify') return ['otp_verify_ip', 30, 5 * abuse.MINUTE, 'otp'];
  if (action === '/session/otp/resend') return ['otp_resend_ip', 20, abuse.MINUTE, 'otp'];
  if (/^\/session\/(otp|recovery)\/cancel$/.test(action)) return ['cancel_ip', 60, abuse.MINUTE, 'cancel'];
  if (action === '/session/recovery/state') return ['recovery_state_ip', 120, abuse.MINUTE, 'state'];
  if (/^\/session\/recovery\/(request|resend)$/.test(action)) return ['recovery_send_ip', 20, abuse.HOUR, 'recovery-send'];
  if (/^\/session\/recovery\/(verify|confirm)$/.test(action)) return ['recovery_verify_ip', 30, 5 * abuse.MINUTE, 'recovery-verify'];
  if (action === '/session/change-expired-password') return ['password_ip', 20, 5 * abuse.MINUTE, 'password'];
  if (action === '/session/refresh') return ['refresh_ip', 600, abuse.MINUTE, 'refresh'];
  if (action === '/session/activity') return ['activity_ip', 600, abuse.MINUTE, 'activity'];
  if (action === '/session/logout') return ['logout_ip', 120, abuse.MINUTE, 'logout'];
  return ['auth_other_ip', 120, abuse.MINUTE, 'other'];
}

async function ingress(req, res, next) {
  if (!abuse.config()) return next();
  res.set('Cache-Control', 'no-store');
  try {
    let ip;
    try { ip = normalizeIp(req.ip); }
    catch {
      return res.status(400).json({ success: false, code: 'AUTH_IP_INVALID', message: 'Không xác định được địa chỉ yêu cầu hợp lệ.' });
    }
    const [kind, max, window, family] = actionFor(req.path);
    await abuse.consume([
      abuse.rate(`ingress_${family}`, ip, family === 'refresh' || family === 'activity' ? 1200 : 600, abuse.MINUTE, true),
      abuse.rate(kind, ip, max, window),
      ...(kind === 'register_ip' ? [abuse.rate('register_day', ip, 20, abuse.DAY)] : []),
    ]);
    const hasBody = req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) > 0;
    if (hasBody && !req.is('application/json')) {
      return res.status(415).json({ success: false, code: 'AUTH_MEDIA_TYPE', message: 'Yêu cầu xác thực phải dùng JSON.' });
    }
    return smallJson(req, res, error => {
      if (!error) return next();
      const status = error.type === 'entity.too.large' ? 413 : 400;
      return res.status(status).json({ success: false, code: status === 413 ? 'AUTH_BODY_TOO_LARGE' : 'AUTH_BODY_INVALID',
        message: status === 413 ? 'Dữ liệu xác thực vượt quá 16 KiB.' : 'Body JSON không hợp lệ.' });
    });
  } catch (error) {
    if (abuse.respond(res, error)) return;
    next(error);
  }
}

function existing(limiter) {
  return (req, res, next) => abuse.config()?.mode === 'enforce' ? next() : limiter(req, res, next);
}

async function verifyPassword(req, user, browserToken) {
  const password = req.body.password;
  const auth = require('../authentication/auth.service');
  if (!abuse.config()) return { valid: !!user && await auth.comparePassword(password, user.password), grantId: null };
  const otp = require('../credentials/emailOtpService');
  const grantId = user?.status === 'ACTIVE' && browserToken && require('../credentials/emailOtpConfig').isEmailOtpEnabled()
    ? await otp.trustedGrantId(user, browserToken) : null;
  const valid = await abuse.work(!!grantId, async () => {
    const ticket = await abuse.reserveLogin(req.ip, req.body.email || req.body.identifier || req.body.phone || '', user?.id, grantId);
    const matches = await auth.comparePassword(password, user?.password || DUMMY_HASH);
    await abuse.finishLogin(ticket, !!user && matches);
    return !!user && matches;
  });
  return { valid, grantId };
}

async function registration(req, work) {
  if (!abuse.config()) return work();
  await abuse.consume([abuse.rate('register_email', normalizeIdentifier(req.body.email), 3, abuse.HOUR)]);
  return abuse.work(false, work);
}

module.exports = { ingress, existing, verifyPassword, registration, actionFor };
