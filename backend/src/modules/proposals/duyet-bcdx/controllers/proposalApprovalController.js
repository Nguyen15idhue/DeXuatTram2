const proposalApprovalService = require('../../services/proposalApprovalService');

const sendError = (res, error) => {
  console.error('Proposal approval error:', error);
  res.status(error.statusCode || 500).json({
    success: false,
    message: error.message || 'Lỗi server'
  });
};

exports.list = async (req, res) => {
  try {
    const { tab = 'all', search = '', page = 1, limit = 10 } = req.query;
    const result = await proposalApprovalService.listProposals({
      user: req.user,
      tab,
      search,
      page,
      limit,
      filters: {
        proposalStatus: req.query.proposal_status,
        model: req.query.model,
        province: req.query.province,
        region: req.query.region,
        ownerUserId: req.query.owner_user_id,
        managerUserId: req.query.manager_user_id,
        dateFrom: req.query.date_from,
        dateTo: req.query.date_to
      }
    });
    res.json({
      success: true,
      data: await require('../../../charging-stations/services/workflowStatusTimeService').attachProposalStatusTimes(result.proposals),
      pagination: result.pagination,
      meta: result.meta
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.getFilterOptions = async (req, res) => {
  try {
    const data = await proposalApprovalService.getFilterOptions(req.user);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.getProposal = async (req, res) => {
  try {
    const result = await proposalApprovalService.getProposal({
      user: req.user,
      id: req.params.id
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(res, error);
  }
};

exports.requestUpdate = async (req, res) => {
  try {
    const result = await proposalApprovalService.requestUpdate({
      user: req.user,
      id: req.params.id,
      description: req.body ? req.body.description : '',
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã yêu cầu cập nhật thông tin đề xuất'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.tgdReject = async (req, res) => {
  try {
    const result = await proposalApprovalService.tgdReject({
      user: req.user,
      id: req.params.id,
      reason: req.body ? req.body.reason : '',
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã từ chối duyệt BCĐX và gửi yêu cầu cập nhật lại'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.getSignatureConfig = async (req, res) => {
  try {
    const result = await proposalApprovalService.getSignatureConfig({
      user: req.user,
      id: req.params.id
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(res, error);
  }
};

exports.updateInitialSignatureLayout = async (req, res) => {
  try {
    const body = req.body || {};
    const result = await proposalApprovalService.updateInitialSignatureLayout({
      user: req.user,
      id: req.params.id,
      documentId: body.document_id,
      fileId: body.file_id,
      expectedVersion: body.expected_version,
      initialSigners: body.initial_signers,
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã lưu cấu hình người ký và vị trí ký nháy'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.getSignerCandidates = async (req, res) => {
  try {
    const result = await proposalApprovalService.getSignerCandidates({
      user: req.user,
      id: req.params.id
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(res, error);
  }
};

exports.detectSignatureAnchors = async (req, res) => {
  try {
    const result = await proposalApprovalService.detectSignatureAnchors({
      user: req.user,
      id: req.params.id,
      documentId: req.query.document_id
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(res, error);
  }
};

exports.downloadAllFiles = async (req, res) => {
  try {
    const result = await proposalApprovalService.downloadAllProposalFiles({
      user: req.user,
      id: req.params.id
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.send(result.buffer);
  } catch (error) {
    sendError(res, error);
  }
};
exports.configureSignature = async (req, res) => {
  try {
    const body = req.body || {};
    const result = await proposalApprovalService.configureSignature({
      user: req.user,
      id: req.params.id,
      fileId: body.file_id,
      signers: body.signers,
      documents: body.documents,
      backOfficeNote: body.back_office_note,
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã cấu hình trình ký BCĐX'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.withdrawSignatureConfig = async (req, res) => {
  try {
    const result = await proposalApprovalService.withdrawSignatureConfig({
      user: req.user,
      id: req.params.id,
      reason: req.body ? req.body.reason : '',
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã thu hồi cấu hình ký'
    });
  } catch (error) {
    sendError(res, error);
  }
};
