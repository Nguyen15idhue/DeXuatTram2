const express = require('express');
const { requireAuth, requireSuperAdmin } = require('../../../middlewares/auth');
const service = require('./securityAuditService');

const router = express.Router();
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, requireAuth, requireSuperAdmin);

function fail(res, error) {
  if ([400, 404, 409].includes(error.status)) return res.status(error.status).json({ success: false, message: error.message });
  console.error('[SecurityAudit] Không tải được dữ liệu:', error.code || error.name);
  return res.status(503).json({ success: false, message: 'Nhật ký bảo mật tạm thời không khả dụng. Kiểm tra schema và kết nối cơ sở dữ liệu.' });
}

/**
 * @swagger
 * /api/admin/security-audit/events:
 *   get:
 *     tags: [Auth]
 *     summary: Nhật ký bảo mật 90 ngày (chỉ SUPER_ADMIN)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100 } }
 *       - { in: query, name: action, schema: { type: string } }
 *       - { in: query, name: user_id, schema: { type: integer, minimum: 1 } }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *     responses:
 *       200: { description: Danh sách sự kiện và phân trang }
 *       400: { description: Bộ lọc không hợp lệ }
 *       403: { description: Không phải SUPER_ADMIN }
 *       503: { description: Nhật ký không khả dụng }
 */
router.get('/events', async (req, res) => {
  try {
    return res.json({ success: true, ...await service.listEvents(req.query) });
  } catch (error) { return fail(res, error); }
});

/**
 * @swagger
 * /api/admin/security-audit/metrics:
 *   get:
 *     tags: [Auth]
 *     summary: Số liệu chống dò 24 giờ theo loại và kết quả (chỉ SUPER_ADMIN)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Chế độ và số liệu tổng hợp; enabled false khi chưa bật chống dò }
 *       403: { description: Không phải SUPER_ADMIN }
 *       503: { description: Số liệu không khả dụng }
 */
router.get('/metrics', async (req, res) => {
  try {
    return res.json({ success: true, data: await service.metrics() });
  } catch (error) { return fail(res, error); }
});

/**
 * @swagger
 * /api/admin/security-audit/alerts:
 *   get:
 *     tags: [Auth]
 *     summary: Cảnh báo từ sự kiện thu hồi mọi phiên và dùng lại refresh token (chỉ SUPER_ADMIN)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [OPEN, ACKNOWLEDGED, RESOLVED, ALL] } }
 *       - { in: query, name: page, schema: { type: integer, minimum: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100 } }
 *     responses:
 *       200: { description: Danh sách cảnh báo }
 *       403: { description: Không phải SUPER_ADMIN }
 *       503: { description: Cảnh báo không khả dụng hoặc chưa áp dụng migration 274 }
 */
router.get('/alerts', async (req, res) => {
  try {
    return res.json({ success: true, ...await service.listAlerts(req.query) });
  } catch (error) { return fail(res, error); }
});

/**
 * @swagger
 * /api/admin/security-audit/alerts/{id}/review:
 *   post:
 *     tags: [Auth]
 *     summary: Tiếp nhận hoặc xử lý cảnh báo (chỉ SUPER_ADMIN)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [state, expected_version]
 *             properties:
 *               state: { type: string, enum: [ACKNOWLEDGED, RESOLVED] }
 *               expected_version: { type: integer, minimum: 0 }
 *     responses:
 *       200: { description: Trạng thái đã được lưu cùng lịch sử người thực hiện }
 *       400: { description: Dữ liệu không hợp lệ }
 *       403: { description: Không phải SUPER_ADMIN }
 *       404: { description: Cảnh báo không tồn tại hoặc đã hết hạn }
 *       409: { description: Cảnh báo đã thay đổi }
 *       503: { description: Không thể lưu trạng thái }
 */
router.post('/alerts/:id/review', async (req, res) => {
  try {
    return res.json({ success: true, data: await service.reviewAlert(req.params.id, req.body || {}, req.user.id) });
  } catch (error) { return fail(res, error); }
});

module.exports = router;
