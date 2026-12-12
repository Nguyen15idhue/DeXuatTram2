const pool = require('../../../utils/db');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const proposalGradingService = require('./proposalGradingService');
const proposalReportService = require('./proposalReportService');
const proposalReportDocumentService = require('./proposalReportDocumentService');
const signedDocumentService = require('../../documents/services/signedDocumentService');
const signatureSnapshots = require('../../documents/services/signatureSnapshotService');
const JSZip = require('jszip');
const signatureMilestones = require('../../documents/services/signatureMilestoneService');

const { parseCustomData, toFileSummaries } = proposalGradingService;

const SIGNATURE_PENDING = 'SIGNATURE_PENDING';
const APPROVED = 'APPROVED';
const UPDATING_STATUS = 'PROPOSAL_REPORT_UPDATING';
const REPORT_FIELD = 'file_bc_dx';
const REVISION_REQUEST_TYPE = 'REVISE_BCDX';

const SIGN_STATUS = {
  PENDING: 'PENDING',
  DOING: 'DOING',
  DONE: 'DONE',
  CEO_SIGNED: 'CEO_SIGNED'
};

const SIGN_STATUS_LABELS = {
  PENDING: 'Cần thực hiện',
  DOING: 'Đang thực hiện',
  DONE: 'Đã hoàn thành',
  CEO_SIGNED: 'Chủ tịch đã phê duyệt'
};

