const express = require('express');
const { requireAuth, requireSuperAdmin } = require('../../../middlewares/auth');
const service = require('./sessionAdminService');

const router = express.Router();
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, requireAuth, requireSuperAdmin);

function fail(res, error) {
  if (error instanceof service.SessionAdminError) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) {
    return res.status(409).json({ success: false, message: 'Phiên đang thay đổi. Tải lại để kiểm tra trước khi thử lại' });
  }
  console.error('[SessionAdmin] Không thể xử lý phiên:', error.code || error.name);
  return res.status(500).json({ success: false, message: 'Không thể xử lý quản lý phiên. Vui lòng tải lại để kiểm tra' });
}

/**
 * @swagger
 * /api/admin/auth-sessions:
 *   get:
 *     tags: [Auth]
 *     summary: Danh sách phiên mới của mọi tài khoản (chỉ SUPER_ADMIN)
 *     description: Không trả token/hash hoặc thông tin thiết bị. Phiên hết hạn có thể bị cleanup; không phải lịch sử đăng nhập. account trả phiên bản tài khoản được lọc, kể cả khi chưa có phiên mới.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: user_id
 *         schema: { type: integer, minimum: 1 }
 *       - in: query
 *         name: search
 *         schema: { type: string, maxLength: 100 }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [ACTIVE, REVOKED, EXPIRED, ALL], default: ACTIVE }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, maximum: 1000000 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: data là các phiên, account là tài khoản được lọc hoặc null, pagination là phân trang
 *       400:
 *         description: Bộ lọc không hợp lệ
 *       403:
 *         description: Không phải SUPER_ADMIN
 */
router.get('/', async (req, res) => {
  try {
    return res.json({ success: true, ...await service.list(req.query, req.user) });
  } catch (error) {
    return fail(res, error);
  }
});

/**
 * @swagger
 * /api/admin/auth-sessions/{id}/revoke:
 *   post:
 *     tags: [Auth]
 *     summary: Thu hồi một phiên mới, không ảnh hưởng phiên khác (chỉ SUPER_ADMIN)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, pattern: '^[0-9a-f]{32}$' }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [user_id]
 *             properties:
 *               user_id: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Số phiên thu hồi và current_revoked cho biết phiên thực hiện đã bị thu hồi
 *       403:
 *         description: Không phải SUPER_ADMIN
 *       409:
 *         description: Phiên đã thay đổi
 */
router.post('/:id/revoke', async (req, res) => {
  try {
    const data = await service.revoke({ id: req.params.id, userId: req.body?.user_id }, req.user);
    return res.json({ success: true, data });
  } catch (error) {
    return fail(res, error);
  }
});

/**
 * @swagger
 * /api/admin/auth-sessions/users/{userId}/revoke-all:
 *   post:
 *     tags: [Auth]
 *     summary: Thu hồi mọi phiên mới và JWT cũ của tài khoản (chỉ SUPER_ADMIN)
 *     description: Tăng token_version và đánh dấu phiên trong cùng transaction; dùng phiên bản lấy từ account.token_version hoặc data[].user_token_version. Không tự gửi lại thao tác khi mất phản hồi.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema: { type: integer, minimum: 1 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [expected_version]
 *             properties:
 *               expected_version: { type: integer, minimum: 0 }
 *     responses:
 *       200:
 *         description: Số phiên thu hồi và current_revoked
 *       403:
 *         description: Không phải SUPER_ADMIN
 *       409:
 *         description: Phiên bản tài khoản hoặc phiên thực hiện đã thay đổi
 */
router.post('/users/:userId/revoke-all', async (req, res) => {
  try {
    const data = await service.revoke({
      userId: req.params.userId, expectedVersion: req.body?.expected_version,
    }, req.user);
    return res.json({ success: true, data });
  } catch (error) {
    return fail(res, error);
  }
});

module.exports = router;
