const express = require('express');
const router = express.Router();
const { requireAuth, requireUserManager } = require('../middlewares/auth');
const proposalApprovalController = require('../controllers/proposalApprovalController');

/**
 * @swagger
 * /api/admin/proposal-approvals:
 *   get:
 *     tags: [Proposal Approvals]
 *     summary: Danh sách đề xuất cho trang Duyệt BCĐX
 *     description: >
 *       Quản trị viên, Back Office và TGĐ được xem theo phạm vi.
 *       TGĐ không có task (tab=pending trả rỗng), vẫn được từ chối duyệt tại chi tiết;
 *       cấu hình ký và yêu cầu cập nhật chỉ Back Office/SUPER_ADMIN.
 *       tab=all: PROPOSAL_REPORT_REVIEWING, PROPOSAL_REPORT_UPDATING, SIGNATURE_PENDING, APPROVED;
 *       tab=pending: PROPOSAL_REPORT_REVIEWING; tab=updating: PROPOSAL_REPORT_UPDATING;
 *       tab=completed: SIGNATURE_PENDING, APPROVED (chỉ hồ sơ đã upload file ký).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: tab
 *         schema:
 *           type: string
 *           enum: [all, pending, updating, completed]
 *           default: all
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 10
 *     responses:
 *       200:
 *         description: Thành công
 *       401:
 *         description: Chưa xác thực
 *       403:
 *         description: Không có quyền
 */
router.get('/', requireAuth, requireUserManager, proposalApprovalController.list);

/**
 * @swagger
 * /api/admin/proposal-approvals/filter-options:
 *   get:
 *     tags: [Proposal Approvals]
 *     summary: Tùy chọn bộ lọc trong phạm vi duyệt BCĐX
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Tùy chọn bộ lọc
 *       403:
 *         description: Không có quyền
 */
router.get('/filter-options', requireAuth, requireUserManager, proposalApprovalController.getFilterOptions);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}:
 *   get:
 *     tags: [Proposal Approvals]
 *     summary: Chi tiết đề xuất cho trang duyệt BCĐX
 *     description: Chỉ SUPER_ADMIN hoặc nhân sự thuộc Back Office được truy cập.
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
 *         description: Chi tiết đề xuất và file BCĐX
 *       403:
 *         description: Không có quyền
 *       404:
 *         description: Không tìm thấy đề xuất
 */
router.get('/:id', requireAuth, requireUserManager, proposalApprovalController.getProposal);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/request-update:
 *   put:
 *     tags: [Proposal Approvals]
 *     summary: Back Office yêu cầu cập nhật lại file BCĐX / thông tin đề xuất
 *     description: >
 *       Áp dụng cho đề xuất PROPOSAL_REPORT_REVIEWING. Bắt buộc mô tả; đề xuất chuyển sang
 *       PROPOSAL_REPORT_UPDATING, tạo Yêu cầu đề xuất loại UPDATE_INFO và thông báo
 *       người đề xuất + GĐTTKD đúng khu vực.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [description]
 *             properties:
 *               description:
 *                 type: string
 *     responses:
 *       200:
 *         description: Thành công
 *       400:
 *         description: Sai trạng thái hoặc thiếu mô tả
 *       403:
 *         description: Không có quyền
 *       404:
 *         description: Không tìm thấy đề xuất
 */
/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/tgd-reject:
 *   put:
 *     tags: [Proposal Approvals]
 *     summary: Back Office hoặc SUPER_ADMIN từ chối duyệt BCĐX
 *     description: >
 *       Chỉ SUPER_ADMIN hoặc nhân sự thuộc Back Office. Bắt buộc lý do; đề xuất chuyển PROPOSAL_REPORT_UPDATING,
 *       tạo Yêu cầu đề xuất REVISE_BCDX cho GĐTTKD khu vực, notify người đề xuất + GĐTTKD vùng.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Thành công
 *       400:
 *         description: Sai trạng thái hoặc thiếu lý do
 *       403:
 *         description: Không có quyền
 */
router.put('/:id/tgd-reject', requireAuth, requireUserManager, proposalApprovalController.tgdReject);

router.put('/:id/request-update', requireAuth, requireUserManager, proposalApprovalController.requestUpdate);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/signature-config:
 *   get:
 *     tags: [Proposal Approvals]
 *     summary: Cấu hình ký hiện tại của đề xuất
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
 *         description: Không tìm thấy đề xuất
 */
router.get('/:id/signature-config', requireAuth, requireUserManager, proposalApprovalController.getSignatureConfig);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/initial-signature-layout:
 *   put:
 *     tags: [Proposal Approvals]
 *     summary: Cập nhật người ký và vị trí ký nháy trong bước duyệt BCĐX
 *     description: Chỉ SUPER_ADMIN và Back Office khi đề xuất đang PROPOSAL_REPORT_REVIEWING.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [document_id, file_id, expected_version, initial_signers]
 *             properties:
 *               document_id:
 *                 type: integer
 *               file_id:
 *                 type: integer
 *               expected_version:
 *                 type: string
 *               initial_signers:
 *                 type: array
 *                 description: Danh sách người ký cùng các vị trí ký nháy của từng người.
 *     responses:
 *       200:
 *         description: Đã lưu cấu hình nháp; không chuyển trạng thái trình ký.
 *       403:
 *         description: Không có quyền chỉnh sửa.
 *       409:
 *         description: Trạng thái, PDF hoặc phiên bản cấu hình đã thay đổi.
 */