const configuredFileIds = (configs) => [...new Set(
  (configs || [])
    .map((config) => Number(config.file_id))
    .filter((fileId) => Number.isInteger(fileId) && fileId > 0)
)];
const documentIdOf = (document) => Number(document && document.id);
const signingFileIdOf = (document) => Number(document && document.signing_file && document.signing_file.id);
const isSignableFile = (file) => {
  const extension = path.extname(String(file && file.original_name || '')).toLowerCase();
  const mimeType = String(file && file.mime_type || '').toLowerCase();
  if (extension === '.doc' || mimeType === 'application/msword') return false;
  return extension === '.pdf' || extension === '.docx'
    || mimeType === 'application/pdf'
    || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
};
const isDocumentReadyForSignature = (document) => !['PENDING', 'PROCESSING'].includes(
  String(document && document.conversion_status || '').toUpperCase()
) && isSignableFile(document && document.signing_file);
const getSigningDocuments = (proposalId) => proposalReportDocumentService.getSigningDocuments(proposalId);
const withSignatureMutationLock = async (proposalId, operation) => {
  let connection = null;
  const lockName = `proposal-signature:${Number(proposalId)}`;
  let acquired = false;
  const deadline = Date.now() + 10000;
  try {
    do {
      connection = await pool.getConnection();
      const [rows] = await connection.query('SELECT GET_LOCK(?, 0) AS acquired', [lockName]);
      acquired = Number(rows[0]?.acquired) === 1;
      if (acquired) break;
      connection.release();
      connection = null;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    if (!acquired) throw err('Hồ sơ đang được xử lý ký; vui lòng thử lại', 409);
    return await operation(connection);
  } finally {
    try {
      if (acquired) await connection.query('SELECT RELEASE_LOCK(?) AS released', [lockName]);
    } finally {
      if (connection) connection.release();
    }
  }
};
const validateDocumentSignerSets = (documents) => {
  for (const document of documents || []) {
    const signers = document.signers || [];
    if (new Set(signers.map((signer) => Number(signer.user_id))).size !== signers.length) {
      throw err('Một người chỉ được cấu hình một ô ký trên cùng tài liệu', 400);
    }
  }
  return true;
};
const normalizeFinalDocuments = (activeDocuments, finalDocuments) => {
  const expectedDocumentIds = activeDocuments.map(documentIdOf);
  if (finalDocuments.length !== expectedDocumentIds.length
    || new Set(finalDocuments.map((document) => document.document_id)).size !== expectedDocumentIds.length
    || expectedDocumentIds.some((documentId) => !finalDocuments.some((document) => document.document_id === documentId))) {
    throw err('Danh sách file đã ký phải khớp toàn bộ tài liệu BCĐX hiện hành', 400);
  }
  if (finalDocuments.some((document) => !Number.isInteger(document.file_id) || document.file_id <= 0)) {
    throw err('Vui lòng tải lên file BCĐX đã ký cho từng tài liệu', 400);
  }
  if (new Set(finalDocuments.map((document) => document.file_id)).size !== finalDocuments.length) {
    throw err('Mỗi tài liệu phải có file BCĐX đã ký riêng', 400);
  }
  return finalDocuments;
};
exports._internals = {
  isSignableFile,
  isDocumentReadyForSignature,
  withSignatureMutationLock,
  validateDocumentSignerSets,
  normalizeFinalDocuments
};

const TAB_STATUSES = {
  all: [SIGNATURE_PENDING, APPROVED],
  pending: [SIGNATURE_PENDING],
  chairman: [SIGNATURE_PENDING],
  completed: [SIGNATURE_PENDING, APPROVED],
  history: []
};

const err = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const notificationService = require('../../notifications/services/notificationService');

const isSigningVisibleProposal = (proposal) => proposal?.status === SIGNATURE_PENDING
  || (proposal?.status === APPROVED && !!proposal.signed_file_id);
const userFieldId = (value) => {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value.id : value;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const isMissingUserField = (value) => value === null || value === undefined || value === ''
  || (Array.isArray(value) && value.length === 0)
  || (value && typeof value === 'object' && !Array.isArray(value)
    && (value.id === null || value.id === undefined || value.id === ''));
const getSigningDescendantIds = async (userId) => {
  if (!Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return [];
  const branchIds = await require('../../identity/accounts/adminUser.service').getBranchIds(Number(userId));
  return [...new Set((branchIds || []).map(Number).filter(id => id > 0 && id !== Number(userId)))];
};
const isSigningAncestorOfProposal = ({ user, proposal, ancestorIds = [] } = {}) => {
  if (!user?.id || !proposal || !isSigningVisibleProposal(proposal)) return false;
  const custom = parseCustomData(proposal.custom_data);
  const proposerId = isMissingUserField(custom.nguoi_de_xuat)
    ? userFieldId(proposal.user_id)
    : userFieldId(custom.nguoi_de_xuat);
  const roots = [
    userFieldId(custom.nguoi_phu_trach),
    userFieldId(custom.sales_quan_ly),
    proposerId
  ].filter(Boolean);
  const allowedAncestors = ancestorIds instanceof Set ? ancestorIds : new Set(ancestorIds.map(Number));
  return roots.some(id => allowedAncestors.has(id));
};
exports._internals.isSigningVisibleProposal = isSigningVisibleProposal;
exports._internals.isSigningAncestorOfProposal = isSigningAncestorOfProposal;
exports.getSigningDescendantIds = getSigningDescendantIds;
exports.isSigningAncestorOfProposal = isSigningAncestorOfProposal;
exports.canReadAsSigningAncestor = async ({ user, id, proposal: proposalRecord } = {}) => {
  if (!user?.id) return false;
  const proposal = proposalRecord || await loadProposal(id);
  const ancestorIds = await getSigningDescendantIds(user.id);
  return isSigningAncestorOfProposal({ user, proposal, ancestorIds });
};

const PRIMARY_SIGNER_TOTAL_SQL = "(SELECT COUNT(*) FROM proposal_signature_configs s WHERE s.proposal_id = p.id AND s.status <> 'CANCELLED')";
const PRIMARY_SIGNER_SIGNED_SQL = "(SELECT COUNT(*) FROM proposal_signature_configs s WHERE s.proposal_id = p.id AND s.status = 'SIGNED')";
const INITIAL_SIGNER_TOTAL_SQL = "(SELECT COUNT(*) FROM proposal_initial_signature_configs i WHERE i.proposal_id = p.id AND i.status <> 'CANCELLED')";
const INITIAL_SIGNER_SIGNED_SQL = "(SELECT COUNT(*) FROM proposal_initial_signature_configs i WHERE i.proposal_id = p.id AND i.status IN ('SIGNED', 'SKIPPED'))";
const SIGNER_TOTAL_SQL = `(${PRIMARY_SIGNER_TOTAL_SQL} + ${INITIAL_SIGNER_TOTAL_SQL})`;
const SIGNER_SIGNED_SQL = `(${PRIMARY_SIGNER_SIGNED_SQL} + ${INITIAL_SIGNER_SIGNED_SQL})`;
const SIGNING_COMPLETE_SQL = `(p.signature_completed_at IS NOT NULL OR (${SIGNER_TOTAL_SQL} > 0 AND ${SIGNER_SIGNED_SQL} = ${SIGNER_TOTAL_SQL}))`;
const MY_CONFIG_SQL = `((SELECT COUNT(*) FROM proposal_signature_configs s WHERE s.proposal_id = p.id AND s.user_id = ? AND s.status <> 'CANCELLED')
  + (SELECT COUNT(*) FROM proposal_initial_signature_configs i WHERE i.proposal_id = p.id AND i.user_id = ? AND i.status <> 'CANCELLED'))`;
const MY_PENDING_CONFIG_SQL = `((SELECT COUNT(*) FROM proposal_signature_configs s WHERE s.proposal_id = p.id AND s.user_id = ? AND s.status = 'PENDING')
  + (SELECT COUNT(*) FROM proposal_initial_signature_configs i WHERE i.proposal_id = p.id AND i.user_id = ? AND i.status = 'PENDING'))`;
const MY_SIGNED_SQL = `((SELECT COUNT(*) FROM proposal_signature_configs s WHERE s.proposal_id = p.id AND s.user_id = ? AND s.status = 'SIGNED')
  + (SELECT COUNT(*) FROM proposal_initial_signature_configs i WHERE i.proposal_id = p.id AND i.user_id = ? AND i.status IN ('SIGNED', 'SKIPPED')))`;
const MY_COMPLETED_SQL = `(${MY_CONFIG_SQL} > 0 AND ${MY_PENDING_CONFIG_SQL} = 0)`;
const CHAIRMAN_PENDING_SQL = `(p.status = 'SIGNATURE_PENDING' AND ${SIGNING_COMPLETE_SQL} AND p.signed_file_id IS NULL)`;
const CHAIRMAN_COMPLETED_SQL = "(p.status = 'APPROVED' AND p.signed_file_id IS NOT NULL)";
const CHAIRMAN_VISIBLE_SQL = `(${CHAIRMAN_PENDING_SQL} OR ${CHAIRMAN_COMPLETED_SQL})`;

const resolveScope = async (user) => {
  const proposalReviewService = require('./proposalReviewService');
  const profile = await proposalReportService.resolveScope(user);
  const roleKey = proposalReviewService.resolveRoleKey({
    role: user && user.role,
    department: profile.department,
    chucVu: profile.chucVu
  });
  return {
    ...profile,
    isFinance: ['ADMIN', 'SALES'].includes(user?.role) && !!profile.isFinance,
    canHandleChairman: user?.role === 'SUPER_ADMIN'
      || (['ADMIN', 'SALES'].includes(user?.role) && (profile.isFinance || profile.isBackOffice)),
    roleKey,
    isTgd: roleKey === 'TGD',
    isManager: profile.isAdmin || profile.isBackOffice || roleKey === 'TGD'
  };
};

const computeSignStatus = (row) => {
  if (row.signing_phase) return row.signing_phase === 'NO_CONFIG' ? SIGN_STATUS.PENDING : row.signing_phase;
  if (row.signed_file_id) return SIGN_STATUS.CEO_SIGNED;
  if (row.signature_completed_at || row.signing_completed_at) return SIGN_STATUS.DONE;
  const total = Number(row.signer_total || 0);
  const signed = Number(row.signer_signed || 0);
  if (total === 0 || signed === 0) return SIGN_STATUS.PENDING;
  if (signed < total) return SIGN_STATUS.DOING;
  return SIGN_STATUS.DONE;
};

const mapSignatureRow = (row) => {
  const custom = parseCustomData(row.custom_data);
  const signStatus = computeSignStatus(row);
  const signatureConfigConflict = Number(row.signer_distinct_total || 0) !== Number(row.primary_signer_total || 0);
  const publicRow = { ...row };
  for (const key of ['committed_rows', 'nq_rows', 'lk_rows', 'tdt_rows', 'legacy_quantity', 'pole_source']) delete publicRow[key];
  return {
    ...publicRow,
    owner_department: row.proposer_department,
    manager_user_id: row.responsible_id,
    manager_name: row.responsible_name,
    custom_data: custom,
    signer_total: Number(row.signer_total || 0),
    signer_signed: Number(row.signer_signed || 0),
    signature_config_conflict: signatureConfigConflict,
    sign_status: signStatus,
    sign_status_label: SIGN_STATUS_LABELS[signStatus],
    signature_manually_completed: !!row.signature_completed_at,
    can_sign: !signatureConfigConflict && Number(row.my_pending_count || 0) > 0,
    is_my_signed: Number(row.my_signed_count || 0) > 0,
    is_my_completed: Number(row.my_signed_count || 0) > 0 && Number(row.my_pending_count || 0) === 0
  };
};

exports.SIGN_STATUS = SIGN_STATUS;
exports.SIGN_STATUS_LABELS = SIGN_STATUS_LABELS;
exports.TAB_STATUSES = TAB_STATUSES;

exports.listProposals = async ({
  user,
  tab = 'all',
  search = '',
  page = 1,
  limit = 10,
  signStatus = '',
  myStatus = '',
  moHinh = '',
  filters = {}
} = {}) => {
  const safeTab = Object.prototype.hasOwnProperty.call(TAB_STATUSES, tab) ? tab : 'all';
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.max(1, Math.min(200, parseInt(limit, 10) || 10));
  const scope = await resolveScope(user);
  const canHandleChairman = scope.canHandleChairman;
  const filterService = require('../trinh-ky/services/proposalSignatureFilterService');
  if (safeTab === 'all' && !scope.isManager) {
    scope.signingAncestorIds = await getSigningDescendantIds(scope.userId);
  }
  const validated = filterService.validate({
    ...filters,
    sign_status: filters.sign_status ?? signStatus,
    my_status: filters.my_status ?? myStatus,
    mo_hinh: filters.mo_hinh ?? moHinh
  });
  const { rows, summary } = await filterService.list({
    scope, tab: safeTab, sql: signatureSql, filters: validated, page: safePage, limit: safeLimit, search
  });
  const total = summary.total;
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const proposals = rows.map((row) => dynamicUtils.mergeData(row, fieldDefs)).map(mapSignatureRow);

  return {
    proposals,
    summary,
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) },
    meta: {
      isAdmin: !!scope.isAdmin,
      isSuperAdmin: scope.role === 'SUPER_ADMIN',
      isBackOffice: !!scope.isBackOffice,
      isFinance: !!scope.isFinance,
      can_handle_chairman: canHandleChairman,
      can_view_chairman_tab: scope.role === 'SUPER_ADMIN' || scope.isBackOffice || !scope.canHandleChairman,
      isTgd: !!scope.isTgd,
      isManager: !!scope.isManager,
      department: scope.department
    }
  };

};

const signatureSql = {
  PRIMARY_SIGNER_TOTAL_SQL, SIGNER_TOTAL_SQL, SIGNER_SIGNED_SQL, MY_CONFIG_SQL,
  MY_PENDING_CONFIG_SQL, MY_SIGNED_SQL, MY_COMPLETED_SQL, CHAIRMAN_PENDING_SQL, CHAIRMAN_VISIBLE_SQL, CHAIRMAN_COMPLETED_SQL
};

exports.canReadHistory = async ({ user, id }) => {
  const scope = await resolveScope(user);
  const filterService = require('../trinh-ky/services/proposalSignatureFilterService');
  const access = filterService.tabScope(scope, 'history', signatureSql);
  const [rows] = await pool.query(
    `SELECT p.id FROM station_proposals p WHERE p.id=? AND ${access.where}`, [id, ...access.params]);
  return rows.length > 0;
};

exports.getFilterOptions = async ({ user, tab = 'all' }) => {
  if (!Object.prototype.hasOwnProperty.call(TAB_STATUSES, tab)) throw err('Tab trình ký không hợp lệ', 400);
  return require('../trinh-ky/services/proposalSignatureFilterService').options({ scope: await resolveScope(user), tab, sql: signatureSql });
};

const loadProposal = async (id) => {
  const proposalId = Number(id);
  if (!Number.isInteger(proposalId) || proposalId <= 0) throw err('Đề xuất không hợp lệ', 400);
  const [rows] = await pool.query(
    `SELECT p.*, p.ma_de_xuat_gen AS ma_de_xuat, u.full_name AS user_name
     FROM station_proposals p
     LEFT JOIN users u ON u.id = p.user_id
     WHERE p.id = ?`,
    [proposalId]
  );
  if (rows.length === 0) throw err('Không tìm thấy đề xuất', 404);
  return rows[0];
};

exports.canReadChairmanProposal = async ({ user, id } = {}) => {
  const scope = await resolveScope(user);
  if (!scope.canHandleChairman) return false;
  const [rows] = await pool.query(
    `SELECT p.id FROM station_proposals p WHERE p.id = ? AND ${CHAIRMAN_VISIBLE_SQL}`, [id]);
  return rows.length > 0;
};

const loadConfigs = async (proposalId) => {
  const [rows] = await pool.query(
    `SELECT s.*, u.full_name, u.email, u.role
     FROM proposal_signature_configs s
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.proposal_id = ? AND s.status <> 'CANCELLED'
     ORDER BY s.page ASC, s.id ASC`,
    [proposalId]
  );
  return rows.map((row) => ({
    id: row.id,
    proposal_id: row.proposal_id,
    document_id: row.document_id ? Number(row.document_id) : null,
    user_id: row.user_id,
    full_name: row.full_name,
    email: row.email,
    role: row.role,
    signer_title: row.signer_title,
    signer_department: row.signer_department || null,
    anchor_token: row.anchor_token || null,
    file_id: row.file_id,
    page: row.page,
    pos_x: Number(row.pos_x),
    pos_y: Number(row.pos_y),
    box_width: Number(row.box_width),
    box_height: Number(row.box_height),
    status: row.status,
    created_by: row.created_by ? Number(row.created_by) : null,
    signed_at: row.signed_at,
    signature_id: row.signature_id,
    signature_url: row.signature_url
  }));
};

const loadInitialConfigs = async (proposalId) => {
  const [rows] = await pool.query(
    `SELECT i.id, i.proposal_id, i.document_id, i.file_id, i.user_id, i.positions, i.status,
            i.signed_at, i.signature_id, i.signature_url, i.created_by,
            u.full_name, u.email, u.role
       FROM proposal_initial_signature_configs i
       LEFT JOIN users u ON u.id = i.user_id
      WHERE i.proposal_id = ? AND i.status <> 'CANCELLED'
      ORDER BY i.document_id ASC, i.id ASC`,
    [proposalId]
  );
  return rows.map((row) => {
    let positions = row.positions;
    if (typeof positions === 'string') {
      try {
        positions = JSON.parse(positions);
      } catch {
        positions = [];
      }
    }
    return {
      id: Number(row.id),
      proposal_id: Number(row.proposal_id),
      document_id: Number(row.document_id),
      file_id: Number(row.file_id),
      user_id: Number(row.user_id),
      positions: Array.isArray(positions) ? positions : [],
      status: row.status,
      signed_at: row.signed_at,
      signature_id: row.signature_id ? Number(row.signature_id) : null,
      signature_url: row.signature_url || null,
      created_by: row.created_by ? Number(row.created_by) : null,
      full_name: row.full_name,
      email: row.email,
      role: row.role
    };
  });
};

const loadRevisionRequests = async (proposalId) => {
  const [rows] = await pool.query(
    `SELECT r.id, r.request_type, r.description, r.status, r.round_no, r.note, r.target_user_id,
            r.requested_by, r.previous_status, r.current_status, r.created_at,
            u.full_name AS requested_by_name
     FROM proposal_requests r
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.proposal_id = ? AND r.request_type IN ('RE_GRADE', 'REVISE_BCDX')
     ORDER BY r.id DESC
     LIMIT 10`,
    [proposalId]
  );
  return rows;
};

const buildDetail = async (proposal, scope, { readOnly = false } = {}) => {
  const [rounds] = await pool.query(
    'SELECT id, back_office_note, chairman_printed, version, signing_completed_at, chairman_uploaded_at, completion_source FROM proposal_signature_rounds WHERE proposal_id=? ORDER BY created_at DESC,id DESC LIMIT 1',
    [proposal.id]
  );
  const configs = await loadConfigs(proposal.id);
  const initialConfigs = await loadInitialConfigs(proposal.id);
  const documents = readOnly
    ? await proposalReportDocumentService.getSigningDocumentsReadOnly(proposal.id)
    : await getSigningDocuments(proposal.id);
  const legacyDocument = documents.length === 1 ? documents[0] : null;
  const mappedConfigs = configs.map((config) => {
    const document = documents.find((item) => (config.document_id && documentIdOf(item) === config.document_id)
      || (!config.document_id && signingFileIdOf(item) === Number(config.file_id)))
      || (!config.document_id ? legacyDocument : null);
    return {
      ...config,
      document_id: config.document_id || (document ? documentIdOf(document) : null),
      file_id: config.file_id || (document ? signingFileIdOf(document) : null)
    };
  });
  const byDocument = documents.map((document) => {
    const documentConfigs = mappedConfigs.filter((config) => Number(config.document_id) === documentIdOf(document));
    const documentInitialConfigs = initialConfigs.filter((config) => Number(config.document_id) === documentIdOf(document));
    const myConfig = documentConfigs.find((config) => Number(config.user_id) === Number(scope.userId)) || null;
    const myInitialConfig = documentInitialConfigs.find((config) => Number(config.user_id) === Number(scope.userId)) || null;
    const hasDuplicateSigner = new Set(documentConfigs.map((config) => Number(config.user_id))).size !== documentConfigs.length;
    const allConfigured = documentConfigs.length + documentInitialConfigs.length > 0;
    const allSigned = [...documentConfigs, ...documentInitialConfigs]
      .every((config) => config.status === 'SIGNED' || config.status === 'SKIPPED');
    return {
      ...document,
      signers: documentConfigs,
      initial_signatures: documentInitialConfigs,
      has_config: allConfigured,
      has_signed: !!document.signed_file_id || !!proposal.signature_completed_at || (allConfigured && allSigned),
      my_config: myConfig,
      my_initial_config: myInitialConfig,
      can_sign: proposal.status === SIGNATURE_PENDING && !hasDuplicateSigner && !!myConfig && myConfig.status === 'PENDING',
      can_sign_initial: proposal.status === SIGNATURE_PENDING
        && !!myInitialConfig && myInitialConfig.status === 'PENDING'
    };
  });
  const signatureConfigConflict = byDocument.some((document) => (
    new Set(document.signers.map((signer) => Number(signer.user_id))).size !== document.signers.length
  ));
  const fileIds = configuredFileIds(mappedConfigs);
  const custom = parseCustomData(proposal.custom_data);
  const reportFiles = toFileSummaries(custom[REPORT_FIELD]);
  const layoutFiles = toFileSummaries(custom['ban_ve_layout']);
  const revisionRequests = await loadRevisionRequests(proposal.id);
  const myConfigs = mappedConfigs.filter((config) => Number(config.user_id) === Number(scope.userId));
  const myInitialConfigs = initialConfigs.filter((config) => Number(config.user_id) === Number(scope.userId));
  const myConfig = myConfigs.find((config) => config.status === 'PENDING') || myConfigs[0] || null;
  const [signatureRows] = await pool.query(
    'SELECT id, file_url FROM signatures WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
    [scope.userId]
  );
  const hasSignature = signatureRows.length > 0;
  return {
    id: proposal.id,
    ma_de_xuat: proposal.ma_de_xuat,
    status: proposal.status,
    user_id: proposal.user_id,
    user_name: proposal.user_name,
    owner_name: proposal.owner_name,
    owner_phone: proposal.owner_phone,
    address: proposal.address || '',
    latitude: proposal.latitude,
    longitude: proposal.longitude,
    mo_hinh_dau_tu: custom.mo_hinh_dau_tu || '',
    vung_mien: custom.vung_mien || '',
    created_at: proposal.created_at,
    updated_at: proposal.updated_at,
    review_level: proposal.review_level || null,
    quy_hoach_score: proposal.quy_hoach_score ?? null,
    quy_hoach_note: proposal.quy_hoach_note || '',
    phap_ly_score: proposal.phap_ly_score ?? null,
    phap_ly_note: proposal.phap_ly_note || '',
    note: proposal.note || '',
    custom_data: custom,
    chot_so_luong_tru: proposal.chot_so_luong_tru,
    tong_gia_tri_chot: proposal.tong_gia_tri_chot,
    signed_file_id: proposal.signed_file_id,
    back_office_note: rounds[0]?.back_office_note || null,
    chairman_printed: rounds[0]?.chairman_printed ?? null,
    signature_round_id: rounds[0]?.id || null,
    signature_round_version: rounds[0]?.version || null,
    signing_completed_at: rounds[0]?.signing_completed_at || null,
    chairman_uploaded_at: rounds[0]?.chairman_uploaded_at || null,
    completion_source: rounds[0]?.completion_source || null,
    signature_completed_at: proposal.signature_completed_at || null,
    signature_manually_completed: !!proposal.signature_completed_at,
    report_files: reportFiles,
    layout_files: layoutFiles,
    documents: byDocument,
    revision_requests: revisionRequests,
    signers: mappedConfigs,
    initial_signatures: initialConfigs,
    signature_config_conflict: signatureConfigConflict,
    configured_file_ids: fileIds,
    signer_total: mappedConfigs.length + initialConfigs.length,
    signer_signed: mappedConfigs.filter((config) => config.status === 'SIGNED').length
      + initialConfigs.filter((config) => config.status === 'SIGNED' || config.status === 'SKIPPED').length,
    primary_signer_total: mappedConfigs.length,
    primary_signer_signed: mappedConfigs.filter((config) => config.status === 'SIGNED').length,
    initial_signature_total: initialConfigs.length,
    initial_signature_signed: initialConfigs.filter((config) => config.status === 'SIGNED' || config.status === 'SKIPPED').length,
    sign_status: proposal.signed_file_id
      ? SIGN_STATUS.CEO_SIGNED
      : (proposal.signature_completed_at || rounds[0]?.signing_completed_at
        || (mappedConfigs.length + initialConfigs.length > 0
          && mappedConfigs.every((config) => config.status === 'SIGNED')
          && initialConfigs.every((config) => config.status === 'SIGNED' || config.status === 'SKIPPED'))
        ? SIGN_STATUS.DONE
        : (mappedConfigs.some((config) => config.status === 'SIGNED')
          || initialConfigs.some((config) => config.status === 'SIGNED') ? SIGN_STATUS.DOING : SIGN_STATUS.PENDING)),
    can_sign: !signatureConfigConflict && byDocument.some((document) => document.can_sign || document.can_sign_initial),
    has_signature: hasSignature,
    signature_url: hasSignature ? (signatureRows[0].file_url || null) : null,
    is_my_signed: myConfigs.some((config) => config.status === 'SIGNED'),
    is_my_initial: myInitialConfigs.length > 0,
    my_config: myConfig || null
  };
};

exports.setChairmanPrinted = async ({ user, id, printed, expectedRoundId, expectedVersion, ip } = {}) => {
    const scope = await resolveScope(user);
    if (scope.role !== 'SUPER_ADMIN' && !scope.isBackOffice) throw err('Chỉ Back Office hoặc SUPER_ADMIN được xác nhận trình chủ tịch', 403);
    if (typeof printed !== 'boolean') throw err('Trạng thái trình chủ tịch không hợp lệ', 400);
    if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw err('Đề xuất không hợp lệ', 400);
    return withSignatureMutationLock(id, async (connection) => {
      try {
        await connection.beginTransaction();
        const [rows] = await connection.query(
          `SELECT p.status, p.signed_file_id, ${SIGNING_COMPLETE_SQL} AS signing_complete
             FROM station_proposals p WHERE p.id=? FOR UPDATE`, [id]);
        if (!rows.length) throw err('Không tìm thấy đề xuất', 404);
        if (rows[0].status !== SIGNATURE_PENDING || rows[0].signed_file_id || !Number(rows[0].signing_complete)) {
          throw err('Hồ sơ chưa đủ chữ ký hoặc không còn chờ trình chủ tịch', 409);
        }
        const [rounds] = await connection.query(
          'SELECT id, version, chairman_printed FROM proposal_signature_rounds WHERE proposal_id=? ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE', [id]);
        const round = rounds[0];
        if ((round ? Number(round.id) : null) !== (expectedRoundId == null ? null : Number(expectedRoundId))
          || (round ? Number(round.version) : null) !== (expectedVersion == null ? null : Number(expectedVersion))) {
          throw err('Trạng thái trình chủ tịch đã thay đổi; vui lòng tải lại', 409);
        }
        if (round) {
          await connection.query('UPDATE proposal_signature_rounds SET chairman_printed=?, printed_by=?, printed_at=NOW(), version=version+1 WHERE id=?',
            [printed ? 1 : 0, user.id, round.id]);
        } else {
          await connection.query('INSERT INTO proposal_signature_rounds (proposal_id, chairman_printed, printed_by, printed_at) VALUES (?, ?, ?, NOW())',
            [id, printed ? 1 : 0, user.id]);
        }
        await require('./proposalLifecycle').logActivity({
          proposalId: Number(id), action: 'chairman_print_status_changed', actorId: user.id, actorRole: user.role,
          source: 'user', ip, connection,
          changedFields: { chairman_printed: { label: 'Đã in và trình ký chủ tịch',
            old: round?.chairman_printed == null ? 'Chưa xác nhận' : String(Number(round.chairman_printed)),
            new: printed ? '1' : '0' } }
        });
        await connection.commit();
        return { printed };
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    });
};

const loadDetailAccess = async ({ user, id, readOnly = false } = {}) => {
  const scope = await resolveScope(user);
  const proposal = await loadProposal(id);
  const outsideSigning = proposal.status !== SIGNATURE_PENDING
    && !(proposal.status === APPROVED && proposal.signed_file_id)
    && !(proposal.signed_file_id && (scope.role === 'SUPER_ADMIN' || scope.isBackOffice));
  const historyAccess = outsideSigning && await exports.canReadHistory({ user, id: proposal.id });
  if (outsideSigning && !historyAccess) {
    throw err('Đề xuất không ở trạng thái trình ký', 400);
  }
  const detail = await buildDetail(proposal, scope, { readOnly });
  const financeCanView = scope.canHandleChairman && (historyAccess && !!proposal.signed_file_id
    || await exports.canReadChairmanProposal({ user, id: proposal.id }));
  const directAccess = scope.isManager || !!detail.can_sign || !!detail.is_my_signed || !!detail.is_my_initial
    || Number(proposal.user_id) === Number(scope.userId) || financeCanView || historyAccess;
  const ancestorAccess = !directAccess && isSigningVisibleProposal(proposal)
    && await exports.canReadAsSigningAncestor({ user, id: proposal.id });
  const canView = directAccess || ancestorAccess;
  if (!canView) throw err('Bạn không có quyền xem hồ sơ trình ký này', 403);
  let visibleDetail = detail;
  if (!scope.isManager && !financeCanView && !ancestorAccess && Number(proposal.user_id) !== Number(scope.userId)) {
    const visibleDocuments = detail.documents.filter((document) => (
      document.signers.some((config) => Number(config.user_id) === Number(scope.userId))
      || document.initial_signatures.some((config) => Number(config.user_id) === Number(scope.userId))
    ));
    if (visibleDocuments.length === 0) throw err('Bạn không được phân công ký tài liệu này', 403);
    const visibleDocumentIds = new Set(visibleDocuments.map((document) => documentIdOf(document)));
    const visibleFileIds = new Set(visibleDocuments.flatMap((document) => [
      document.source_file_id, document.pdf_file_id, document.signing_file_id, document.signed_file_id
    ].map(Number).filter(Boolean)));
    const visibleSigners = detail.signers.filter((config) => visibleDocumentIds.has(Number(config.document_id)));
    const visibleInitials = detail.initial_signatures.filter((config) => visibleDocumentIds.has(Number(config.document_id)));
    visibleDetail = {
      ...detail,
      documents: visibleDocuments,
      signers: visibleSigners,
      initial_signatures: visibleInitials,
      report_files: detail.report_files.filter((file) => visibleFileIds.has(Number(file.id))),
      configured_file_ids: configuredFileIds(visibleSigners),
      signer_total: visibleSigners.length + visibleInitials.length,
      signer_signed: visibleSigners.filter((config) => config.status === 'SIGNED').length
        + visibleInitials.filter((config) => config.status === 'SIGNED' || config.status === 'SKIPPED').length,
      primary_signer_total: visibleSigners.length,
      primary_signer_signed: visibleSigners.filter((config) => config.status === 'SIGNED').length,
      initial_signature_total: visibleInitials.length,
      initial_signature_signed: visibleInitials.filter((config) => config.status === 'SIGNED' || config.status === 'SKIPPED').length,
      can_sign: visibleDocuments.some((document) => document.can_sign || document.can_sign_initial),
      is_my_signed: visibleSigners.some((config) => Number(config.user_id) === Number(scope.userId) && config.status === 'SIGNED'),
      is_my_initial: visibleInitials.some((config) => Number(config.user_id) === Number(scope.userId)),
      my_config: visibleSigners.find((config) => Number(config.user_id) === Number(scope.userId)) || null
    };
  }
  return { scope, proposal, detail, visibleDetail, canView, ancestorAccess };
};

exports.assertDetailReadAccess = async ({ user, id } = {}) => {
  await loadDetailAccess({ user, id, readOnly: true });
};

exports.getDetail = async ({ user, id } = {}) => {
  const { scope, proposal, detail, visibleDetail, canView } = await loadDetailAccess({ user, id });
  let progress = { requests: [], activity: [] };
  let fieldDefinitions = [];
  let initialProposalData = null;
  if (canView) {
    progress = await require('./proposalProgressService').getProgress(proposal.id);
    fieldDefinitions = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
    initialProposalData = await dynamicUtils.enrichUserFields(
      dynamicUtils.mergeData(proposal, fieldDefinitions),
      fieldDefinitions
    );
  }
  return {
    ...visibleDetail,
    chairman_files: await require('../trinh-ky/services/proposalChairmanFileService').list(proposal.id),
    progress,
    fieldDefinitions,
    initial_proposal_data: initialProposalData,
    sign_status_label: SIGN_STATUS_LABELS[visibleDetail.sign_status],
    can_reject: scope.role === 'SUPER_ADMIN' || !!scope.isTgd,
    can_upload_signed: proposal.status === SIGNATURE_PENDING && detail.sign_status === SIGN_STATUS.DONE
      && scope.canHandleChairman,
    can_manage_chairman_files: !!proposal.signed_file_id && (scope.role === 'SUPER_ADMIN' || scope.isBackOffice),
    can_request_rework: (scope.role === 'SUPER_ADMIN' || !!scope.isTgd || !!scope.isBackOffice) && !visibleDetail.is_my_signed
      && proposal.status === SIGNATURE_PENDING,
    can_withdraw: (user.role === 'SUPER_ADMIN' || scope.isBackOffice)
      && proposal.status === SIGNATURE_PENDING && visibleDetail.signers.length > 0
      && visibleDetail.signers.every((config) => Number(config.created_by) === Number(user.id))
      && visibleDetail.signers.every((config) => config.status !== 'SIGNED'),
    can_view: canView
  };
};

exports.updateChairmanFiles = async ({ user, id, files, expectedFiles, replacements = [], ip } = {}) => {
    const scope = await resolveScope(user);
    if (scope.role !== 'SUPER_ADMIN' && !scope.isBackOffice) throw err('Chỉ Back Office hoặc SUPER_ADMIN được quản lý file chủ tịch', 403);
    if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw err('Đề xuất không hợp lệ', 400);
    const chairman = require('../trinh-ky/services/proposalChairmanFileService');
    const ids = chairman.normalizeFiles(files);
    if (!Array.isArray(expectedFiles)) throw err('Thiếu phiên bản danh sách file', 400);
    const expected = chairman.normalizeFiles(expectedFiles);
    if (!Array.isArray(replacements)) throw err('Danh sách thay thế không hợp lệ', 400);
    const pairs = replacements.map(pair => ({ oldId: Number(pair?.old_id), newId: Number(pair?.new_id) }));
    if (pairs.some(pair => !Number.isSafeInteger(pair.oldId) || !Number.isSafeInteger(pair.newId)
        || !expected.includes(pair.oldId) || ids.includes(pair.oldId)
        || !ids.includes(pair.newId) || expected.includes(pair.newId))
      || new Set(pairs.map(pair => pair.oldId)).size !== pairs.length
      || new Set(pairs.map(pair => pair.newId)).size !== pairs.length) {
      throw err('Danh sách thay thế file không hợp lệ', 400);
    }
    await chairman.validate(ids, user, ip);
    return withSignatureMutationLock(id, async connection => {
      try {
        await connection.beginTransaction();
        const [proposals] = await connection.query('SELECT id, status, signed_file_id FROM station_proposals WHERE id=? FOR UPDATE', [id]);
        if (!proposals.length) throw err('Không tìm thấy đề xuất', 404);
        if (!proposals[0].signed_file_id) throw err('Đề xuất chưa có file chủ tịch đã ký', 409);
        const [locked] = await connection.query(
          'SELECT file_id FROM proposal_chairman_files WHERE proposal_id=? ORDER BY order_index,id FOR UPDATE', [id]);
        const current = locked.length ? locked.map(row => Number(row.file_id)) : [Number(proposals[0].signed_file_id)];
        if (current.length !== expected.length || current.some((value, index) => value !== expected[index])) {
          throw err('Danh sách file đã thay đổi; vui lòng tải lại', 409);
        }
        const [validFiles] = await connection.query(
          `SELECT id FROM files WHERE id IN (${ids.map(() => '?').join(',')}) AND status<>'deleted' FOR UPDATE`, ids);
        if (validFiles.length !== ids.length) throw err('Một hoặc nhiều file không còn tồn tại', 409);
        const removed = current.filter(fileId => !ids.includes(fileId));
        for (const oldId of removed) {
          const replacement = pairs.find(pair => pair.oldId === oldId);
          await connection.query(
            'UPDATE proposal_report_documents SET signed_file_id=? WHERE proposal_id=? AND signed_file_id=?',
            [replacement?.newId || null, id, oldId]);
          await connection.query('DELETE FROM proposal_chairman_files WHERE proposal_id=? AND file_id=?', [id, oldId]);
        }
        for (const [index, fileId] of ids.entries()) {
          await connection.query(
            `INSERT INTO proposal_chairman_files (proposal_id,file_id,order_index,uploaded_by) VALUES (?,?,?,?)
             ON DUPLICATE KEY UPDATE order_index=VALUES(order_index)`,
            [id, fileId, index, user.id]);
        }
        await connection.query('UPDATE station_proposals SET signed_file_id=?, updated_at=NOW() WHERE id=?', [ids[0], id]);
        await require('./proposalLifecycle').logActivity({
          proposalId: Number(id), action: 'chairman_files_updated', fromStatus: proposals[0].status,
          toStatus: proposals[0].status, actorId: user.id, actorRole: user.role, source: 'user', ip, connection,
          changedFields: { signed_files: { label: 'File BCĐX chủ tịch đã ký', old: current.join(', '), new: ids.join(', ') } }
        });
        const result = await chairman.list(id, connection);
        await connection.commit();
        return { chairman_files: result };
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    });
};

exports.downloadAllProposalFiles = async ({ user, id } = {}) => {
  const detail = await exports.getDetail({ user, id });
  return require('./proposalApprovalService').buildProposalFilesZip(detail);
};

const buildMessage = async (proposal, actorId, { status, actionLabel, reason }) => {
  const code = notificationService.proposalCode(proposal.custom_data, proposal.id);
  const actorName = (await notificationService.getUserName(actorId)) || 'Hệ thống';
  return notificationService.statusMessage({ code, actorName, status, actionLabel, reason });
};

const notifyRecipients = async (userIds, { type, title, message, entityId, actorId }) => {
  const ids = [...new Set((userIds || []).filter(Boolean).map(Number))];
  for (const userId of ids) {
    try {
      await notificationService.create({
        userId,
        type,
        title: title || notificationService.statusTitle(type),
        message,
        entityType: 'station_proposals',
        entityId,
        createdBy: actorId || null
      });
    } catch (error) {
      console.error(`[ProposalNotifications] Failed to notify user ${userId} for signature task ${entityId}:`, error);
    }
  }
};

const chairmanUserIds = async () => {
  const [rows] = await pool.query("SELECT id, role, custom_data FROM users WHERE status = 'ACTIVE'");
  return rows
    .filter((row) => row.role === 'SUPER_ADMIN'
      || (['ADMIN', 'SALES'].includes(row.role)
        && proposalReportService.isFinanceDepartment(parseCustomData(row.custom_data).department)))
    .map((row) => Number(row.id));
};

const notifyBackOfficeAndSigners = async ({ proposal, actorId, message, type = SIGNATURE_PENDING }) => {
  const configs = await loadConfigs(proposal.id);
  const initialConfigs = await loadInitialConfigs(proposal.id);
  const pendingSignerIds = [...configs, ...initialConfigs]
    .filter((config) => config.status !== 'SIGNED' && config.status !== 'CANCELLED')
    .filter((config) => config.status !== 'SKIPPED')
    .map((config) => Number(config.user_id));
  await notifyRecipients(pendingSignerIds, {
    type,
    title: 'Đề xuất đang trình ký',
    message,
    entityId: proposal.id,
    actorId
  });
};

const notifyChairmanIfReady = async ({ proposal, actorId }) => {
  const [rows] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM proposal_signature_configs WHERE proposal_id = ? AND status <> 'CANCELLED')
       + (SELECT COUNT(*) FROM proposal_initial_signature_configs WHERE proposal_id = ? AND status <> 'CANCELLED') AS total,
       (SELECT COUNT(*) FROM proposal_signature_configs WHERE proposal_id = ? AND status = 'PENDING')
       + (SELECT COUNT(*) FROM proposal_initial_signature_configs WHERE proposal_id = ? AND status = 'PENDING') AS pending`,
    [proposal.id, proposal.id, proposal.id, proposal.id]
  );
  if (!Number(rows[0]?.total) || Number(rows[0]?.pending)) return;
  const code = notificationService.proposalCode(proposal.custom_data, proposal.id);
  const actorName = (await notificationService.getUserName(actorId)) || 'Hệ thống';
  await notifyRecipients((await chairmanUserIds()), {
    type: SIGN_STATUS.DONE,
    title: 'Đã đủ chữ ký — trình chủ tịch',
    message: `${code} đã đủ chữ ký (${actorName}). Back Office và Phòng Tài chính và Kế toán vui lòng xuất file và trình chủ tịch ký phê duyệt.`,
    entityId: proposal.id,
    actorId
  });
};

const sign = async ({ user, id, documentId, fileId, ip, mutationConnection } = {}) => {
  const scope = await resolveScope(user);
  const proposal = await loadProposal(id);
  if (proposal.status !== SIGNATURE_PENDING) {
    throw err('Đề xuất không ở trạng thái trình ký', 400);
  }

  const configs = await loadConfigs(proposal.id);
  const documents = await getSigningDocuments(proposal.id);
  let selectedDocument = null;
  if (documentId) {
    selectedDocument = documents.find((document) => documentIdOf(document) === Number(documentId));
  } else if (fileId) {
    selectedDocument = documents.find((document) => signingFileIdOf(document) === Number(fileId));
  } else if (documents.length === 1) {
    selectedDocument = documents[0];
  }
  if (!selectedDocument) throw err('Vui lòng chọn tài liệu BCĐX cần ký', 400);
  const selectedFileId = signingFileIdOf(selectedDocument);
  if (['PENDING', 'PROCESSING'].includes(String(selectedDocument.conversion_status || '').toUpperCase())) {
    throw err('Đang xử lý chuyển đổi tài liệu; vui lòng chờ hoàn tất trước khi ký', 409);
  }
  if (!isDocumentReadyForSignature(selectedDocument)) {
    throw err('Chỉ ký trực tiếp tài liệu PDF hoặc DOCX; file .doc không được hỗ trợ', 400);
  }
  if (fileId && Number(fileId) !== selectedFileId) {
    throw err('File ký không khớp với tài liệu đã chọn', 400);
  }
  const myConfigs = configs.filter((config) => Number(config.user_id) === Number(scope.userId)
    && ((config.document_id && config.document_id === documentIdOf(selectedDocument))
      || (!config.document_id && Number(config.file_id) === selectedFileId)));
  if (myConfigs.length === 0) {
    throw err('Bạn không được phân công ký đề xuất này', 403);
  }
  if (myConfigs.length > 1) {
    throw err('Bạn có nhiều ô ký trên cùng tài liệu. Hãy cấu hình lại danh sách người ký.', 409);
  }
  const config = myConfigs[0];
  if (config.status === 'SIGNED') {
    throw err('Bạn đã ký đề xuất này', 400);
  }

  const connection = mutationConnection;
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [scope.userId]);
    const [signatureRows] = await connection.query(
      'SELECT id, file_url FROM signatures WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
      [scope.userId]
    );
    if (!signatureRows.length) throw err('Bạn chưa tải chữ ký số trong hồ sơ cá nhân', 400);
    const signature = signatureRows[0];
    const image = await signedDocumentService.validateSignature(signature.id);
    const [lockedProposals] = await connection.query(
      'SELECT status FROM station_proposals WHERE id = ? FOR UPDATE',
      [proposal.id]
    );
    if (!lockedProposals.length) throw err('Không tìm thấy đề xuất', 404);
    if (lockedProposals[0].status !== SIGNATURE_PENDING) throw err('Đề xuất không ở trạng thái trình ký', 409);
    const [updateResult] = await connection.query(
      `UPDATE proposal_signature_configs
       SET status = 'SIGNED', signed_at = NOW(), signature_id = ?, signature_url = ?
       WHERE id = ? AND proposal_id = ? AND status = 'PENDING'
         AND ((document_id = ? AND file_id = ?) OR (document_id IS NULL AND file_id = ?))`,
      [signature.id, signature.file_url || null, config.id, proposal.id, documentIdOf(selectedDocument), selectedFileId, selectedFileId]
    );
    if (!updateResult.affectedRows) throw err('Ô ký đã được ký hoặc thay đổi, vui lòng tải lại', 409);
    await signatureSnapshots.save(config.id, image.bytes, connection);
    await signatureMilestones.record(connection, proposal.id, 'normal');
    await connection.commit();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  }

  const proposalLifecycle = require('./proposalLifecycle');
  await proposalLifecycle.logActivity({
    proposalId: proposal.id,
    action: 'signature_signed',
    fromStatus: proposal.status,
    toStatus: proposal.status,
    changedFields: {
      signer: { label: 'Người ký', old: '', new: `${config.signer_title || ''} (${scope.userId})`.trim() }
    },
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  const message = await buildMessage(proposal, user.id, {
    status: SIGNATURE_PENDING,
    actionLabel: 'Người ký',
    reason: 'Đã ký BCĐX'
  });
  await notifyBackOfficeAndSigners({ proposal, actorId: user.id, message });

  await notifyChairmanIfReady({ proposal, actorId: user.id });

  const updated = await loadProposal(id);
  return buildDetail(updated, scope);
};

const signInitials = async ({ user, id, documentId, ip, mutationConnection } = {}) => {
  const scope = await resolveScope(user);
  const proposal = await loadProposal(id);
  if (proposal.status !== SIGNATURE_PENDING) {
    throw err('Đề xuất không ở trạng thái trình ký', 400);
  }
  const documents = await getSigningDocuments(proposal.id);
  const document = documents.find((item) => documentIdOf(item) === Number(documentId));
  if (!document) throw err('Không tìm thấy tài liệu BCĐX', 404);
  if (!isDocumentReadyForSignature(document) || document.signing_file?.mime_type !== 'application/pdf') {
    throw err('Chữ ký nháy chỉ hỗ trợ tài liệu PDF đã chuyển đổi', 400);
  }

  const connection = mutationConnection;
  let transactionStarted = false;
  let imageBytesLength = 0;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    await connection.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [scope.userId]);
    const [signatureRows] = await connection.query(
      'SELECT id, file_url FROM signatures WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
      [scope.userId]
    );
    if (!signatureRows.length) throw err('Bạn chưa tải chữ ký số trong hồ sơ cá nhân', 400);
    const signature = signatureRows[0];
    const image = await signedDocumentService.validateSignature(signature.id);
    imageBytesLength = image.bytes.length;
    if (image.bytes.length > 16 * 1024 * 1024 - 1) {
      throw err('Ảnh chữ ký nháy vượt quá dung lượng lưu trữ cho phép', 400);
    }
    const [lockedProposals] = await connection.query(
      'SELECT status FROM station_proposals WHERE id = ? FOR UPDATE',
      [proposal.id]
    );
    if (!lockedProposals.length) throw err('Không tìm thấy đề xuất', 404);
    if (lockedProposals[0].status !== SIGNATURE_PENDING) {
      throw err('Đề xuất không ở trạng thái trình ký', 409);
    }
    const [updateResult] = await connection.query(
      `UPDATE proposal_initial_signature_configs
          SET status = 'SIGNED', signed_at = NOW(), signature_id = ?, signature_url = ?,
              image_data = ?, image_sha256 = ?
        WHERE proposal_id = ? AND document_id = ? AND file_id = ? AND user_id = ? AND status = 'PENDING'`,
      [
        signature.id,
        signature.file_url || null,
        image.bytes,
        crypto.createHash('sha256').update(image.bytes).digest('hex'),
        proposal.id,
        documentIdOf(document),
        signingFileIdOf(document),
        scope.userId
      ]
    );
    if (!updateResult.affectedRows) throw err('Bạn không có chữ ký nháy đang chờ trên tài liệu này', 403);
    await signatureMilestones.record(connection, proposal.id, 'normal');
    await connection.commit();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  }

  await require('./proposalLifecycle').logActivity({
    proposalId: proposal.id,
    action: 'initial_signature_signed',
    fromStatus: proposal.status,
    toStatus: proposal.status,
    changedFields: {
      initial_signature: {
        label: 'Chữ ký nháy',
        old: 'Chờ ký',
        new: `${scope.userId} · ${imageBytesLength} bytes`
      }
    },
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });
  const message = await buildMessage(proposal, user.id, {
    status: SIGNATURE_PENDING,
    actionLabel: 'Người ký nháy',
    reason: 'Đã ký nháy BCĐX'
  });
  await notifyBackOfficeAndSigners({ proposal, actorId: user.id, message });
  await notifyChairmanIfReady({ proposal, actorId: user.id });
  const updated = await loadProposal(id);
  return buildDetail(updated, scope);
};

exports.reject = async ({ user, id, reason, ip } = {}) => {
  const scope = await resolveScope(user);
  if (scope.role !== 'SUPER_ADMIN' && !scope.isTgd) {
    throw err('Chỉ Tổng giám đốc hoặc SUPER_ADMIN được từ chối duyệt', 403);
  }
  const proposal = await loadProposal(id);
  if (proposal.status !== SIGNATURE_PENDING) {
    throw err('Đề xuất không ở trạng thái trình ký', 400);
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw err('Vui lòng nhập lý do từ chối duyệt', 400);

  const proposalLifecycle = require('./proposalLifecycle');
  const transition = await proposalLifecycle.transition(proposal.id, UPDATING_STATUS, {
    reason: cleanReason,
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  const [countRows] = await pool.query(
    'SELECT COUNT(*) AS n FROM proposal_requests WHERE proposal_id = ? AND request_type = ?',
    [proposal.id, REVISION_REQUEST_TYPE]
  );
  const round = Number(countRows[0]?.n || 0) + 1;

  const request = await require('./proposalRequestService').createRequest({
    proposalId: proposal.id,
    type: REVISION_REQUEST_TYPE,
    description: cleanReason,
    requestedBy: user.id,
    previousStatus: SIGNATURE_PENDING,
    currentStatus: UPDATING_STATUS,
    targetUserId: proposal.user_id || null,
    targetTitle: 'Người đề xuất',
    targetOwner: true,
    note: `Lần yêu cầu tạo lại BCĐX: ${round}`,
    roundNo: round
  });

  await proposalLifecycle.logActivity({
    proposalId: proposal.id,
    action: 'signature_rejected',
    fromStatus: SIGNATURE_PENDING,
    toStatus: UPDATING_STATUS,
    reason: cleanReason,
    changedFields: {
      round_no: { label: 'Số lần yêu cầu tạo lại BCĐX', old: round - 1, new: round }
    },
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  return { id: proposal.id, status: UPDATING_STATUS, roundNo: round, request, transition };
};

exports.requestRework = async ({ user, id, reason, ip } = {}) => {
  const scope = await resolveScope(user);
  if (scope.role !== 'SUPER_ADMIN' && !scope.isTgd && !scope.isBackOffice) {
    throw err('Chỉ Back Office, Tổng giám đốc hoặc SUPER_ADMIN được yêu cầu làm lại BCĐX', 403);
  }
  const proposal = await loadProposal(id);
  if (proposal.status !== SIGNATURE_PENDING) {
    throw err('Đề xuất không ở trạng thái trình ký', 400);
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw err('Vui lòng nhập lý do yêu cầu làm lại BCĐX', 400);

  const proposalLifecycle = require('./proposalLifecycle');
  const transition = await proposalLifecycle.transition(proposal.id, UPDATING_STATUS, {
    reason: cleanReason,
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  const [countRows] = await pool.query(
    'SELECT COUNT(*) AS n FROM proposal_requests WHERE proposal_id = ? AND request_type = ?',
    [proposal.id, REVISION_REQUEST_TYPE]
  );
  const round = Number(countRows[0]?.n || 0) + 1;

  const request = await require('./proposalRequestService').createRequest({
    proposalId: proposal.id,
    type: REVISION_REQUEST_TYPE,
    description: cleanReason,
    requestedBy: user.id,
    previousStatus: SIGNATURE_PENDING,
    currentStatus: UPDATING_STATUS,
    targetUserId: proposal.user_id || null,
    targetTitle: 'Người đề xuất',
    targetOwner: true,
    note: `Lần yêu cầu làm lại BCĐX: ${round}`,
    roundNo: round
  });

  await proposalLifecycle.logActivity({
    proposalId: proposal.id,
    action: 'signature_rework_requested',
    fromStatus: SIGNATURE_PENDING,
    toStatus: UPDATING_STATUS,
    reason: cleanReason,
    changedFields: {
      round_no: { label: 'Số lần yêu cầu làm lại BCĐX', old: round - 1, new: round }
    },
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  return { id: proposal.id, status: UPDATING_STATUS, roundNo: round, request, transition };
};

const uploadSignedFile = async ({ user, id, files, documents: uploadedDocuments, ip, mutationConnection } = {}) => {
  const scope = await resolveScope(user);
  if (!scope.canHandleChairman) {
    throw err('Chỉ Back Office, Phòng Tài chính và Kế toán hoặc SUPER_ADMIN được tải lên file chủ tịch đã ký', 403);
  }
  const proposal = await loadProposal(id);
  if (proposal.status !== SIGNATURE_PENDING) {
    throw err('Đề xuất không ở trạng thái trình ký', 400);
  }

  const activeDocuments = await getSigningDocuments(proposal.id);
  if (activeDocuments.length === 0) throw err('Đề xuất chưa có tài liệu BCĐX hiện hành', 400);
  const configs = await loadConfigs(proposal.id);
  const initialConfigs = await loadInitialConfigs(proposal.id);
  const docConfigs = activeDocuments.map((document) => configs.filter((config) => (
    config.document_id
      ? config.document_id === documentIdOf(document)
      : Number(config.file_id) === signingFileIdOf(document)
  )));
  if (!proposal.signature_completed_at && (
    docConfigs.some((items) => items.length === 0 || items.some((config) => config.status !== 'SIGNED'))
    || initialConfigs.some((config) => config.status !== 'SIGNED' && config.status !== 'SKIPPED')
  )) {
    throw err('Chưa đủ chữ ký trên toàn bộ tài liệu BCĐX', 400);
  }

  const chairmanFiles = require('../trinh-ky/services/proposalChairmanFileService');
  const fileIds = chairmanFiles.normalizeFiles(files, uploadedDocuments);
  await chairmanFiles.validate(fileIds, user, ip);
  const signedFileId = fileIds[0];
  const message = await buildMessage(proposal, user.id, {
    status: APPROVED, actionLabel: 'Người tải file chủ tịch',
    reason: 'Đã tải lên file BCĐX chủ tịch phê duyệt'
  });
  const connection = mutationConnection;
  const proposalLifecycle = require('./proposalLifecycle');
  let transition;
  let persistedFiles;
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const [lockedProposals] = await connection.query(
      'SELECT status FROM station_proposals WHERE id = ? FOR UPDATE',
      [proposal.id]
    );
    if (!lockedProposals.length) throw err('Không tìm thấy đề xuất', 404);
    if (lockedProposals[0].status !== SIGNATURE_PENDING) throw err('Đề xuất không ở trạng thái trình ký', 409);
    const [lockedFiles] = await connection.query(
      `SELECT id FROM files WHERE id IN (${fileIds.map(() => '?').join(',')}) AND status<>'deleted' FOR UPDATE`, fileIds);
    if (lockedFiles.length !== fileIds.length) throw err('Một hoặc nhiều file đã bị xóa, vui lòng tải lại', 409);
    const [existingFiles] = await connection.query('SELECT id FROM proposal_chairman_files WHERE proposal_id=?', [proposal.id]);
    if (existingFiles.length || proposal.signed_file_id) throw err('Đề xuất đã có file chủ tịch đã ký', 409);
    for (const [index, fileId] of fileIds.entries()) {
      await connection.query(
        'INSERT INTO proposal_chairman_files (proposal_id,file_id,order_index,uploaded_by) VALUES (?,?,?,?)',
        [proposal.id, fileId, index, user.id]);
    }
    await connection.query(
      'UPDATE station_proposals SET signed_file_id = ?, updated_at = NOW() WHERE id = ?',
      [signedFileId, proposal.id]
    );
    transition = await proposalLifecycle.transitionSignedApprovalWithinTransaction(connection, proposal.id, {
      reason: 'Đã tải lên file BCĐX chủ tịch phê duyệt', actorId: user.id, actorRole: user.role, ip
    });
    await signatureMilestones.record(connection, proposal.id, 'chairman');
    await proposalLifecycle.logActivity({
      proposalId: proposal.id, action: 'signed_file_uploaded', fromStatus: SIGNATURE_PENDING, toStatus: APPROVED,
      changedFields: {
        signed_file_id: { label: 'File chủ tịch đầu tiên', old: '', new: String(signedFileId) },
        signed_files: { label: 'File BCĐX chủ tịch đã ký', old: '', new: fileIds.join(', ') }
      },
      actorId: user.id, actorRole: user.role, source: 'user', ip, connection
    });
    for (const userId of new Set(configs.map(config => config.user_id).filter(Boolean))) {
      await notificationService.create({
        userId, type: APPROVED, title: 'Đề xuất đã được phê duyệt', message,
        entityType: 'station_proposals', entityId: proposal.id, createdBy: user.id
      }, connection);
    }
    persistedFiles = await chairmanFiles.list(proposal.id, connection);
    await connection.commit();
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  }

  try {
    const chargingStationService = require('../../charging-stations/services/chargingStationService');
    await chargingStationService.createFromApprovedProposal(proposal.id, {
      actorId: user.id,
      actorRole: user.role,
      source: 'user',
      ip
    });
  } catch (error) {
    console.error('Create charging station error:', error);
  }

  return { id: proposal.id, status: APPROVED, signed_file_id: signedFileId, transition,
    chairman_files: persistedFiles };
};

exports.sign = (args = {}) => withSignatureMutationLock(args.id, (mutationConnection) => (
  sign({ ...args, mutationConnection })
));
exports.signInitials = (args = {}) => withSignatureMutationLock(args.id, (mutationConnection) => (
  signInitials({ ...args, mutationConnection })
));
exports.completeSigning = async ({ user, id, reason, ip } = {}) => {
  if (user?.role !== 'SUPER_ADMIN') throw err('Chỉ SUPER_ADMIN được xác nhận hoàn tất ký', 403);
  const proposalId = Number(id);
  if (!Number.isInteger(proposalId) || proposalId <= 0) throw err('Đề xuất không hợp lệ', 400);
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) throw err('Vui lòng nhập lý do xác nhận hoàn tất ký', 400);
  if (cleanReason.length > 2000) throw err('Lý do không được vượt quá 2000 ký tự', 400);
  const result = await withSignatureMutationLock(proposalId, async (connection) => {
    await connection.beginTransaction();
    try {
      const [rows] = await connection.query('SELECT * FROM station_proposals WHERE id = ? FOR UPDATE', [proposalId]);
      if (!rows.length) throw err('Không tìm thấy đề xuất', 404);
      const proposal = rows[0];
      if (proposal.status !== SIGNATURE_PENDING || proposal.signed_file_id) throw err('Đề xuất không ở trạng thái trình ký', 400);
      if (proposal.signature_completed_at) {
        await connection.commit();
        return { id: proposalId, status: SIGNATURE_PENDING, sign_status: SIGN_STATUS.DONE, already_completed: true };
      }
      const [updated] = await connection.query(
        "UPDATE proposal_signature_configs SET status = 'SIGNED' WHERE proposal_id = ? AND status = 'PENDING'",
        [proposalId]
      );
      const [skippedInitials] = await connection.query(
        "UPDATE proposal_initial_signature_configs SET status = 'SKIPPED' WHERE proposal_id = ? AND status = 'PENDING'",
        [proposalId]
      );
      await connection.query('UPDATE station_proposals SET signature_completed_at = NOW(), updated_at = NOW() WHERE id = ?', [proposalId]);
      await signatureMilestones.record(connection, proposalId, 'manual');
      await require('./proposalLifecycle').logActivity({
        proposalId, action: 'signature_manually_completed', fromStatus: SIGNATURE_PENDING, toStatus: SIGNATURE_PENDING,
        reason: cleanReason, actorId: user.id, actorRole: user.role, source: 'user', manualOverride: true, ip, connection,
        changedFields: {
          sign_status: { label: 'Trạng thái ký duyệt', old: 'Chưa hoàn tất', new: SIGN_STATUS.DONE },
          completed_signers: { label: 'Số ô ký được xác nhận thay', old: 0, new: updated.affectedRows },
          skipped_initial_signatures: { label: 'Nhóm chữ ký nháy được bỏ qua', old: 0, new: skippedInitials.affectedRows },
        },
      });
      await connection.commit();
      return { id: proposalId, status: SIGNATURE_PENDING, sign_status: SIGN_STATUS.DONE };
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  });
  if (!result.already_completed) {
    await notifyRecipients(await chairmanUserIds(), {
      type: SIGN_STATUS.DONE, title: 'SUPER_ADMIN đã xác nhận hoàn tất ký',
      message: `Đề xuất #${proposalId} đã được SUPER_ADMIN xác nhận hoàn tất khâu ký. Lý do: ${cleanReason}. Back Office và Phòng Tài chính và Kế toán vui lòng trình chủ tịch và tải lên file BCĐX đã ký để kết thúc.`,
      entityId: proposalId, actorId: user.id,
    });
  }
  return result;
};
exports.uploadSignedFile = async (args = {}) => {
  const scope = await resolveScope(args.user);
  if (!scope.canHandleChairman) {
    throw err('Chỉ Back Office, Phòng Tài chính và Kế toán hoặc SUPER_ADMIN được tải lên file chủ tịch đã ký', 403);
  }
  return withSignatureMutationLock(args.id, (mutationConnection) => (
    uploadSignedFile({ ...args, mutationConnection })
  ));
};

