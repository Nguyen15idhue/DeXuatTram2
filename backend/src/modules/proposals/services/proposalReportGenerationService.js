const pool = require('../../../utils/db');
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const jwt = require('jsonwebtoken');
const fileService = require('../../../services/fileService');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const documentService = require('../../documents/services/documentService');
const documentTemplateService = require('../../documents/services/documentTemplateService');
const libreOfficeService = require('../../documents/services/libreOfficeService');
const { SYSTEM_DATE_TOKENS, MANAGER_PHONE_TOKENS } = require('../../documents/services/documentSystemTokens');
const { getInputFields, validateInputs, renderDocument } = require('../../documents/services/documentRendering');
const documentFormula = require('../../documents/services/documentFormula');
const documentSignatureBoxService = require('../../documents/services/documentSignatureBoxService');
const documentQrService = require('../../documents/services/documentQrService');

const EDIT_STATUSES = new Set([
  'PROPOSAL_REPORT_CREATING',
  'PROPOSAL_REPORT_RE_CREATING',
  'PROPOSAL_REPORT_UPDATING'
]);
const EDITABLE_TYPES = new Set(['text', 'textarea', 'email', 'phone', 'url', 'number', 'date']);
const FORBIDDEN_KEYS = new Set([
  '__proto__', 'prototype', 'constructor', 'id', 'user_id', 'status', 'custom_data',
  'ma_de_xuat', 'ma_de_xuat_gen', 'tracking_code', 'created_at', 'updated_at',
  'note', 'review_level', 'signed_file_id', 'station_id', 'reject_reason',
  'reviewed_by', 'reviewed_at', 'quy_hoach_score', 'quy_hoach_note', 'phap_ly_score', 'phap_ly_note',
  'tong_gia_tri_chot', 'chot_so_luong_tru'
]);
const EDITABLE_COLUMNS = new Set([
  'owner_name', 'owner_phone', 'address', 'area', 'description',
  'latitude', 'longitude', 'land_type', 'ngay_du_kien_on'
]);
const COLUMN_TEXT_LIMITS = { owner_name: 100, owner_phone: 20, address: 255, area: 50, land_type: 100 };
const SIGN_ANCHOR_RE = /^\{sign_[a-z0-9_]+\}$/i;
const DEFAULT_SIGNATURE_BOX = { width: 0.30, height: 0.10 };
const DEFAULT_QR = { size_cm: 4, width_px: 600 };
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

const tokenNameOf = (raw) => String(raw || '').trim().replace(/^\{|\}$/g, '');

const signatureBoxFor = (mapping) => {
  const configured = mapping.signatureBox || {};
  const width = configured.width == null ? DEFAULT_SIGNATURE_BOX.width : Number(configured.width);
  const height = configured.height == null ? DEFAULT_SIGNATURE_BOX.height : Number(configured.height);
  if (!Number.isFinite(width) || width <= 0 || width > 1
      || !Number.isFinite(height) || height <= 0 || height > 1) {
    throw error('Kích thước ô ký phải lớn hơn 0 và không vượt quá 1');
  }
  return { width, height: Math.max(DEFAULT_SIGNATURE_BOX.height, height) };
};

/** Dong nhat danh sach anchor ky: token {sign_*} trong mau + nhan/size tu mapping.signers. */
const buildAnchorPlan = (mapping, tokens) => {
  const configured = new Map();
  (Array.isArray(mapping.signers) ? mapping.signers : []).forEach((item) => {
    if (item && item.anchor_token) configured.set(tokenNameOf(item.anchor_token).toLowerCase(), item);
  });

  const plan = [];
  const seen = new Set();
  for (const item of tokens) {
    const raw = typeof item === 'string' ? item : item?.token;
    if (typeof raw !== 'string' || !SIGN_ANCHOR_RE.test(raw.trim())) continue;
    const anchorToken = tokenNameOf(raw);
    const key = anchorToken.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const binding = configured.get(key) || {};
    const isAreaManager = key.includes('gdkv');
    plan.push({
      anchor_token: anchorToken,
      label: String(binding.label || '').trim() || `Ký: ${anchorToken.replace(/^sign_/i, '').replace(/_/g, ' ').toUpperCase()}`,
      signer_title: binding.signer_title || null,
      user_id: binding.user_id || null,
      mode: binding.mode || (binding.field || isAreaManager ? 'field' : 'fixed'),
      field: binding.field === 'sales_quan_ly' && isAreaManager
        ? 'nguoi_phu_trach'
        : (binding.field || (isAreaManager && !binding.mode ? 'nguoi_phu_trach' : null))
    });
  }
  return plan;
};

const resolveQrConfig = (mapping, tokens) => {
  const cfg = (mapping.qr && typeof mapping.qr === 'object') ? mapping.qr : {};
  if (cfg.enabled === false) return null;
  const token = tokenNameOf(cfg.token) || documentQrService.detectQrToken(tokens);
  if (!token) return null;
  return {
    token,
    sizeCm: Number(cfg.size_cm) > 0 ? Number(cfg.size_cm) : DEFAULT_QR.size_cm,
    widthPx: Number(cfg.width_px) > 0 ? Number(cfg.width_px) : DEFAULT_QR.width_px,
    margin: cfg.margin,
    ecLevel: cfg.ecLevel
  };
};

