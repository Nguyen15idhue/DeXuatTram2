const express = require('express');
const { requireAuth } = require('../../../middlewares/auth');
const service = require('../services/refundPolicyService');
const router = express.Router();
router.use(requireAuth, async (req, res, next) => {
  try {
    req.refundPermissions = await service.getPermissions(req.user);
    if (!req.refundPermissions.canRead) return res.status(403).json({ success: false, message: 'Không có quyền xem hoàn tiền' });
    next();
  } catch (e) { next(e); }
});
const write = (req, res, next) => req.refundPermissions.canWrite ? next()
  : res.status(403).json({ success: false, message: 'Không có quyền quản lý chính sách hoàn tiền' });
const handler = fn => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (e) {
    console.error('[RefundPolicies]', e.message);
    res.status(e.statusCode || 500).json({ success: false, message: e.statusCode ? e.message : 'Lỗi xử lý chính sách hoàn tiền' });
  }
};

/**
 * @swagger
 * /api/admin/refund-policies:
 *   get:
 *     tags: [Admin - Refund]
 *     summary: Danh sách phiên bản chính sách hoàn tiền (ADMIN/SUPER_ADMIN, SALES Ban Tổng giám đốc)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Chính sách kèm dòng xe và trạng thái theo thời gian Việt Nam
 *   post:
 *     tags: [Admin - Refund]
 *     summary: Tạo chính sách, chỉ SUPER_ADMIN hoặc ADMIN Back Office/Công nghệ và Quy hoạch
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: ID chính sách
 *       400:
 *         description: Dữ liệu không hợp lệ
 *       403:
 *         description: Không đủ quyền
 * /api/admin/refund-policies/{id}:
 *   put:
 *     tags: [Admin - Refund]
 *     summary: Sửa chính sách tương lai hoặc tạo phiên bản mới cho chính sách đang triển khai
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: ID chính sách sau cập nhật
 *       409:
 *         description: Phiên bản hoặc trạng thái đã thay đổi
 *   delete:
 *     tags: [Admin - Refund]
 *     summary: Xóa chính sách tương lai, cần version
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Đã xóa
 *       409:
 *         description: Phiên bản hoặc trạng thái đã thay đổi
 * /api/admin/refund-policies/models:
 *   get:
 *     tags: [Admin - Refund]
 *     summary: Danh mục dòng xe CMS đã đồng bộ
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Danh mục dòng xe
 * /api/admin/refund-policies/models/sync:
 *   post:
 *     tags: [Admin - Refund]
 *     summary: Đồng bộ danh mục hãng và dòng xe từ CMS
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Số dòng xe đã đồng bộ
 */
router.get('/', handler(async req => ({ policies: await service.list(), permissions: req.refundPermissions })));
router.get('/models', handler(() => service.getModels()));
router.post('/models/sync', write, handler(() => service.syncModels()));
router.post('/', write, handler(req => service.create(req.body, req.user.id)));
router.put('/:id', write, handler(req => service.mutate(req.params.id, req.body, req.user.id)));
router.delete('/:id', write, handler(req => service.mutate(req.params.id, req.query, req.user.id, true)));
module.exports = router;