exports.getExportFile = async ({ user, id, documentId, all = false, ip } = {}) => {
  if (all) return exports.getSignedDocument({ user, id, all: true, ip });
  const { scope, proposal, visibleDetail: detail, canView } = await loadDetailAccess({ user, id, readOnly: true });
  const document = documentId
    ? detail.documents.find((item) => documentIdOf(item) === Number(documentId))
    : detail.documents[0];
  if (!document && documentId) throw err('Không tìm thấy tài liệu BCĐX', 404);
  if (!documentId && detail.documents.length > 1) {
    throw err('Vui lòng chọn tài liệu BCĐX cần xuất hoặc yêu cầu xuất tất cả', 400);
  }
  const fileId = document
    ? (document.signed_file_id || document.recovery_file_id || document.signing_file_id || signingFileIdOf(document))
    : (proposal.signed_file_id || detail.report_files[0]?.id);
  if (!fileId) {
    throw err('Đề xuất chưa có file BCĐX để xuất', 400);
  }
  const [fileRows] = await pool.query(
    'SELECT id, original_name, mime_type FROM files WHERE id = ? LIMIT 1',
    [fileId]
  );
  if (fileRows.length === 0) {
    throw err('Không tìm thấy file BCĐX', 404);
  }
  const fileData = await require('../../../services/fileService').getFilePath(fileId);
  const canAccessFile = fileData
    && await require('../../../controllers/fileController').canAccessFile(fileData.file, { user, ip });
  if (!canAccessFile && !canView) {
    throw err('Bạn không có quyền xem file BCĐX này', 403);
  }
  return {
    file_id: fileRows[0].id,
    document_id: document ? documentIdOf(document) : null,
    original_name: fileRows[0].original_name,
    mime_type: fileRows[0].mime_type
  };
};