const buildProposalUrl = (proposalId) => {
  const base = String(process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
  return `${base}/admin/proposals/chi-tiet/${Number(proposalId)}`;
};

const loadContext = async (proposalId, user) => {
  const id = Number(proposalId);
  if (!Number.isSafeInteger(id) || id <= 0) throw error('Đề xuất không hợp lệ');
  const [rows] = await pool.query('SELECT * FROM station_proposals WHERE id = ? LIMIT 1', [id]);
  if (!rows.length) throw error('Không tìm thấy đề xuất', 404);
  const reports = require('./proposalReportService');
  const scope = await reports.resolveScope(user);
  if (!await reports.canUploadReport(scope, rows[0])) {
    throw error('Bạn không có quyền tạo tờ trình BCĐX cho đề xuất này', 403);
  }
  if (!EDIT_STATUSES.has(rows[0].status)) {
    throw error('Đề xuất không ở trạng thái lập tờ trình BCĐX', 409);
  }
  const fields = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const proposal = dynamicUtils.mergeData(rows[0], fields);
  return { proposal, rawProposal: rows[0], fields, model: proposal.mo_hinh_dau_tu || '' };
};

const snapshotHash = (proposal) => crypto.createHash('sha256').update(JSON.stringify(proposal)).digest('hex');
const proofSecret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required for BCĐX preview');
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('proposal-report-preview-v1').digest();
};
const managerPhoneTokens = (mapping, zip) => MANAGER_PHONE_TOKENS.filter(name =>
  !Object.hasOwn(mapping.tokens || {}, name) && documentTemplateService.hasDocumentToken(zip, name));
const phoneHash = (value) => crypto.createHmac('sha256', proofSecret())
  .update(JSON.stringify([value.id, value.role, value.phone])).digest('hex');
exports.phoneHash = phoneHash;

const getAvailableTemplates = async (model) => {
  const templates = await documentTemplateService.listTemplates();
  return templates.filter((template) => (
    template.status === 'active'
    && template.file_id
    && ['station_proposals', 'proposal_report'].includes(template.entity)
    && (!template.model || template.model === model)
  ));
};

const usedInputFields = (mapping, zip) => {
  const fields = getInputFields(mapping);
  if (!fields.length) return fields;
  const dependencies = new Set(documentFormula.scalarPlan(mapping).flatMap(formula => formula.dependencies));
  return fields.filter(field => dependencies.has(field.key)
    || documentTemplateService.hasDocumentToken(zip, field.key));
};

const editableFields = (template, fields, proposal) => {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const result = new Map();
  for (const [name, binding] of Object.entries(template.mapping?.tokens || {})) {
    if (Object.hasOwn(SYSTEM_DATE_TOKENS, name)) continue;
    if (!binding || binding.source !== 'field' || result.has(binding.key)) continue;
    const field = byKey.get(binding.key);
    if (!field || FORBIDDEN_KEYS.has(field.key) || !EDITABLE_TYPES.has(field.type)) continue;
    if (field.source_type === 'fixed' && !EDITABLE_COLUMNS.has(field.key)) continue;
    const value = proposal[field.key];
    if (value !== null && value !== undefined && typeof value === 'object' && !(value instanceof Date)) continue;
    const dateValue = value instanceof Date
      ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
      : value;
    result.set(field.key, {
      key: field.key,
      label: field.label || field.key,
      type: field.type,
      value: dateValue ?? ''
    });
  }
  return [...result.values()];
};

const normalizeValues = (values, allowed, validate = false) => {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw error('Dữ liệu đề xuất không hợp lệ');
  const overrides = {};
  for (const [key, value] of Object.entries(values)) {
    const field = allowed.get(key);
    if (!field || typeof value !== 'string' || value.length > 10000) {
      throw error(`Dữ liệu đề xuất không hợp lệ hoặc không được phép: ${key}`);
    }
    if (field.type === 'number' && value !== '' && !Number.isFinite(Number(value))) {
      throw error(`${field.label}: số không hợp lệ`);
    }
    if (field.type === 'date' && value !== '') {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      const date = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
      if (!date || date.toISOString().slice(0, 10) !== value) throw error(`${field.label}: ngày không hợp lệ`);
    }
    if (validate) {
      const errors = dynamicUtils.validateField(field, value);
      if (errors.length) throw error(errors.join('; '));
      if (field.source_type === 'fixed' && COLUMN_TEXT_LIMITS[key] && value.length > COLUMN_TEXT_LIMITS[key]) {
        throw error(`${field.label}: tối đa ${COLUMN_TEXT_LIMITS[key]} ký tự`);
      }
      if (['latitude', 'longitude'].includes(key) && value !== ''
        && Math.abs(Number(value)) > (key === 'latitude' ? 90 : 180)) throw error(`${field.label}: tọa độ không hợp lệ`);
    }
    overrides[key] = field.type === 'number' && value !== '' ? Number(value) : value;
  }
  return overrides;
};

