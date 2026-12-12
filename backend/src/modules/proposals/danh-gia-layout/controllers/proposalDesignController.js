const proposalDesignService = require('../../services/proposalDesignService');

const sendError = (res, error) => {
  console.error('Proposal layout error:', error);
  res.status(error.statusCode || 500).json({
    success: false,
    message: error.message || 'Lỗi server'
  });
};

exports.list = async (req, res) => {
  try {
    const {
      tab = 'all', search = '', page = 1, limit = 20,
      proposal_status, model, province, region, owner_user_id, manager_user_id, date_from, date_to
    } = req.query;
    const result = await proposalDesignService.listProposals({
      user: req.user,
      tab,
      search,
      page,
      limit,
      filters: {
        proposalStatus: proposal_status,
        model,
        province,
        region,
        ownerUserId: owner_user_id,
        managerUserId: manager_user_id,
        dateFrom: date_from,
        dateTo: date_to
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

exports.downloadLayoutFiles = async (req, res) => {
  try {
    const result = await proposalDesignService.downloadLayoutFiles({
      user: req.user,
      tab: req.query.tab || 'all',
      search: req.query.search || '',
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
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
    res.send(result.buffer);
  } catch (error) {
    sendError(res, error);
  }
};

exports.exportExcel = async (req, res) => {
  try {
    const result = await proposalDesignService.exportProposals({
      user: req.user,
      tab: req.query.tab || 'all',
      search: req.query.search || '',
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
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.attachment(result.filename).send(result.buffer);
  } catch (error) {
    sendError(res, error);
  }
};

exports.filterOptions = async (req, res) => {
  try {
    const data = await proposalDesignService.getFilterOptions({ user: req.user });
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.detail = async (req, res) => {
  try {
    const data = await proposalDesignService.getProposalDetail({
      user: req.user,
      id: req.params.id
    });
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.update = async (req, res) => {
  try {
    const body = req.body || {};
    const result = await proposalDesignService.updateLayout({
      user: req.user,
      id: req.params.id,
      files: body.files,
      approve: body.approve === true || body.approve === 'true' || body.approve === 1,
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: result.approved ? 'Đã duyệt bản vẽ layout và chuyển sang lập tờ trình BCĐX' : 'Đã lưu bản vẽ layout'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.requestSupplement = async (req, res) => {
  try {
    const result = await proposalDesignService.requestSupplement({
      user: req.user,
      id: req.params.id,
      description: req.body ? req.body.description : '',
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: `Đã gửi yêu cầu bổ sung thông tin (lần ${result.roundNo})`
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.cancel = async (req, res) => {
  try {
    const result = await proposalDesignService.cancelProposal({
      user: req.user,
      id: req.params.id,
      reason: req.body ? req.body.reason : '',
      ip: req.ip
    });
    res.json({ success: true, data: result, message: 'Đã hủy đề xuất' });
  } catch (error) {
    sendError(res, error);
  }
};
