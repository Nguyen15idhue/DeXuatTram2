const proposalReportService = require('../../services/proposalReportService');
const proposalReportGenerationService = require('../../services/proposalReportGenerationService');

const sendError = (res, error) => {
  console.error('Proposal report error:', error);
  res.status(error.statusCode || 500).json({
    success: false,
    message: error.message || 'Lỗi server',
    ...(error.documents ? { data: { documents: error.documents } } : {})
  });
};

exports.list = async (req, res) => {
  try {
    const {
      tab = 'all', search = '', page = 1, limit = 10,
      proposal_status, model, province, region, owner_user_id, manager_user_id, date_from, date_to
    } = req.query;
    const result = await proposalReportService.listProposals({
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

exports.filterOptions = async (req, res) => {
  try {
    const data = await proposalReportService.getFilterOptions(req.user);
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.detail = async (req, res) => {
  try {
    const data = await proposalReportService.getProposalDetail({ user: req.user, id: req.params.id });
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.upload = async (req, res) => {
  try {
    const body = req.body || {};
    const result = await proposalReportService.uploadReport({
      user: req.user,
      id: req.params.id,
      files: body.files,
      chotSoLuongTru: body.chot_so_luong_tru,
      ngayDuKienOn: body.ngay_du_kien_on,
      acceptConversionFailure: body.accept_conversion_failure,
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã tải lên tờ trình BCĐX và chuyển sang duyệt BCĐX'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.generate = async (req, res) => {
  try {
    let signaturePositions;
    if (req.body?.signature_positions !== undefined) {
      try {
        signaturePositions = JSON.parse(req.body.signature_positions);
      } catch {
        throw Object.assign(new Error('Danh sách ô ký không hợp lệ'), { statusCode: 400 });
      }
    }
    let initialSignaturePositions;
    if (req.body?.initial_signature_positions !== undefined) {
      try {
        initialSignaturePositions = JSON.parse(req.body.initial_signature_positions);
      } catch {
        throw Object.assign(new Error('Danh sách chữ ký nháy không hợp lệ'), { statusCode: 400 });
      }
    }
    const result = await proposalReportGenerationService.generate({
      proposalId: req.params.id,
      proof: req.body?.proof,
      signaturePositions,
      initialSignaturePositions,
      pdfBuffer: req.file?.buffer,
      confirmModelChange: req.body?.confirm_model_change === 'true',
      user: req.user,
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã gửi tờ trình BCĐX từ mẫu sang bước duyệt'
    });
  } catch (error) {
    sendError(res, error);
  }
};

exports.generatePair = async (req, res) => {
  try {
    let payload;
    try {
      payload = JSON.parse(req.body?.documents);
    } catch {
      throw Object.assign(new Error('Danh sách BCĐX không hợp lệ'), { statusCode: 400 });
    }
    if (!Array.isArray(payload?.entries)
      || payload.entries.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) {
      throw Object.assign(new Error('Danh sách BCĐX không hợp lệ'), { statusCode: 400 });
    }
    const entries = payload.entries.map((entry) => ({
      model: entry.model,
      proof: entry.proof,
      signaturePositions: entry.signature_positions,
      initialSignaturePositions: entry.initial_signature_positions,
      retainedDocumentId: entry.retained_document_id,
      pdfBuffer: req.files?.[`file_${entry.model}`]?.[0]?.buffer
    }));
    const result = await proposalReportGenerationService.generatePair({
      proposalId: req.params.id, user: req.user, entries,
      confirmRetained: payload.confirm_retained === true, ip: req.ip
    });
    res.json({ success: true, data: result, message: 'Đã gửi bộ BCĐX sang bước duyệt' });
  } catch (error) {
    sendError(res, error);
  }
};

exports.generationOptions = async (req, res) => {
  try {
    const data = await proposalReportGenerationService.listPreviewOptions({
      proposalId: req.params.id, user: req.user
    });
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.saveGenerationDraft = async (req, res) => {
  try {
    const data = await proposalReportService.saveGenerationDraft({
      user: req.user, id: req.params.id, chotSoLuongTru: req.body?.chot_so_luong_tru,
      ngayDuKienOn: req.body?.ngay_du_kien_on, revision: req.body?.revision, ip: req.ip,
      fieldEdits: req.body?.field_edits, expectedProposalRevision: req.body?.proposal_revision
    });
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
};

exports.generationPreview = async (req, res) => {
  try {
    const result = await proposalReportGenerationService.preview({
      proposalId: req.params.id,
      templateId: req.body?.template_id,
      values: req.body?.values,
      inputs: req.body?.inputs,
      chotSoLuongTru: req.body?.chot_so_luong_tru,
      savedDraftRevision: req.body?.saved_draft_revision,
      savedProposalRevision: req.body?.proposal_revision,
      reportModel: req.body?.report_model,
      user: req.user
    });
    if (req.query.format === 'json') {
      return res.set('Cache-Control', 'no-store').json({
        success: true,
        data: {
          pdf: result.pdfBuffer.toString('base64'),
          docx: result.docxBuffer.toString('base64'),
          warnings: [...(result.warnings || []), ...(result.fontWarnings || [])],
          blocking: result.blocking || [],
          signature_anchors: result.signatureAnchors,
          proof: result.proof
        }
      });
    }
    res.set({
      'Cache-Control': 'no-store',
      'Content-Type': 'application/pdf',
      'X-Preview-Warnings': encodeURIComponent(JSON.stringify([...(result.warnings || []), ...(result.fontWarnings || [])])),
      'Access-Control-Expose-Headers': 'X-Preview-Warnings'
    }).send(result.pdfBuffer);
  } catch (error) {
    sendError(res, error);
  }
};

exports.requestRevision = async (req, res) => {
  try {
    const result = await proposalReportService.requestRevision({
      user: req.user,
      id: req.params.id,
      description: req.body ? req.body.description : '',
      ip: req.ip
    });
    res.json({
      success: true,
      data: result,
      message: 'Đã yêu cầu tạo lại tờ trình BCĐX'
    });
  } catch (error) {
    sendError(res, error);
  }
};