exports.normalizeGenerationEdits = async ({ entries, proposal, fields }) => {
  if (!Array.isArray(entries) || entries.length > 2) throw error('Danh sách mẫu BCĐX không hợp lệ');
  const merged = dynamicUtils.mergeData(proposal, fields);
  const templates = await documentTemplateService.listTemplates();
  const updates = {};
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || !Number.isSafeInteger(Number(entry.template_id)) || Number(entry.template_id) <= 0) {
      throw error('Mẫu BCĐX không hợp lệ');
    }
    const template = templates.find(item => Number(item.id) === Number(entry.template_id)
      && item.status === 'active' && item.file_id
      && ['station_proposals', 'proposal_report'].includes(item.entity)
      && (!item.model || item.model === merged.mo_hinh_dau_tu
        || (merged.mo_hinh_dau_tu === 'NQ_LK' && ['NQ', 'LK'].includes(item.model))));
    if (!template) throw error('Mẫu không khả dụng hoặc không phù hợp mô hình đề xuất');
    const allowed = new Map(editableFields(template, fields, merged)
      .filter(field => {
        const definition = fields.find(item => item.key === field.key);
        return definition.source_type === 'json'
          || (definition.source_type === 'fixed' && EDITABLE_COLUMNS.has(field.key));
      }).map(field => [
        field.key, { ...fields.find(definition => definition.key === field.key), ...field }
      ]));
    const values = normalizeValues(entry.values, allowed, true);
    for (const [key, value] of Object.entries(values)) {
      if (Object.hasOwn(updates, key) && updates[key] !== value) {
        throw error(`Hai mẫu có giá trị không thống nhất: ${key}`);
      }
      updates[key] = value;
    }
  }
  return updates;
};

exports.listPreviewOptions = async ({ proposalId, user } = {}) => {
  const { proposal, rawProposal, fields, model } = await loadContext(proposalId, user);
  const templates = await getAvailableTemplates(model);
  const inputFieldsByTemplate = new Map();
  const toOption = async (template, reportModel) => {
    if (!inputFieldsByTemplate.has(template.id)) {
      inputFieldsByTemplate.set(template.id, (async () => {
        const mapping = template.mapping || {};
        if (!getInputFields(mapping).length) return [];
        const { zip } = await documentTemplateService.readDocxXml(template.file_id);
        return usedInputFields(mapping, zip);
      })());
    }
    return {
      id: template.id,
      name: template.name,
      model: template.model,
      fields: editableFields(template, fields, proposal)
        .filter(field => !reportModel || field.key !== 'tong_gia_tri_chot'),
      input_fields: await inputFieldsByTemplate.get(template.id)
    };
  };
  const templatesByModel = model === 'NQ_LK' ? {
    NQ: await Promise.all((await getAvailableTemplates('NQ')).map(template => toOption(template, 'NQ'))),
    LK: await Promise.all((await getAvailableTemplates('LK')).map(template => toOption(template, 'LK')))
  } : undefined;
  const documents = model === 'NQ_LK' && rawProposal.status !== 'PROPOSAL_REPORT_CREATING'
    ? await require('./proposalReportDocumentService').listDocuments(proposalId)
    : [];
  return {
    model,
    draft: {
      ...await require('./proposalReportService').getGenerationDraft(proposalId),
      proposal_revision: require('./proposalReportService').proposalEditRevision(rawProposal)
    },
    templates: await Promise.all(templates.map(template => toOption(template))),
    ...(templatesByModel ? { templates_by_model: templatesByModel, documents } : {})
  };
};

