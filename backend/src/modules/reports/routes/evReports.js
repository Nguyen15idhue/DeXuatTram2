const express = require('express');
const router = express.Router();
const { requireAuth, requireUserManager, optionalAuth } = require('../../../middlewares/auth');
const { guestSubmitLimiter, guestTrackLimiter, excelLimiter, publicDataLimiter } = require('../../../middlewares/rateLimits');
const { adminLimiter } = require('../../../middlewares/rateLimits');
const { validateCreateEvReport, validateUpdateEvReport } = require('../../../middlewares/validators');
const evReportController = require('../controllers/evReportController');

/**
 * @swagger
 * /api/ev-reports:
 *   get:
 *     tags: [EvReports]
 *     summary: Lấy danh sách điểm sạc do khách chia sẻ (công khai, rút gọn)
 *     description: Hiển thị trên bản đồ. Không trả tên/SĐT khi chưa đăng nhập; có token thì trả thêm full_name/phone để hiện trong popup marker.
 *     responses:
 *       200:
 *         description: Thành công
 */
router.get('/', optionalAuth, evReportController.getAll);

/**
 * @swagger
 * /api/ev-reports/{id}:
 *   get:
 *     tags: [EvReports]
 *     summary: Lấy thông tin điểm sạc theo ID (công khai, rút gọn)
 *     description: Không trả tên/SĐT khi chưa đăng nhập; có token thì trả thêm full_name/phone.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Thành công
 *       404:
 *         description: Không tìm thấy vị trí chia sẻ
 */
router.get('/:id', optionalAuth, evReportController.getById);

/**
 * @swagger
 * /api/ev-reports/guest:
 *   post:
 *     tags: [EvReports]
 *     summary: Khách nặc danh gửi vị trí sạc xe điện (không cần đăng nhập)
 *     description: Không ảnh, không tracking code. 1 SĐT gửi được nhiều record. SĐT bắt buộc ở validator.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [full_name, phone, latitude, longitude, hang_xe]
 *             properties:
 *               full_name:
 *                 type: string
 *                 example: Nguyen Van A
 *               phone:
 *                 type: string
 *                 pattern: '^\d{10}$'
 *                 example: 0912345678
 *               latitude:
 *                 type: number
 *                 minimum: -90
 *                 maximum: 90
 *               longitude:
 *                 type: number
 *                 minimum: -180
 *                 maximum: 180
 *               hang_xe:
 *                 type: string
 *                 example: VinFast
 *               province:
 *                 type: string
 *               ward:
 *                 type: string
 *               address:
 *                 type: string
 *               captcha_token:
 *                 type: string
 *     responses:
 *       201:
 *         description: Gửi thành công
 *       400:
 *         description: Dữ liệu không hợp lệ
 *       429:
 *         description: Quá nhiều yêu cầu
 */
router.post('/guest', guestSubmitLimiter, validateCreateEvReport, evReportController.createGuest);

/**
 * @swagger
 * /api/ev-reports/check-nearby-public:
 *   post:
 *     tags: [EvReports]
 *     summary: Kiểm tra trùng vị trí (public, chỉ cảnh báo mềm, không chặn)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [latitude, longitude]
 *             properties:
 *               latitude:
 *                 type: number
 *               longitude:
 *                 type: number
 *               radius_m:
 *                 type: number
 *                 default: 200
 *     responses:
 *       200:
 *         description: Thành công
 *       400:
 *         description: Dữ liệu không hợp lệ
 */
router.post('/check-nearby-public', guestTrackLimiter, evReportController.checkNearbyPublic);

/**
 * @swagger
 * /api/ev-reports/nearby-stations:
 *   post:
 *     tags: [EvReports]
 *     summary: Tìm trạm và điểm từ đề xuất trong bán kính 50 km (công khai, chỉ đọc)
 *     description: Chỉ gồm ACTIVE và DEPLOYING, gần nhất trước. Trạm được ưu tiên nếu đã liên kết; điểm đề xuất chỉ trả mã marker, tọa độ, khoảng cách, nguồn và trạng thái.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [latitude, longitude]
 *             properties:
 *               latitude: { type: number, minimum: -90, maximum: 90 }
 *               longitude: { type: number, minimum: -180, maximum: 180 }
 *     responses:
 *       200:
 *         description: Danh sách trạm và điểm từ đề xuất
 *       400:
 *         description: Tọa độ không hợp lệ
 *       429:
 *         description: Quá nhiều yêu cầu
 */
