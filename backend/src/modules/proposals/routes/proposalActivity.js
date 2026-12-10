const express = require('express');
const router = express.Router();
const { requireAuth, requireUserManager } = require('../../../middlewares/auth');
const requireTimelineViewer = require('../middlewares/proposalTimelineAccess');
const proposalActivityController = require('../controllers/proposalActivityController');

/**
 * @swagger
 * /api/admin/proposal-logs:
 *   get:
 *     tags: [Proposal Activity]
 *     summary: Log hoạt động đề xuất (tab mới trong Audit Log)
 *     description: ADMIN/SUPER xem toàn bộ, SALES chỉ xem hoạt động trong nhánh của mình.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: id
 *         schema:
 *           type: integer
 *         description: Tìm theo ID dòng log
 *       - in: query
 *         name: proposal_id
 *         schema:
 *           type: integer
 *       - in: query
 *         name: code
 *         schema:
 *           type: string
 *         description: Tìm theo mã đề xuất (ma_de_xuat/tracking_code)
 *       - in: query
 *         name: actor
 *         schema:
 *           type: string
 *         description: Tìm theo tên người thực hiện
 *       - in: query
 *         name: action
 *         schema:
 *           type: string
 *           enum: [created, updated, status_change, status_change_denied, station_created, auto_failed]
 *       - in: query
 *         name: source
 *         schema:
 *           type: string
 *           enum: [user, script, system_auto, admin_override]
 *       - in: query
 *         name: date_from
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: date_to
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: Thành công
 *       401:
 *         description: Chưa xác thực
 *       403:
 *         description: Không có quyền
 */
router.get('/', requireAuth, requireUserManager, proposalActivityController.getAll);

/**
 * @swagger
 * /api/admin/proposal-logs/journey:
 *   get:
 *     tags: [Proposal Activity]
 *     summary: Log hành trình (journey_activity_logs) — tab Hành trình trong Audit Log
 *     description: Phân quyền y hệt lịch sử đồng bộ (ADMIN/SUPER tất cả, SALES theo nhánh).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: id
 *         schema:
 *           type: integer
 *       - in: query
 *         name: code
 *         schema:
 *           type: string
 *         description: Tìm theo mã Lead / tên Lead
 *       - in: query
 *         name: actor
 *         schema:
 *           type: string
 *       - in: query
 *         name: action
 *         schema:
 *           type: string
 *       - in: query
 *         name: entity_type
 *         schema:
 *           type: string
 *       - in: query
 *         name: source
 *         schema:
 *           type: string
 *       - in: query
 *         name: date_from
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: date_to
 *         schema:
 *           type: string
 *           format: date
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: Thành công
 *       403:
 *         description: Không có quyền
 */
router.get('/journey', requireAuth, requireUserManager, proposalActivityController.getJourney);

/**
 * @swagger
 * /api/admin/proposal-logs/{proposalId}/timeline:
 *   get:
 *     tags: [Proposal Activity]
 *     summary: Timeline hoạt động của 1 đề xuất (popup Xem log)
 *     description: >
 *       Không có context giữ nguyên quyền và dữ liệu cũ. Có context kiểm tra lại quyền
 *       của API chi tiết tương ứng (không cấp quyền Audit Log, tệp hoặc thao tác ghi).
 *       signature dùng chung cho chi tiết và trang ký BCĐX, gồm ký nháy và lịch sử.
 *       request yêu cầu requestId thuộc đúng đề xuất và quyền update-context;
 *       signature-config dùng quyền GET signature-config. Đọc mới mỗi lần, không ghi
 *       dữ liệu và không trả IP khi dùng context.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: proposalId
 *         required: true
 *         schema:
 *           type: integer
 *       - in: query
 *         name: context
 *         schema:
 *           type: string
 *           enum: [general, grading, review, layout, report, approval, signature, request, signature-config]
 *       - in: query
 *         name: requestId
 *         description: Bắt buộc với context=request; ID yêu cầu đang mở thuộc proposalId.
 *         schema:
 *           type: integer
 *           minimum: 1
 *     responses:
 *       200:
 *         description: Thành công
 *       400:
 *         description: Context/ID không hợp lệ hoặc hồ sơ/yêu cầu không còn ở trạng thái cho phép
 *       401:
 *         description: Chưa xác thực
 *       403:
 *         description: Ngoài phạm vi đề xuất được phép xem
 *       404:
 *         description: Không tìm thấy đề xuất
 */
router.get('/:proposalId/timeline', requireAuth, requireTimelineViewer, proposalActivityController.timeline);

module.exports = router;