const preview = async ({ proposalId, templateId, values, inputs = {}, chotSoLuongTru, savedDraftRevision, savedProposalRevision, reportModel, user } = {}) => {
  const context = await loadContext(proposalId, user);
  if (savedProposalRevision !== undefined
    && savedProposalRevision !== require('./proposalReportService').proposalEditRevision(context.rawProposal)) {
    throw error('Thông tin đề xuất đã thay đổi sau khi lưu, vui lòng tải lại', 409);
  }
  if (reportModel !== undefined && (context.model !== 'NQ_LK' || !['NQ', 'LK'].includes(reportModel))) {
    throw error('Mô hình BCĐX không phù hợp đề xuất');
  }
  const id = Number(templateId);
  if (!Number.isSafeInteger(id) || id <= 0) throw error('Vui lòng chọn mẫu BCĐX');
  const template = (await getAvailableTemplates(reportModel || context.model)).find((item) => Number(item.id) === id);
  if (!template) throw error('Mẫu không khả dụng hoặc không phù hợp mô hình đề xuất');
  const allowed = new Map(editableFields(template, context.fields, context.proposal)
    .filter(field => !reportModel || field.key !== 'tong_gia_tri_chot')
    .map((field) => [field.key, field]));
  const overrides = normalizeValues(values, allowed);
  const mapping = template.mapping || {};
  const resolvedInputs = validateInputs(mapping, inputs);
  const tokens = await documentTemplateService.listTokens(template.id);
  if (tokens.some((item) => /^\{sig_[a-z0-9_]+\}$/i.test(typeof item === 'string' ? item : item?.token || ''))) {
    throw error('Token vị trí ký {sig_*} chưa được hỗ trợ; sử dụng {sign_*}');
  }
  const { zip } = await documentTemplateService.readDocxXml(template.file_id);
  const activeInputs = usedInputFields(mapping, zip);
  if (savedDraftRevision !== undefined) {
    const draft = await require('./proposalReportService').getGenerationDraft(proposalId);
    if (draft.revision !== savedDraftRevision) throw error('Trụ chốt hoặc ngày dự kiến ON đã thay đổi, vui lòng tải lại', 409);
    const rows = reportModel
      ? (draft.chot_so_luong_tru || []).filter(row => row.mo_hinh === reportModel)
      : draft.chot_so_luong_tru;
    if (reportModel && !rows.length) throw error(`Chưa có trụ chốt ${reportModel}`);
    overrides.chot_so_luong_tru = rows;
    overrides.tong_gia_tri_chot = reportModel
      ? rows.reduce((total, row) => total + Number(row.thanh_tien), 0)
      : draft.tong_gia_tri_chot;
    overrides.ngay_du_kien_on = draft.ngay_du_kien_on;
    if (reportModel) {
      overrides[reportModel === 'NQ' ? 'loai_tru_nq' : 'loai_tru_lk'] = rows.map(row => ({
        ...row, don_gia: row.gia_chot
      }));
      overrides[reportModel === 'NQ' ? 'loai_tru_lk' : 'loai_tru_nq'] = [];
      overrides.tdt_tru = [];
      overrides.loai_tru = [];
    }
  } else if (chotSoLuongTru !== undefined) {
    const result = await require('./proposalReportService').normalizePreviewChotRows(chotSoLuongTru);
    overrides.chot_so_luong_tru = result.rows;
    overrides.tong_gia_tri_chot = result.total;
  }
  if (reportModel && savedDraftRevision === undefined) throw error('Vui lòng lưu trụ chốt trước khi xem thử');
  const { data, loopInfos, numericData } = await documentService.buildData({ ...context.proposal, ...overrides }, mapping);
  const phoneTokens = managerPhoneTokens(mapping, zip);
  const managerPhone = phoneTokens.length ? await documentService.resolveManagerPhone(context.proposal) : null;
  if (managerPhone) phoneTokens.forEach(name => { data[name] = managerPhone.phone; });
  for (const [key, config] of Object.entries(mapping.loops || {})) {
    if (config?.render?.empty === 'hide' && !loopInfos?.[key]?.count) {
      documentService.stripEmptyLoopRow(zip, key);
    }
  }

  // O ky tu dong: thay {sign_*} bang box co vien TRUOC khi render -> token bien mat,
  // khong sinh warning "Chưa cấu hình" va khong bi blocking.
  const preWarnings = [];
  if (managerPhone && !managerPhone.phone) {
    preWarnings.push('Chưa có SĐT GĐKV quản lý hoặc Sales quản lý chưa được xác định là tài khoản SALES.');
  }
  const anchorPlan = buildAnchorPlan(mapping, tokens);
  if (anchorPlan.length) {
    const boxResult = documentSignatureBoxService.applyAnchorBoxes(zip, anchorPlan, signatureBoxFor(mapping));
    if (boxResult.missing.length) {
      preWarnings.push(`Chưa tìm thấy vị trí ký: ${boxResult.missing.map((name) => `{${name}}`).join(', ')}`);
    }
  }

  // QR: thay {qr_*} bang anh QR truoc khi render.
  const qrConfig = resolveQrConfig(mapping, tokens);
  if (qrConfig) {
    const qrResult = await documentQrService.applyQrImages(zip, {
      ...qrConfig,
      url: buildProposalUrl(proposalId)
    });
    if (!qrResult.applied) preWarnings.push(`Chưa tìm thấy vị trí mã QR: {${qrConfig.token}}`);
  }

  const rendered = renderDocument({ zip, data, mapping, inputs, numericData });
  if (rendered.buffer.length > 20 * 1024 * 1024) throw error('Word BCĐX vượt quá 20 MB');
  if (preWarnings.length) rendered.warnings = [...preWarnings, ...rendered.warnings];
  const converted = await libreOfficeService.convertToPdf(rendered.buffer, '.docx');
  if (converted.pdfBuffer.length > 20 * 1024 * 1024) throw error('PDF BCĐX vượt quá 20 MB');
  const anchorContext = { anchors: anchorPlan, box: signatureBoxFor(mapping) };
  const signatureAnchors = anchorPlan.length
    ? await require('./proposalApprovalService').detectAnchorsForPdf(context.rawProposal, anchorContext, converted.pdfBuffer)
    : { anchors: [], reason: 'no_anchors' };
  if (savedDraftRevision !== undefined) {
    signatureAnchors.candidates = await require('./proposalApprovalService').getDocumentSignerCandidates(
      context.rawProposal, anchorContext, signatureAnchors.candidates
    );
  } else {
    delete signatureAnchors.candidates;
  }
  const blocking = rendered.warnings.filter((warning) =>
    warning.startsWith('Chưa cấu hình:') || warning.startsWith('Bảng chưa cấu hình:'));
  for (const field of activeInputs) {
    if (field.required && String(resolvedInputs[field.key] ?? '').trim() === '') {
      blocking.push(`${field.label}: chưa nhập thông tin bắt buộc`);
    }
  }
  for (const [name, binding] of Object.entries(mapping.tokens || {})) {
    if (binding?.source !== 'field' || !tokens.some((item) => item.token === `{${name}}`)) continue;
    const definition = context.fields.find((item) => item.key === binding.key);
    if (!(definition?.required === true || Number(definition?.required) === 1)) continue;
    const value = Object.hasOwn(overrides, binding.key) ? overrides[binding.key] : context.proposal[binding.key];
    if (value == null || (typeof value === 'string' && !value.trim())
      || (Array.isArray(value) && !value.length)
      || (value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value) && !Object.keys(value).length)
      || (definition.type === 'user' && typeof value === 'object' && !value?.id)
      || rendered.warnings.includes(`Chưa có dữ liệu: ${name}`)) {
      blocking.push(`${definition.label || binding.key}: chưa nhập thông tin bắt buộc`);
    }
  }
  let proof = null;
  if (savedDraftRevision !== undefined) {
    const fieldHashes = reportModel ? Object.fromEntries([...allowed.keys()].map((key) => {
      const value = Object.hasOwn(overrides, key) ? overrides[key] : context.proposal[key];
      const normalized = value == null || value === '' ? '' : value;
      return [key, crypto.createHmac('sha256', proofSecret()).update(JSON.stringify([key, normalized])).digest('hex')];
    })) : null;
    proof = jwt.sign({
      purpose: 'proposal-report-preview', proposalId: Number(proposalId), userId: Number(user.id),
      tokenVersion: Number(user.tokenVersion || 0), draftRevision: savedDraftRevision,
      proposalSnapshot: snapshotHash(context.rawProposal),
      templateId: id, templateSnapshot: snapshotHash(template), reportModel: reportModel || null, fieldHashes,
      responsiblePhoneHash: managerPhone ? phoneHash(managerPhone) : null,
      pdfHash: crypto.createHash('sha256').update(converted.pdfBuffer).digest('hex'),
      blocked: blocking.length > 0
    }, proofSecret(), { algorithm: 'HS256', expiresIn: '1h' });
  }
  return { ...converted, docxBuffer: rendered.buffer, warnings: rendered.warnings, blocking, proof, signatureAnchors };
};