router.put('/:id/initial-signature-layout', requireAuth, requireUserManager, proposalApprovalController.updateInitialSignatureLayout);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/signer-candidates:
 *   get:
 *     tags: [Proposal Approvals]
 *     summary: Danh sách người ký thuộc Tổng giám đốc, Tài chính, Back Office, người đề xuất, người phụ trách và quản lý CTV
 *     description: >
 *       TGĐ phải thuộc Ban Tổng giám đốc và có chức vụ Tổng giám đốc, không gồm Phó TGĐ.
 *       Quản lý là toàn bộ cấp trên của nguoi_phu_trach khi người phụ trách là CTV.
 *       Chỉ tài khoản ACTIVE; khử trùng theo user ID, ưu tiên theo thứ tự nhóm nêu trên.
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
 *         description: Không tìm thấy đề xuất
 */
router.get('/:id/signer-candidates', requireAuth, requireUserManager, proposalApprovalController.getSignerCandidates);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/signature-anchors:
 *   get:
 *     tags: [Proposal Approvals]
 *     summary: Dò vị trí ô ký tự động từ PDF BCĐX
 *     description: >
 *       Đọc cấu hình đã lưu cùng tài liệu BCĐX để dò vị trí trong PDF ký.
 *       rồi dò tọa độ tuyệt đối (page, pos_x, pos_y chuẩn hóa 0..1, pos_y tính từ mép trên).
 *       Trả về danh sách anchor kèm user đã gán (user_id cố định hoặc lấy từ trường đề xuất),
 *       thiếu anchor thì nằm trong missing. Chỉ chạy khi đề xuất đang ở PROPOSAL_REPORT_REVIEWING
 *       và đã có file PDF ký.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *       - in: query
 *         name: document_id
 *         description: Bắt buộc nếu đề xuất có nhiều tài liệu.
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Thành công
 *       400:
 *         description: Đề xuất không ở trạng thái duyệt BCĐX
 *       409:
 *         description: Chưa có PDF ký
 *       404:
 *         description: Không tìm thấy đề xuất
 */
router.get('/:id/signature-anchors', requireAuth, requireUserManager, proposalApprovalController.detectSignatureAnchors);

router.get('/:id/download-all-files', requireAuth, requireUserManager, proposalApprovalController.downloadAllFiles);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/signature-config:
 *   put:
 *     tags: [Proposal Approvals]
 *     summary: Cấu hình vị trí ký và trình ký BCĐX
 *     description: >
 *       Áp dụng cho đề xuất PROPOSAL_REPORT_REVIEWING. Gửi toàn bộ documents với document_id,
 *       file_id chuẩn ký và danh sách người ký kèm vị trí; box_width và box_height chuẩn hóa 0..1.
 *       Mỗi tài liệu cần ít nhất một người ký. Chỉ khi mọi tài liệu được cấu hình, đề xuất mới chuyển
 *       sang SIGNATURE_PENDING. Payload file_id/signers cũ chỉ dùng với một tài liệu. Người ký phải là
 *       Tổng giám đốc thuộc Ban Tổng giám đốc, thuộc Phòng Tài chính/Back Office, là người đề xuất,
 *       người phụ trách hoặc cấp trên trong chuỗi quản lý của người phụ trách là CTV.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [back_office_note]
 *             properties:
 *               back_office_note:
 *                 type: string
 *                 maxLength: 4000
 *                 description: Ghi chú bắt buộc của Back Office cho vòng trình ký.
 *               file_id:
 *                 type: integer
 *               signers:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     user_id:
 *                       type: integer
 *                     signer_title:
 *                       type: string
 *                     page:
 *                       type: integer
 *                     pos_x:
 *                       type: number
 *                     pos_y:
 *                       type: number
 *                     box_width:
 *                       type: number
 *                     box_height:
 *               documents:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [document_id, file_id, signers]
 *                   properties:
 *                     document_id:
 *                       type: integer
 *                     file_id:
 *                       type: integer
 *                     signers:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           user_id:
 *                             type: integer
 *                           signer_title:
 *                             type: string
 *                           page:
 *                             type: integer
 *                           pos_x:
 *                             type: number
 *                           pos_y:
 *                             type: number
 *                           box_width:
 *                             type: number
 *                           box_height:
 *                             type: number
 *     responses:
 *       200:
 *         description: Thành công
 *       400:
 *         description: Sai trạng thái, thiếu người ký hoặc người ký ngoài danh sách cho phép
 *       403:
 *         description: Không có quyền
 *       404:
 *         description: Không tìm thấy đề xuất
 */
router.put('/:id/signature-config', requireAuth, requireUserManager, proposalApprovalController.configureSignature);

/**
 * @swagger
 * /api/admin/proposal-approvals/{id}/signature-config/withdraw:
 *   post:
 *     tags: [Proposal Approvals]
 *     summary: Thu hồi cấu hình ký trước khi có người ký
 *     description: Người tạo cấu hình có thể thu hồi toàn bộ cấu hình khi chưa có chữ ký; đề xuất quay lại bước duyệt BCĐX.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Cấu hình đã được thu hồi
 *       403:
 *         description: Không có quyền hoặc không phải người cấu hình
 *       409:
 *         description: Đã có chữ ký hoặc trạng thái không cho phép thu hồi
 */
router.post('/:id/signature-config/withdraw', requireAuth, requireUserManager, proposalApprovalController.withdrawSignatureConfig);

module.exports = router;
