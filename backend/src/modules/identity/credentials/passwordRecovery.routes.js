const express = require('express');
const service = require('./passwordRecoveryService');
const { getPasswordRecoveryConfig } = require('./passwordRecoveryConfig');
const abuse = require('../security/authAbuseService');

/**
 * @swagger
 * /api/auth/session/recovery/{action}:
 *   post:
 *     tags: [Auth]
 *     summary: Khôi phục mật khẩu bằng mã email
 *     description: "Các action: request, state, resend, verify, confirm, cancel. Cần Origin cấu hình, X-TMT-Session: 1 và cookie HttpOnly riêng. Request/resend 202 chỉ ghi nhận yêu cầu, không chứng minh email đã gửi. Không tự thử lại thao tác ghi; đối soát bằng state."
 *     security: []
 *     parameters:
 *       - in: path
 *         name: action
 *         required: true
 *         schema:
 *           type: string
 *           enum: [request, state, resend, verify, confirm, cancel]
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
 *             description: "request: identifier; state: recoveryId tùy chọn; resend/cancel: recoveryId, generation; verify: thêm code; confirm: thêm new_password."
 *             properties:
 *               identifier:
 *                 type: string
 *                 description: Email hoặc số điện thoại.
 *               recoveryId:
 *                 type: string
 *                 pattern: '^[a-f0-9]{32}$'
 *               generation:
 *                 type: integer
 *               code:
 *                 type: string
 *                 pattern: '^[0-9]{6}$'
 *               new_password:
 *                 type: string
 *                 minLength: 6
 *                 maxLength: 1024
 *     responses:
 *       200:
 *         description: Hoàn tất hoặc trạng thái
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     enabled:
 *                       type: boolean
 *                     recoveryId:
 *                       type: string
 *                     generation:
 *                       type: integer
 *                     stage:
 *                       type: string
 *                       enum: [CODE, VERIFIED, CONSUMED, CANCELLED]
 *                     expiresAt:
 *                       type: string
 *                       format: date-time
 *                     resendAt:
 *                       type: string
 *                       format: date-time
 *                     verifiedUserId:
 *                       type: integer
 *       202:
 *         description: Đã ghi nhận yêu cầu gửi mã
 *       400:
 *         description: Dữ liệu hoặc mã không hợp lệ
 *       401:
 *         description: Cookie proof không hợp lệ
 *       409:
 *         description: Generation đã đổi hoặc đã hoàn tất
 *       429:
 *         description: Quá hạn mức hoặc cần đợi gửi lại
 *       503:
 *         description: Tính năng hoặc cơ sở dữ liệu không khả dụng
 */
function createRecoveryRoutes({ origin }) {
  const router = express.Router();
  const secure = new URL(origin).protocol === 'https:';
  const cookieName = secure ? '__Host-tmt_recovery' : 'tmt_recovery_local';
  const cookieOptions = { httpOnly: true, secure, sameSite: 'strict', path: '/' };
  const readCookie = req => {
    const matches = (req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith(`${cookieName}=`));
    return matches.length === 1 ? matches[0].slice(cookieName.length + 1) : null;
  };
  const handler = action => async (req, res) => {
    try {
      if (action === 'state' && !req.body?.recoveryId) {
        return res.json({ success: true, data: { enabled: !!getPasswordRecoveryConfig() } });
      }
      if (!getPasswordRecoveryConfig()) throw new service.RecoveryError('RECOVERY_DISABLED', 503, 'Khôi phục mật khẩu chưa khả dụng.');
      const { recoveryId, generation, identifier, code, new_password: password } = req.body || {};
      const token = readCookie(req);
      let result;
      if (action === 'request') result = await service.request(identifier, req.ip);
      if (action === 'state') result = { data: await service.state(recoveryId, token) };
      if (action === 'resend') result = await service.resend(recoveryId, token, generation, req.ip);
      if (action === 'verify') result = await service.verify(recoveryId, token, generation, code, req.ip);
      if (action === 'confirm') result = await service.confirm(recoveryId, token, generation, password, req.ip);
      if (action === 'cancel') result = { data: await service.cancel(recoveryId, token, generation) };
      if (result.token) res.cookie(cookieName, result.token, { ...cookieOptions, maxAge: 15 * 60000 });
      if (action === 'cancel') res.clearCookie(cookieName, cookieOptions);
      return res.status(['request', 'resend'].includes(action) ? 202 : 200).json({ success: true, data: result.data });
    } catch (error) {
      if (abuse.respond(res, error)) return;
      if (error instanceof service.RecoveryError) {
        if (error.status === 429 && error.data?.retryAt) {
          res.set('Retry-After', String(Math.max(1, Math.ceil((Date.parse(error.data.retryAt) - Date.now()) / 1000))));
        }
        return res.status(error.status).json({ success: false, code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) });
      }
      console.error('[PasswordRecovery] DB_OR_SERVICE_ERROR', error.code || error.name);
      return res.status(503).json({ success: false, code: 'RECOVERY_UNAVAILABLE', message: 'Khôi phục mật khẩu chưa khả dụng.' });
    }
  };
  for (const action of ['request', 'state', 'resend', 'verify', 'confirm', 'cancel']) router.post(`/${action}`, handler(action));
  return router;
}

module.exports = { createRecoveryRoutes };