let pendingPreviews = 0;
exports.preview = async (input = {}) => {
  if (pendingPreviews >= 5) throw error('Hệ thống đang xử lý nhiều bản xem thử, vui lòng thử lại sau', 429);
  pendingPreviews += 1;
  try {
    return await preview(input);
  } finally {
    pendingPreviews -= 1;
  }
};

const normalizeInitialSignaturePositions = (positions, candidates, pageCount) => {
  if (!Array.isArray(positions) || positions.length > 50) {
    throw error('Danh sách cấu hình chữ ký nháy không hợp lệ');
  }
  const byUser = new Map(candidates.map((candidate) => [Number(candidate.id), candidate]));
  const seenUsers = new Set();
  let totalBoxes = 0;
  return positions.map((item) => {
    const userId = Number(item?.user_id);
    const candidate = byUser.get(userId);
    if (!candidate || seenUsers.has(userId) || !Array.isArray(item.boxes)
      || item.boxes.length < 1 || item.boxes.length > 50) {
      throw error('Người ký hoặc vị trí chữ ký nháy không hợp lệ');
    }
    seenUsers.add(userId);
    totalBoxes += item.boxes.length;
    if (totalBoxes > 50) throw error('Mỗi BCĐX được cấu hình tối đa 50 vị trí chữ ký nháy');
    const boxes = item.boxes.map((box, index) => {
      const page = Number(box?.page);
      const x = Number(box?.pos_x);
      const y = Number(box?.pos_y);
      const width = Number(box?.box_width);
      const height = Number(box?.box_height);
      if (!Number.isInteger(page) || page < 1 || page > pageCount
        || ![x, y, width, height].every(Number.isFinite)
        || width < 0.02 || height < 0.02 || x < 0 || y < 0
        || x + width > 1 || y + height > 1) {
        throw error('Vị trí hoặc kích thước chữ ký nháy không hợp lệ');
      }
      return {
        id: index + 1,
        page,
        pos_x: x,
        pos_y: y,
        box_width: width,
        box_height: height
      };
    });
    return {
      user_id: userId,
      full_name: candidate.full_name,
      signer_title: candidate.chuc_vu || candidate.department || null,
      boxes
    };
  });
};