router.post('/nearby-stations', publicDataLimiter, evReportController.getNearbyStations);

/**
 * @swagger
 * /api/ev-reports/admin/list:
 *   get:
 *     tags: [EvReports]
 *     summary: Danh sách vị trí sạc cho quản trị (full, gồm PII)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Thành công
 */
router.get('/admin/list', requireAuth, requireUserManager, evReportController.adminList);

/**
 * @swagger
 * /api/ev-reports/admin/export:
 *   get:
 *     tags: [EvReports]
 *     summary: Xuất toàn bộ nhu cầu sạc xe ra Excel
 *     description: Bao gồm các trường động và dữ liệu cũ; không áp dụng tìm kiếm.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: File Excel chứa toàn bộ nhu cầu
 *       401:
 *         description: Chưa đăng nhập
 *       403:
 *         description: Không có quyền xuất dữ liệu
 */
router.get('/admin/export', requireAuth, requireUserManager, adminLimiter, excelLimiter, evReportController.adminExportExcel);

/**
 * @swagger
 * /api/ev-reports/admin/google-sheet/status:
 *   get:
 *     tags: [EvReports]
 *     summary: Xem trạng thái đồng bộ Google Sheet
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Trạng thái cấu hình và lượt đồng bộ gần nhất
 */
router.get(
  '/admin/google-sheet/status',
  requireAuth,
  requireUserManager,
  adminLimiter,
  evReportController.adminSheetSyncStatus,
);

/**
 * @swagger
 * /api/ev-reports/admin/google-sheet/sync:
 *   post:
 *     tags: [EvReports]
 *     summary: Đồng bộ khách hàng mới sang Google Sheet
 *     description: Chỉ thêm bản ghi có nhu cầu hợp tác và chưa có ev_report_id trong Sheet; không cập nhật các hàng đã tồn tại.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Đồng bộ hoàn tất
 *       409:
 *         description: Đang có lượt đồng bộ khác
 */
router.post(
  '/admin/google-sheet/sync',
  requireAuth,
  requireUserManager,
  adminLimiter,
  evReportController.adminSyncSheet,
);

/**
 * @swagger
 * /api/ev-reports/admin/{id}:
 *   get:
 *     tags: [EvReports]
 *     summary: Chi tiết điểm sạc cho quản trị (full)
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
 *         description: Thành công
 *       404:
 *         description: Không tìm thấy vị trí chia sẻ
 */
router.get('/admin/:id', requireAuth, requireUserManager, evReportController.adminGetById);

/**
 * @swagger
 * /api/ev-reports/admin/{id}:
 *   put:
 *     tags: [EvReports]
 *     summary: Sửa nội dung điểm sạc (quản trị)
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
 *         description: Thành công
 */
router.put('/admin/:id', requireAuth, requireUserManager, validateUpdateEvReport, evReportController.adminUpdate);

/**
 * @swagger
 * /api/ev-reports/admin/{id}:
 *   delete:
 *     tags: [EvReports]
 *     summary: Xóa điểm sạc (quản trị)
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
 *         description: Thành công
 */
router.delete('/admin/:id', requireAuth, requireUserManager, evReportController.adminDelete);

/**
 * @swagger
 * /api/ev-reports/admin/{id}/create-proposal:
 *   post:
 *     tags: [EvReports]
 *     summary: Tạo đề xuất trạm từ điểm sạc (prefill tọa độ + liên hệ)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       201:
 *         description: Tạo đề xuất thành công
 */
router.post('/admin/:id/create-proposal', requireAuth, requireUserManager, evReportController.adminCreateProposal);

module.exports = router;