exports.getSignedDocument = async ({ user, id, documentId, all = false, auto = false, ip } = {}) => {
  const scope = await resolveScope(user);
  const proposal = await loadProposal(id);
  const detail = await buildDetail(proposal, scope);
  let documents = detail.documents;
  const autoArchive = auto && !documentId && documents.length > 1;
  const legacySignedFileOnly = auto && !documents.length && proposal.signed_file_id && !detail.report_files.length;
  if (documentId) {
    documents = documents.filter((document) => documentIdOf(document) === Number(documentId));
    if (!documents.length) throw err('Không tìm thấy tài liệu BCĐX', 404);
  } else if (!all && !autoArchive && !legacySignedFileOnly) {
    if (documents.length !== 1) throw err('Vui lòng chọn tài liệu BCĐX cần tải', 400);
  }
  if (!documents.length) {
    if (proposal.signed_file_id && detail.report_files.length === 0) {
      if (!scope.isManager && Number(proposal.user_id) !== Number(scope.userId)
        && !await exports.canReadAsSigningAncestor({ user, proposal })) {
        throw err('Bạn không có quyền xem file BCĐX này', 403);
      }
      return signedDocumentService.build({ signedFileId: proposal.signed_file_id, signers: [] });
    }
    throw err('Đề xuất chưa có file BCĐX để xuất', 400);
  }

  const fileController = require('../../../controllers/fileController');
  const buildDocument = async (document) => {
    const fileId = document.signed_file_id || document.recovery_file_id || document.signing_file_id || signingFileIdOf(document);
    if (!fileId) throw err('Tài liệu chưa có file ký chuẩn', 400);
    const fileData = await require('../../../services/fileService').getFilePath(fileId);
    if (!fileData || !await fileController.canAccessFile(fileData.file, { user, ip })) {
      throw err('Bạn không có quyền xem file BCĐX này', 403);
    }
    const documentSigners = document.signers || [];
    if (new Set(documentSigners.map((signer) => Number(signer.user_id))).size !== documentSigners.length) {
      throw err('Một người ký đang có nhiều ô trên cùng tài liệu', 409);
    }
    if (document.signed_file_id || document.recovery_file_id) {
      return signedDocumentService.build({ signedFileId: fileId, signers: [] });
    }
    const [initialRows] = await pool.query(
      `SELECT positions, image_data, image_sha256
         FROM proposal_initial_signature_configs
        WHERE proposal_id = ? AND document_id = ? AND status = 'SIGNED'
          AND image_data IS NOT NULL AND image_sha256 IS NOT NULL`,
      [proposal.id, documentIdOf(document)]
    );
    const initials = initialRows.map((row) => {
      let positions = row.positions;
      if (typeof positions === 'string') {
        try {
          positions = JSON.parse(positions);
        } catch {
          positions = [];
        }
      }
      return {
        positions: Array.isArray(positions) ? positions : [],
        image_data: row.image_data,
        image_sha256: row.image_sha256
      };
    });
    return signedDocumentService.build({
      reportFileId: fileId,
      signers: documentSigners.filter((signer) => signer.status === 'SIGNED' && signer.signature_id),
      initials
    });
  };

  if (all || autoArchive) {
    const archive = new JSZip();
    for (const document of documents) {
      const file = await buildDocument(document);
      const safeName = String(file.original_name || `BCDX-${documentIdOf(document)}`)
        .replace(/[\\/\r\n"]/g, '_');
      archive.file(`${documentIdOf(document)}_${safeName}`, file.bytes);
    }
    return {
      original_name: `${proposal.ma_de_xuat || `BCDX-${proposal.id}`}-BCDX.zip`,
      mime_type: 'application/zip',
      bytes: await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    };
  }
  return buildDocument(documents[0]);
};

exports.getSignatureImage = async ({ user, id, configId } = {}) => {
  const scope = await resolveScope(user);
  const proposal = await loadProposal(id);
  const detail = await buildDetail(proposal, scope);
  const ancestorAccess = await exports.canReadAsSigningAncestor({ user, proposal });
  const config = detail.signers.find((item) => Number(item.id) === Number(configId));
  if (!config || !config.signature_id) {
    throw err('Không tìm thấy chữ ký', 404);
  }
  const canView = scope.isManager || Number(proposal.user_id) === Number(scope.userId)
    || detail.signers.some((item) => Number(item.user_id) === Number(scope.userId)
      && Number(item.document_id) === Number(config.document_id)) || ancestorAccess;
  if (!canView) throw err('Bạn không có quyền xem chữ ký này', 403);
  return signedDocumentService.readSignature(config);
};

exports.getInitialSignatureImage = async ({ user, id, configId } = {}) => {
  const detail = await exports.getDetail({ user, id });
  const config = (detail.initial_signatures || []).find((item) =>
    Number(item.id) === Number(configId) && item.status === 'SIGNED'
  );
  if (!config) throw err('Không tìm thấy ảnh chữ ký nháy đã ký', 404);
  const [rows] = await pool.query(
    `SELECT image_data, image_sha256 FROM proposal_initial_signature_configs
      WHERE id = ? AND proposal_id = ? AND status = 'SIGNED' LIMIT 1`,
    [config.id, id]
  );
  if (!rows.length || !Buffer.isBuffer(rows[0].image_data)
    || crypto.createHash('sha256').update(rows[0].image_data).digest('hex') !== rows[0].image_sha256) {
    throw err('Không tìm thấy ảnh chữ ký nháy đã ký', 404);
  }
  return rows[0].image_data;
};