const validateGeneratedPreview = async ({
  proposalId, user, pdfBuffer, proof, signaturePositions, initialSignaturePositions
} = {}) => {
  let claims;
  try {
    claims = jwt.verify(proof, proofSecret(), { algorithms: ['HS256'] });
  } catch (cause) {
    if (cause instanceof jwt.JsonWebTokenError || cause instanceof jwt.TokenExpiredError) {
      throw error('Bản xem thử không hợp lệ hoặc đã hết hạn; vui lòng xem lại', 409);
    }
    throw cause;
  }
  if (!Buffer.isBuffer(pdfBuffer) || !pdfBuffer.length || claims.purpose !== 'proposal-report-preview'
    || claims.proposalId !== Number(proposalId) || claims.userId !== Number(user?.id)
    || claims.tokenVersion !== Number(user?.tokenVersion || 0)
    || claims.pdfHash !== crypto.createHash('sha256').update(pdfBuffer).digest('hex')
    || !/^[a-f0-9]{64}$/.test(claims.draftRevision || '')
    || !/^[a-f0-9]{64}$/.test(claims.proposalSnapshot || '')
    || !/^[a-f0-9]{64}$/.test(claims.templateSnapshot || '')) {
    throw error('PDF hoặc thông tin xem thử không khớp; vui lòng xem lại', 409);
  }
  if (claims.blocked) throw error('Bản xem thử còn token chưa cấu hình hoặc thiếu thông tin bắt buộc', 400);
  const context = await loadContext(proposalId, user);
  if (snapshotHash(context.rawProposal) !== claims.proposalSnapshot) {
    throw error('Đề xuất đã thay đổi, vui lòng xem lại PDF', 409);
  }
  if (claims.reportModel && (context.model !== 'NQ_LK' || !['NQ', 'LK'].includes(claims.reportModel))) {
    throw error('Mô hình bản xem thử không hợp lệ', 409);
  }
  if (claims.reportModel && (!claims.fieldHashes || typeof claims.fieldHashes !== 'object' || Array.isArray(claims.fieldHashes))) {
    throw error('Thông tin bản xem thử không hợp lệ, vui lòng xem lại PDF', 409);
  }
  const template = (await getAvailableTemplates(claims.reportModel || context.model)).find((item) => Number(item.id) === claims.templateId);
  if (!template || snapshotHash(template) !== claims.templateSnapshot) {
    throw error('Mẫu BCĐX đã thay đổi, vui lòng xem lại PDF', 409);
  }
  const reports = require('./proposalReportService');
  const draft = await reports.getGenerationDraft(proposalId);
  if (draft.revision !== claims.draftRevision || !draft.ngay_du_kien_on || !draft.chot_so_luong_tru?.length) {
    throw error('Trụ chốt hoặc ngày dự kiến ON đã thay đổi, vui lòng xem lại PDF', 409);
  }
  if (claims.reportModel && !draft.chot_so_luong_tru.some(row => row.mo_hinh === claims.reportModel)) {
    throw error('Trụ chốt không còn phù hợp bản xem thử', 409);
  }
  const tokens = await documentTemplateService.listTokens(template.id);
  const { zip } = await documentTemplateService.readDocxXml(template.file_id);
  if (managerPhoneTokens(template.mapping || {}, zip).length) {
    const currentPhone = await documentService.resolveManagerPhone(context.proposal);
    if (claims.responsiblePhoneHash !== phoneHash(currentPhone)) {
      throw error('SĐT GĐKV quản lý hoặc vai trò tài khoản đã thay đổi, vui lòng xem lại PDF', 409);
    }
  }
  const signatureAnchorSnapshot = {
    template_id: template.id,
    template_snapshot: claims.templateSnapshot,
    anchors: buildAnchorPlan(template.mapping || {}, tokens),
    box: signatureBoxFor(template.mapping || {})
  };
  if (signaturePositions !== undefined) {
    if (!Array.isArray(signaturePositions) || signaturePositions.length > 50) throw error('Danh sách ô ký không hợp lệ');
    const approval = require('./proposalApprovalService');
    const detected = await approval.detectAnchorsForPdf(context.rawProposal, signatureAnchorSnapshot, pdfBuffer);
    const candidates = await approval.getDocumentSignerCandidates(context.rawProposal, signatureAnchorSnapshot, detected.candidates);
    const byUser = new Map(candidates.map((candidate) => [Number(candidate.id), candidate]));
    const pageCount = (await require('pdf-lib').PDFDocument.load(pdfBuffer)).getPageCount();
    const byToken = new Map(detected.anchors.map((anchor) => [anchor.anchor_token, anchor]));
    const seen = new Set();
    signatureAnchorSnapshot.draft_signers = signaturePositions.map((item) => {
      const source = byToken.get(item?.anchor_token);
      const userId = Number(item?.user_id);
      const candidate = byUser.get(userId);
      const page = Number(item?.page);
      const x = Number(item?.pos_x);
      const y = Number(item?.pos_y);
      const width = Number(item?.box_width);
      const height = Number(item?.box_height);
      if (!candidate || seen.has(userId)
          || (item?.anchor_token && (!source?.found || userId !== Number(source.user_id)))
          || !Number.isInteger(page) || page < 1 || page > pageCount
          || ![x, y, width, height].every(Number.isFinite)
          || width <= 0 || height <= 0 || x < 0 || y < 0 || x + width > 1 || y + height > 1) {
        throw error('Vị trí hoặc người ký không hợp lệ, vui lòng xem lại PDF');
      }
      seen.add(userId);
      return { user_id: userId, full_name: candidate.full_name,
        signer_title: source?.signer_title || candidate.chuc_vu || candidate.department || null,
        signer_department: candidate.department || null,
        anchor_token: source?.anchor_token || null, page, pos_x: x, pos_y: y, box_width: width, box_height: height };
    });
  }
  if (initialSignaturePositions !== undefined) {
    const approval = require('./proposalApprovalService');
    const candidates = await approval.getDocumentSignerCandidates(context.rawProposal, signatureAnchorSnapshot);
    const pageCount = (await require('pdf-lib').PDFDocument.load(pdfBuffer)).getPageCount();
    signatureAnchorSnapshot.draft_initial_signers = normalizeInitialSignaturePositions(
      initialSignaturePositions, candidates, pageCount
    );
  }
  return { claims, context, draft, signatureAnchorSnapshot };
};

