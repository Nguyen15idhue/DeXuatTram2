const chargingStationService = require('../services/chargingStationService');
const chargingStationDeletionService = require('../services/chargingStationDeletionService');

const sendError = (res, error) => {
  console.error('Charging station error:', error);
  res.status(error.statusCode || 500).json({
    success: false,
    message: error.message || 'Lỗi server'
  });
};

const actorOf = (req) => ({
  actorId: req.user ? req.user.id : null,
  actorRole: req.user ? req.user.role : null,
  ip: req.ip
});

exports.list = async (req, res) => {
  try {
    const { stage = '', tab = 'need', search = '', page = 1, limit = 20 } = req.query;
    const result = await chargingStationService.listChargingStations({ stage, tab, search, page, limit, user: req.user, filters: req.query });
    res.json({ success: true, data: result.items, pagination: result.pagination,
      ...(result.deliverySummary ? { deliverySummary: result.deliverySummary } : {}) });
  } catch (error) {
    sendError(res, error);
  }
};

exports.taskCounts = async (req, res) => {
  try {
    const data = await chargingStationService.getChargingStationTaskCounts(req.user);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.filterOptions = async (req, res) => {
  try {
    const data = await require('../services/chargingStationFilterService').options(req.user);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.exportExcel = async (req, res) => {
  try {
    const { stage, tab, search } = req.query;
    const { workbook, filename } = await require('../services/chargingStationExportService')
      .buildExport({ stage, tab, search, user: req.user, filters: req.query });
    const buffer = await workbook.xlsx.writeBuffer();
    res.set('Cache-Control', 'no-store');
    res.attachment(filename).send(Buffer.from(buffer));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error('Charging station export error:', error);
    res.status(500).json({ success: false, message: 'Không thể xuất Excel ON trạm' });
  }
};

exports.detail = async (req, res) => {
  try {
    const data = await chargingStationService.getChargingStationDetail(req.params.id, req.user);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.activity = async (req, res) => {
  try {
    const result = await chargingStationService.getChargingStationActivity(req.params.id, req.user, req.query);
    res.json({ success: true, data: result.items, pagination: result.pagination });
  } catch (error) {
    sendError(res, error);
  }
};

exports.deletePreview = async (req, res) => {
  try {
    const data = await chargingStationDeletionService.getDeletePreview(req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.remove = async (req, res) => {
  try {
    const data = await chargingStationDeletionService.deleteChargingStation(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã xóa ON trạm, phiếu liên quan và rollback tồn kho' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.createDirectFromProposal = async (req, res) => {
  try {
    const result = await chargingStationService.createDirectFromProposal(
      req.params.proposalId,
      req.user,
      req.body || {},
      actorOf(req)
    );
    res.status(result.created ? 201 : 200).json({
      success: true,
      data: result.record,
      created: result.created,
      proposal_status: result.proposal_status,
      message: result.created
        ? 'Đã chuyển đề xuất sang Đang triển khai và tạo bản ghi ON trạm'
        : 'Đề xuất đã có bản ghi ON trạm; không tạo trùng'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.cancelOnStation = async (req, res) => {
  try {
    const data = await chargingStationService.cancelOnStation(req.params.id, req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã hủy ON trạm và lưu trữ đề xuất' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.restoreOnStation = async (req, res) => {
  try {
    const data = await chargingStationService.restoreOnStation(req.params.id, req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã khôi phục ON trạm và đề xuất về trạng thái trước đó' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.startContract = async (req, res) => {
  try {
    const data = await chargingStationService.startContractSigning(req.params.id, req.user, actorOf(req), req.body || {});
    res.json({ success: true, data, message: 'Đã lưu trạng thái và ghi chú hợp đồng' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.completeContract = async (req, res) => {
  try {
    const data = await chargingStationService.completeContract(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã hoàn tất hợp đồng và chuyển trạng thái thanh toán sang Đang làm' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.startInfrastructure = async (req, res) => {
  try {
    const data = await chargingStationService.updateInfrastructureStatus(
      req.params.id,
      req.params.type,
      'start',
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã chuyển hạng mục sang trạng thái Đang làm' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.updateInfrastructure = async (req, res) => {
  try {
    const data = await chargingStationService.updateInfrastructureStatus(
      req.params.id, req.params.type, req.body || {}, req.user, actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã cập nhật trạng thái hạ tầng' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.updateInfrastructureConfirmation = async (req, res) => {
  try {
    const data = await chargingStationService.updateInfrastructureConfirmation(
      req.params.id, req.body || {}, req.user, actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã cập nhật xác nhận điều kiện đi trụ' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.completeInfrastructure = async (req, res) => {
  try {
    const data = await chargingStationService.updateInfrastructureStatus(
      req.params.id,
      req.params.type,
      'complete',
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã xác nhận hoàn thành hạng mục hạ tầng' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.requestEarlyDelivery = async (req, res) => {
  try {
    const data = await chargingStationService.requestEarlyDelivery(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã gửi đề xuất giao trụ sớm' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.extendDeadline = async (req, res) => {
  try {
    const data = await chargingStationService.extendOnboardingDeadline(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã gia hạn thêm 3 ngày cho ON trạm' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.createDeliveryExport = async (req, res) => {
  try {
    const data = await chargingStationService.createDeliveryExport(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã tạo phiếu xuất kho và chuyển trạng thái sang Đang giao trụ' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.confirmDelivery = async (req, res) => {
  try {
    const data = await chargingStationService.confirmDelivery(req.params.id, req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã xác nhận giao trụ đến nơi và chuyển sang bước lắp đặt' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.startInstallation = async (req, res) => {
  try {
    const data = await chargingStationService.updateInstallation(req.params.id, 'start', req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã chuyển trạng thái sang Đang lắp đặt' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.completeInstallation = async (req, res) => {
  try {
    const data = await chargingStationService.updateInstallation(req.params.id, 'complete', req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã hoàn tất lắp đặt và chuyển sang nghiệm thu' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.updateAcceptanceResult = async (req, res) => {
  try {
    const data = await chargingStationService.updateAcceptanceResult(
      req.params.id,
      req.body ? req.body.result : null,
      req.user,
      actorOf(req)
    );
    const message = req.body?.result === 'ACCEPT_PASSED'
      ? 'Đã xác nhận nghiệm thu đạt; trạm chuyển sang cấu hình'
      : 'Đã ghi nhận nghiệm thu không đạt';
    res.json({ success: true, data, message });
  } catch (error) {
    sendError(res, error);
  }
};

exports.previewBulkAcceptance = async (req, res) => {
  try {
    const data = await require('../services/chargingStationBulkAcceptanceService').preview(req.user);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.executeBulkAcceptance = async (req, res) => {
  try {
    const data = await require('../services/chargingStationBulkAcceptanceService').execute(req.body, req.user, {
      ...actorOf(req), disconnected: () => res.destroyed
    });
    if (!res.destroyed) res.json({ success: true, data });
  } catch (error) {
    if (!res.destroyed) sendError(res, error);
  }
};

exports.completeConfiguration = async (req, res) => {
  try {
    const data = await chargingStationService.completeConfiguration(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã hoàn tất cấu hình; trạm và đề xuất đã chuyển sang Hoạt động' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.markOnStationActive = async (req, res) => {
  try {
    const data = await chargingStationService.markOnStationActive(
      req.params.id,
      req.body || {},
      req.user,
      actorOf(req)
    );
    res.json({ success: true, data, message: 'Đã đánh dấu ON trạm; trạm và đề xuất đã chuyển sang Hoạt động' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.update = async (req, res) => {
  try {
    const data = await chargingStationService.updateChargingStation(req.params.id, req.body, actorOf(req));
    res.json({ success: true, data, message: 'Đã cập nhật ON trạm' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.changeStatus = async (req, res) => {
  try {
    const data = await chargingStationService.changeStatus(req.params.id, req.body, actorOf(req));
    res.json({ success: true, data, message: 'Đã chuyển trạng thái' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.updateAcceptance = async (req, res) => {
  try {
    const data = await chargingStationService.updateAcceptance(req.params.id, req.body, req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã cập nhật thông tin nghiệm thu' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.setAcceptanceFile = async (req, res) => {
  try {
    const data = await chargingStationService.setAcceptanceFile(req.params.id, req.body ? req.body.file_id : null, req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã lưu biên bản nghiệm thu' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.addImages = async (req, res) => {
  try {
    const data = await chargingStationService.addAcceptanceImages(req.params.id, req.body ? req.body.file_ids : [], req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã thêm ảnh nghiệm thu' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.removeImage = async (req, res) => {
  try {
    const data = await chargingStationService.removeAcceptanceImage(req.params.id, req.params.fileId, req.user, actorOf(req));
    res.json({ success: true, data, message: 'Đã xóa ảnh nghiệm thu' });
  } catch (error) {
    sendError(res, error);
  }
};
exports.committedExportItems = async (req, res) => {
  try {
    await require('../services/chargingStationAccessService').assertView(req.params.id, req.user);
    const data = await chargingStationService.getCommittedExportItems(req.params.id);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};
