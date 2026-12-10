const express = require('express');
const { requireAuth } = require('../../../middlewares/auth');
const otp = require('../credentials/emailOtpService');

const router = express.Router();
router.use(requireAuth);
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

function readBrowserCookie(req) {
  const name = new URL(process.env.AUTH_SESSION_ORIGIN).protocol === 'http:' ? 'tmt_browser_local' : '__Host-tmt_browser';
  const values = (req.headers.cookie || '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${name}=`));
  return values.length === 1 ? values[0].slice(name.length + 1) : null;
}

function failure(res, error) {
  if (error instanceof otp.OtpError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  console.error('[TrustedBrowser] Không thể xử lý:', error.code || error.name);
  return res.status(500).json({ success: false, message: 'Không thể xử lý trình duyệt tin cậy.' });
}

/**
 * @swagger
 * /api/auth/trusted-browsers:
 *   get:
 *     tags: [Auth]
 *     summary: Xem trình duyệt tin cậy của mình; SUPER_ADMIN được chọn user_id
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: user_id
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Metadata tin cậy, không trả secret hoặc hash
 *       403:
 *         description: Không có quyền xem tài khoản khác
 */
router.get('/', async (req, res) => {
  try {
    const userId = req.query.user_id === undefined ? req.user.id : Number(req.query.user_id);
    if (!Number.isSafeInteger(userId) || userId < 1) throw new otp.OtpError('INVALID_INPUT', 'Mã tài khoản không hợp lệ.');
    if (userId !== req.user.id && req.user.role !== 'SUPER_ADMIN') throw new otp.OtpError('FORBIDDEN', 'Không có quyền xem tài khoản khác.', 403);
    const data = await otp.transaction(async connection => {
      const browser = await otp.findBrowser(connection, readBrowserCookie(req));
      const [rows] = await connection.query(
        `SELECT g.id,g.user_id,g.version,
           DATE_FORMAT(g.created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS created_at,
           DATE_FORMAT(g.verified_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS verified_at,
           DATE_FORMAT(g.expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS expires_at,
           DATE_FORMAT(g.revoked_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS revoked_at,
           g.browser_key_id,
           CASE WHEN g.revoked_at IS NOT NULL OR b.revoked_at IS NOT NULL OR u.status<>'ACTIVE'
             OR g.token_version<>u.token_version OR g.email_version<>u.email_version THEN 'REVOKED'
             WHEN g.expires_at<=UTC_TIMESTAMP(3) THEN 'EXPIRED' ELSE 'ACTIVE' END AS effective_status
         FROM auth_browser_trust g JOIN auth_browser_keys b ON b.id=g.browser_key_id
         JOIN users u ON u.id=g.user_id WHERE g.user_id=? ORDER BY g.verified_at DESC,g.id DESC`,
        [userId]
      );
      return rows.map(({ browser_key_id, ...row }) => ({
        ...row, current_browser: userId === req.user.id && browser?.id === browser_key_id,
      }));
    });
    return res.json({ success: true, data });
  } catch (error) { return failure(res, error); }
});

/**
 * @swagger
 * /api/auth/trusted-browsers/{id}/revoke:
 *   post:
 *     tags: [Auth]
 *     summary: Quên browser và thu hồi các phiên liên kết của tài khoản
 *     description: Cần Bearer, Origin đã cấu hình và JSON expected_version; chủ tài khoản hoặc SUPER_ADMIN.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expected_version]
 *             properties:
 *               expected_version:
 *                 type: integer
 *                 minimum: 0
 *     responses:
 *       200:
 *         description: Đã thu hồi
 *       409:
 *         description: Phiên bản đã thay đổi
 */
router.post('/:id/revoke', async (req, res) => {
  try {
    if (req.get('Origin') !== process.env.AUTH_SESSION_ORIGIN || !req.is('application/json')) {
      throw new otp.OtpError('INVALID_ORIGIN', 'Yêu cầu không hợp lệ.', 403);
    }
    if (!/^[a-f0-9]{32}$/.test(req.params.id) || !Number.isSafeInteger(req.body?.expected_version) || req.body.expected_version < 0) {
      throw new otp.OtpError('INVALID_INPUT', 'Mã browser hoặc phiên bản không hợp lệ.');
    }
    await otp.transaction(async connection => {
      const [lookup] = await connection.query('SELECT user_id,browser_key_id FROM auth_browser_trust WHERE id=?', [req.params.id]);
      if (!lookup.length) throw new otp.OtpError('NOT_FOUND', 'Không tìm thấy browser.', 404);
      const target = lookup[0];
      const [users] = await connection.query(
        'SELECT id,role,status,token_version FROM users WHERE id IN (?) ORDER BY id FOR UPDATE',
        [[req.user.id, target.user_id]]
      );
      const actor = users.find(user => user.id === req.user.id);
      if (!actor || actor.status !== 'ACTIVE' || actor.token_version !== req.user.tokenVersion ||
          (actor.id !== target.user_id && actor.role !== 'SUPER_ADMIN')) {
        throw new otp.OtpError('FORBIDDEN', 'Không có quyền thu hồi browser này.', 403);
      }
      const [active] = await connection.query(
        `SELECT id FROM auth_sessions WHERE id=? AND user_id=? AND revoked_at IS NULL
         AND expires_at>UTC_TIMESTAMP(3) AND token_version=? FOR UPDATE`,
        [req.user.sessionId, actor.id, actor.token_version]
      );
      if (!active.length) throw new otp.OtpError('SESSION_INVALID', 'Phiên đã hết hiệu lực.', 401);
      await connection.query('SELECT id FROM auth_browser_keys WHERE id=? FOR UPDATE', [target.browser_key_id]);
      const [grants] = await connection.query('SELECT version FROM auth_browser_trust WHERE id=? FOR UPDATE', [req.params.id]);
      if (grants[0].version !== req.body.expected_version) throw new otp.OtpError('CONFLICT', 'Dữ liệu đã thay đổi. Vui lòng tải lại.', 409);
      await connection.query('UPDATE auth_browser_trust SET revoked_at=UTC_TIMESTAMP(3),version=version+1 WHERE id=?', [req.params.id]);
      await connection.query(
        `UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3),revoke_reason='browser_revoked'
         WHERE user_id=? AND browser_key_id=? AND revoked_at IS NULL`, [target.user_id, target.browser_key_id]
      );
      await otp.event(connection, target.user_id, 'browser_revoke', 'SUCCESS', actor.id);
    });
    return res.json({ success: true, message: 'Đã quên trình duyệt và thu hồi các phiên liên kết.' });
  } catch (error) { return failure(res, error); }
});

module.exports = router;