exports.generate = async ({
  proposalId, user, pdfBuffer, proof, signaturePositions, initialSignaturePositions, ip, confirmModelChange
} = {}) => {
  const { claims, context, draft, signatureAnchorSnapshot } = await validateGeneratedPreview({
    proposalId, user, pdfBuffer, proof, signaturePositions, initialSignaturePositions
  });
  if (context.model === 'NQ_LK') {
    const models = new Set(draft.chot_so_luong_tru.map(row => row.mo_hinh));
    if (models.size !== 1 || !claims.reportModel || !models.has(claims.reportModel) || confirmModelChange !== true) {
      throw error('Đề xuất NQ_LK phải gửi đủ hai BCĐX; nếu chỉ còn một mô hình, hãy xác nhận thay đổi mô hình', 400);
    }
  }
  const reports = require('./proposalReportService');
  const storageKey = `report-generated/${crypto.randomUUID()}.pdf`;
  const filePath = fileService.getStoragePath(storageKey);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, pdfBuffer, { flag: 'wx' });
  let fileId;
  let reportSaved = false;
  try {
    const [result] = await pool.query(
      `INSERT INTO files(original_name,storage_key,mime_type,size,uploaded_by,submitter_ip,status)
       VALUES (?,?,'application/pdf',?,?,?,'active')`,
      [`BCDX_${Number(proposalId)}.pdf`, storageKey, pdfBuffer.length, user.id, ip || null]
    );
    fileId = result.insertId;
    return await reports.uploadReport({
      user, id: proposalId, files: [{ id: fileId }], chotSoLuongTru: draft.chot_so_luong_tru,
      ngayDuKienOn: draft.ngay_du_kien_on, ip,
      expectedDraftRevision: claims.draftRevision, expectedProposalSnapshot: claims.proposalSnapshot,
      expectedResponsiblePhoneHash: claims.responsiblePhoneHash,
      signatureAnchorSnapshot,
      onReportSaved: () => { reportSaved = true; }
    });
  } catch (cause) {
    try {
      if (!fileId) await fs.unlink(filePath);
      else if (!reportSaved) {
        await pool.query('DELETE FROM proposal_report_documents WHERE source_file_id=? AND is_current=0', [fileId]);
        const [references] = await pool.query(
          'SELECT id FROM proposal_report_documents WHERE source_file_id=? OR pdf_file_id=? OR signing_file_id=? OR signed_file_id=? LIMIT 1',
          [fileId, fileId, fileId, fileId]
        );
        if (!references.length) await require('../../../services/fileService').deleteFile(fileId);
      } else {
        cause.message = `PDF đã được lưu nhưng chưa xác nhận hoàn tất bước duyệt: ${cause.message}. Vui lòng tải lại đề xuất để kiểm tra trạng thái trước khi thử lại.`;
      }
    } catch (cleanupError) {
      console.error('[ProposalReportGeneration] Cannot clean generated PDF:', cleanupError);
    }
    throw cause;
  }
};

exports.generatePair = async ({ proposalId, user, entries, confirmRetained, ip } = {}) => {
  if (!Array.isArray(entries) || entries.length !== 2
    || new Set(entries.map(entry => entry?.model)).size !== 2
    || entries.some(entry => !['NQ', 'LK'].includes(entry?.model))) {
    throw error('Bộ BCĐX phải gồm đúng một tài liệu NQ và một tài liệu LK');
  }
  const generated = entries.filter(entry => !entry.retainedDocumentId);
  if (!generated.length || entries.some(entry => entry.retainedDocumentId && (entry.pdfBuffer || entry.proof))) {
    throw error('Phải tạo ít nhất một PDF mới và chọn file giữ lại hợp lệ');
  }
  if (generated.length < 2 && confirmRetained !== true) {
    throw error('Vui lòng xác nhận file giữ lại có thể không khớp dữ liệu mới');
  }
  const verified = [];
  for (const entry of generated) {
    const result = await validateGeneratedPreview({
      proposalId, user, pdfBuffer: entry.pdfBuffer, proof: entry.proof,
      signaturePositions: entry.signaturePositions,
      initialSignaturePositions: entry.initialSignaturePositions
    });
    if (result.context.model !== 'NQ_LK' || result.claims.reportModel !== entry.model) {
      throw error('PDF không khớp mô hình BCĐX', 409);
    }
    if (verified.length && (verified[0].claims.draftRevision !== result.claims.draftRevision
      || verified[0].claims.proposalSnapshot !== result.claims.proposalSnapshot)) {
      throw error('Hai bản xem thử không cùng phiên bản đề xuất', 409);
    }
    if (verified.length && Object.entries(result.claims.fieldHashes).some(([key, hash]) =>
      Object.hasOwn(verified[0].claims.fieldHashes, key) && verified[0].claims.fieldHashes[key] !== hash)) {
      throw error('Thông tin chung trong hai bản xem thử không khớp, vui lòng xem lại PDF', 409);
    }
    verified.push({ ...result, entry });
  }
  const first = verified[0];
  const phoneHashes = verified.map(item => item.claims.responsiblePhoneHash).filter(Boolean);
  if (new Set(phoneHashes).size > 1) throw error('SĐT GĐKV quản lý không khớp giữa hai bản xem thử', 409);
  const models = new Set(first.draft.chot_so_luong_tru.map(row => row.mo_hinh));
  if (models.size !== 2 || !models.has('NQ') || !models.has('LK')) {
    throw error('Trụ chốt phải có cả NQ và LK, không được lẫn mô hình khác');
  }
  const current = generated.length < 2
    ? await require('./proposalReportDocumentService').listDocuments(proposalId)
    : [];
  const retainedDocuments = new Map();
  for (const entry of entries.filter(item => item.retainedDocumentId)) {
    const document = current.find(item => Number(item.id) === Number(entry.retainedDocumentId));
    if (!document || !document.is_current || document.signed_file_id
      || (document.report_model && document.report_model !== entry.model)) {
      throw error('Tài liệu giữ lại không hiện hành hoặc không phù hợp mô hình', 409);
    }
    retainedDocuments.set(entry.model, document);
  }
  const pairedDocuments = [];
  const created = [];
  let reportSaved = false;
  try {
    for (const entry of entries) {
      if (entry.retainedDocumentId) {
        const document = retainedDocuments.get(entry.model);
        pairedDocuments.push({ model: entry.model, fileId: document.source_file_id, retainedDocumentId: document.id });
        continue;
      }
      const item = verified.find(value => value.entry === entry);
      const storageKey = `report-generated/${crypto.randomUUID()}.pdf`;
      const filePath = fileService.getStoragePath(storageKey);
      const file = { filePath, written: false };
      created.push(file);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      const handle = await fs.open(filePath, 'wx');
      file.written = true;
      try {
        await handle.writeFile(entry.pdfBuffer);
      } finally {
        await handle.close();
      }
      const [result] = await pool.query(
        `INSERT INTO files(original_name,storage_key,mime_type,size,uploaded_by,submitter_ip,status)
         VALUES (?,?,'application/pdf',?,?,?,'active')`,
        [`BCDX_${entry.model}_${Number(proposalId)}.pdf`, storageKey, entry.pdfBuffer.length, user.id, ip || null]
      );
      file.id = result.insertId;
      pairedDocuments.push({ model: entry.model, fileId: file.id, signatureAnchorSnapshot: item.signatureAnchorSnapshot });
    }
    return await require('./proposalReportService').uploadReport({
      user, id: proposalId, files: pairedDocuments.map(item => ({ id: item.fileId })),
      chotSoLuongTru: first.draft.chot_so_luong_tru, ngayDuKienOn: first.draft.ngay_du_kien_on, ip,
      expectedDraftRevision: first.claims.draftRevision, expectedProposalSnapshot: first.claims.proposalSnapshot,
      expectedResponsiblePhoneHash: phoneHashes[0] || null,
      pairedDocuments, onReportSaved: () => { reportSaved = true; }
    });
  } catch (cause) {
    if (reportSaved) {
      cause.message = `Bộ PDF đã được lưu nhưng chưa xác nhận hoàn tất bước duyệt: ${cause.message}. Vui lòng tải lại đề xuất để kiểm tra trạng thái trước khi thử lại.`;
    } else {
      for (const file of created) {
        try {
          if (!file.id && file.written) await fs.unlink(file.filePath);
          else if (file.id) {
            await pool.query('DELETE FROM proposal_report_documents WHERE source_file_id=? AND is_current=0', [file.id]);
            const [references] = await pool.query(
              'SELECT id FROM proposal_report_documents WHERE source_file_id=? OR pdf_file_id=? OR signing_file_id=? OR signed_file_id=? LIMIT 1',
              [file.id, file.id, file.id, file.id]
            );
            if (!references.length) await require('../../../services/fileService').deleteFile(file.id);
          }
        } catch (cleanupError) {
          console.error('[ProposalReportGeneration] Cannot clean generated PDF:', cleanupError);
        }
      }
    }
    throw cause;
  }
};

exports.snapshotHash = snapshotHash;
exports.buildAnchorPlan = buildAnchorPlan;
exports.buildProposalUrl = buildProposalUrl;
exports.normalizeInitialSignaturePositions = normalizeInitialSignaturePositions;
