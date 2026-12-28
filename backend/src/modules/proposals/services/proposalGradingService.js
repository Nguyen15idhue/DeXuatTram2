const pool = require('../../../utils/db');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const gradingSupplement = require('./gradingSupplement');

const GRADING_STATUS = 'GRADING';
const REGRADING_STATUS = 'RE_GRADING';
const QH_ROLE = 'QH';
const PL_ROLE = 'PL';
const BOTH_ROLE = 'BOTH';
const DISPLAY_CONFIG_KEY = 'proposal_grading_display_config';

// Cac trang thai tu GRADING den het status flow v2.
const DOWNSTREAM_STATUSES = [
  'GRADING',
  'RE_GRADING',
  'GDTTKD_EVALUATING',
  'RE_GDTTKD_EVALUATING',
  'TGD_REVIEW',
  'DESIGNING',
  'INFOR_WAITING',
  'PROPOSAL_REPORT_CREATING',
  'PROPOSAL_REPORT_RE_CREATING',
  'PROPOSAL_REPORT_REVIEWING',
  'PROPOSAL_REPORT_UPDATING',
  'SIGNATURE_PENDING',
  'APPROVED'
];

const GRADING_NOTE_LABELS = {
  NO_QH_NO_PL: 'Quy hoạch và Pháp lý chưa chấm điểm',
  NO_QH_YES_PL: 'Quy hoạch chưa chấm điểm, Pháp lý đã chấm',
  NO_QH_WAIT_PL: 'Quy hoạch chưa chấm điểm, Pháp lý chờ bổ sung thông tin',
  YES_QH_NO_PL: 'Quy hoạch đã chấm, Pháp lý chưa chấm điểm',
  YES_QH_WAIT_PL: 'Quy hoạch đã chấm, Pháp lý chờ bổ sung thông tin'
};

const GRADING_NOTE_VALUES = Object.keys(GRADING_NOTE_LABELS);

const LEGAL_DOCUMENTS = [
  { key: 'legal_document', label: 'Giấy chứng nhận quyền sử dụng đất' },
  { key: 'dkkd_cccd_hkd', label: 'Đăng ký kinh doanh' }
];

const GRADING_BLOCKING_DOC_KEYS = ['legal_document'];

const normalizeText = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

const getCellValue = (value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.value ?? value.label ?? value.name ?? value.code ?? value;
  }
  return value;
};

const parseCustomData = (value) => {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
};

const isNqDirectPayment = (customData) => {
  const custom = parseCustomData(customData);
  const model = normalizeText(getCellValue(custom.mo_hinh_dau_tu));
  const policy = normalizeText(getCellValue(custom.chinh_sach_nq));
  const isNq = model === 'nq' || model === 'nhuong quyen';
  return isNq && policy === 'tra thang';
};

const isLegalDocsRequired = (customData) => !isNqDirectPayment(customData);

const resolveGradingRole = (department) => {
  const dept = normalizeText(department);
  if (!dept) return null;
  if (dept.includes('quy hoach') || dept.includes('cong nghe') || dept.includes('quan he')) return QH_ROLE;
  if (dept.includes('back office') || dept.includes('backoffice')) return PL_ROLE;
  return null;
};

const getUserDepartment = async (userId) => {
  if (!userId) return null;
  const [rows] = await pool.query(
    "SELECT JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS department FROM users WHERE id = ?",
    [userId]
  );
  return rows.length > 0 ? (rows[0].department || null) : null;
};

const getUserGradingProfile = async (userId) => {
  if (!userId) return { department: null, chucVu: null };
  const [rows] = await pool.query('SELECT custom_data FROM users WHERE id = ?', [userId]);
  const custom = rows.length > 0 ? parseCustomData(rows[0].custom_data) : {};
  return { department: custom.department || null, chucVu: custom.chuc_vu || null };
};

// Kế hoạch 87: GĐTTKD được chấm Pháp lý (song song Back Office) — KHÔNG đụng
// resolveGradingRole vì hàm đó nhận diện phòng ban dùng chung cho vai trò
// review/file/task (sửa sẽ đổi cả identity đó).
const resolveEffectiveGradingRole = ({ role, department, chucVu } = {}) => {
  if (!['ADMIN', 'SALES'].includes(role)) return null;
  const direct = resolveGradingRole(department);
  if (direct) return direct;
  let roleKey = null;
  try {
    roleKey = require('./proposalReviewService').resolveRoleKey({ role, department, chucVu });
  } catch { roleKey = null; }
  return roleKey === 'GDTTKD' ? PL_ROLE : null;
};

const normalizeFileEntries = (value) => {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.flatMap((item) => normalizeFileEntries(item));
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? [value] : [];
  if (typeof value === 'object') {
    if (Array.isArray(value.files)) return normalizeFileEntries(value.files);
    const fileId = value.id ?? value.file_id;
    if (fileId !== null && fileId !== undefined && fileId !== '') return [value];
    return Object.keys(value).length > 0 ? [value] : [];
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text || ['[]', '{}', 'null', 'undefined'].includes(text)) return [];
    if ((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}'))) {
      try { return normalizeFileEntries(JSON.parse(text)); } catch { return [value]; }
    }
    return [value];
  }
  return [];
};

const hasFileValue = (value) => normalizeFileEntries(value).length > 0;

const toFileSummaries = (value) => normalizeFileEntries(value).map((item) => {
  if (typeof item === 'object') {
    return {
      id: item.id ?? item.file_id ?? null,
      name: item.original_name || item.name || null,
      mime_type: item.mime_type || item.type || null,
      url: item.url || null
    };
  }
  return { id: item, name: null, mime_type: null, url: null };
});

const getLegalDocsState = (customData) => {
  const custom = parseCustomData(customData);
  const required = isLegalDocsRequired(custom);
  const documents = LEGAL_DOCUMENTS.map((doc) => {
    const files = toFileSummaries(custom[doc.key]);
    return { key: doc.key, label: doc.label, has_file: files.length > 0, files };
  });
  const missing = documents.filter((doc) => !doc.has_file).map((doc) => doc.label);
  const blockingMissing = documents
    .filter((doc) => !doc.has_file && GRADING_BLOCKING_DOC_KEYS.includes(doc.key))
    .map((doc) => doc.label);
  return {
    complete: !required || blockingMissing.length === 0,
    required,
    uploadedComplete: missing.length === 0,
    missing,
    blockingMissing,
    documents
  };
};

const computeGradingStatus = ({ quyHoachScore, phapLyScore, legalDocsComplete }) => {
  const qhDone = quyHoachScore !== null && quyHoachScore !== undefined;
  const plDone = phapLyScore !== null && phapLyScore !== undefined;
  if (qhDone && plDone) return null;
  if (!qhDone && plDone) return 'NO_QH_YES_PL';
  if (!qhDone && !plDone) return legalDocsComplete ? 'NO_QH_NO_PL' : 'NO_QH_WAIT_PL';
  return legalDocsComplete ? 'YES_QH_NO_PL' : 'YES_QH_WAIT_PL';
};

const statusListForTab = (tab) => {
  if (tab === 'pending') return [GRADING_STATUS, 'GDTTKD_EVALUATING', REGRADING_STATUS];
  if (tab === 'completed') return [...DOWNSTREAM_STATUSES, 'CANCELLED'];
  return [...DOWNSTREAM_STATUSES, 'CANCELLED'];
};

const buildScopeClause = (scope, params) => {
  if (!scope || scope.all) return '';
  if (scope.role === 'SALES') {
    const ors = [];
    if (Array.isArray(scope.branchIds) && scope.branchIds.length > 0) {
      ors.push(`p.user_id IN (${scope.branchIds.map(() => '?').join(',')})`);
      params.push(...scope.branchIds.map(Number));
    }
    if (scope.userId) {
      ors.push(`(CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nguoi_phu_trach.id')) AS UNSIGNED) = ? OR CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED) = ?)`);
      params.push(Number(scope.userId), Number(scope.userId));
    }
    if (ors.length === 0) return ' AND 1 = 0';
    return ` AND (${ors.join(' OR ')})`;
  }
  if (scope.role === 'CTV' || scope.role === 'NPP') {
    if (!scope.userId) return ' AND 1 = 0';
    params.push(Number(scope.userId));
    return ' AND p.user_id = ?';
  }
  return '';
};

const mapGradingRow = (row) => {
  const custom = parseCustomData(row.custom_data);
  const legalDocs = getLegalDocsState(custom);
  const qhScore = row.quy_hoach_score === null || row.quy_hoach_score === undefined
    ? null : Number(row.quy_hoach_score);
  const plScore = row.phap_ly_score === null || row.phap_ly_score === undefined
    ? null : Number(row.phap_ly_score);
  const code = row.status === GRADING_STATUS
    ? computeGradingStatus({ quyHoachScore: qhScore, phapLyScore: plScore, legalDocsComplete: legalDocs.complete })
    : (GRADING_NOTE_VALUES.includes(row.note) ? row.note : null);
  return {
    ...row,
    custom_data: custom,
    quy_hoach_score: qhScore,
    phap_ly_score: plScore,
    legal_docs_complete: legalDocs.complete,
    legal_docs_required: legalDocs.required,
    legal_docs_uploaded_complete: legalDocs.uploadedComplete,
    legal_docs_missing: legalDocs.missing,
    legal_docs: legalDocs.documents,
    grading_status: code,
    grading_status_label: code ? (GRADING_NOTE_LABELS[code] || code) : null,
    quy_hoach_regrade_pending: !!row.quy_hoach_regrade_request_id,
    phap_ly_regrade_pending: !!row.phap_ly_regrade_request_id,
    supplement_pending: !!row.supplement_pending,
    quy_hoach_supplement_pending: !!row.quy_hoach_supplement_pending,
    phap_ly_supplement_pending: !!row.phap_ly_supplement_pending,
    quy_hoach_status_label: row.quy_hoach_regrade_request_id
      ? 'Đang chờ Quy hoạch chấm lại'
      : (qhScore === null ? 'Quy hoạch chưa chấm' : 'Quy hoạch đã chấm xong'),
    phap_ly_status_label: row.phap_ly_regrade_request_id
      ? 'Đang chờ Pháp lý chấm lại'
      : (plScore === null ? 'Pháp lý chưa chấm' : 'Pháp lý đã chấm xong')
  };
};

const refreshGradingNotes = async (rows) => {
  const changed = rows.filter((row) => row.status === GRADING_STATUS && (row.note || null) !== (row.grading_status || null));
  if (changed.length === 0) return;
  for (const row of changed) {
    try {
      await pool.query('UPDATE station_proposals SET note = ? WHERE id = ? AND status = ?', [
        row.grading_status || null, row.id, GRADING_STATUS
      ]);
      row.note = row.grading_status || null;
    } catch { /* silent: khong chan hien thi danh sach */ }
  }
};

exports.GRADING_STATUS = GRADING_STATUS;
exports.DOWNSTREAM_STATUSES = DOWNSTREAM_STATUSES;
exports.GRADING_NOTE_LABELS = GRADING_NOTE_LABELS;
exports.GRADING_NOTE_VALUES = GRADING_NOTE_VALUES;
exports.LEGAL_DOCUMENTS = LEGAL_DOCUMENTS;
exports.GRADING_BLOCKING_DOC_KEYS = GRADING_BLOCKING_DOC_KEYS;
exports.resolveGradingRole = resolveGradingRole;
exports.normalizeText = normalizeText;
exports.parseCustomData = parseCustomData;
exports.isLegalDocsRequired = isLegalDocsRequired;
exports.isNqDirectPayment = isNqDirectPayment;
exports.getUserDepartment = getUserDepartment;
exports.getUserGradingProfile = getUserGradingProfile;
exports.resolveEffectiveGradingRole = resolveEffectiveGradingRole;
exports.getLegalDocsState = getLegalDocsState;
exports.normalizeFileEntries = normalizeFileEntries;
exports.toFileSummaries = toFileSummaries;
exports.computeGradingStatus = computeGradingStatus;

exports.listProposals = async ({
  tab = 'all', department = '', search = '', page = 1, limit = 10, scope = {}, filters = {}
} = {}) => {
  const safeTab = ['all', 'pending', 'completed'].includes(tab) ? tab : 'all';
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.max(1, Math.min(200, parseInt(limit, 10) || 10));
  const offset = (safePage - 1) * safeLimit;
  const statuses = statusListForTab(safeTab);
  const where = [];
  const params = [];

  const withoutCancelled = [...new Set(statuses.filter((status) => status !== 'CANCELLED'))];
  if (safeTab === 'pending' && ![QH_ROLE, PL_ROLE, BOTH_ROLE].includes(scope.gradeRole)) where.push('1 = 0');
  if (withoutCancelled.length > 0) {
    const placeholders = withoutCancelled.map(() => '?').join(',');
    let clause = `p.status IN (${placeholders})`;
    params.push(...withoutCancelled);
    if (withoutCancelled.includes('APPROVED')) {
      clause = `(${clause} AND (p.status <> 'APPROVED' OR p.signed_file_id IS NOT NULL))`;
    }
    if (statuses.includes('CANCELLED')) clause = `(${clause} OR p.status = 'CANCELLED')`;
    where.push(clause);
  }

  const dept = safeTab === 'pending' && scope.role !== 'SUPER_ADMIN'
    ? scope.gradeRole : (department || scope.gradeRole || '');
  const qhRegradeExists = `EXISTS (
    SELECT 1 FROM proposal_requests rq
     WHERE rq.proposal_id = p.id AND rq.request_type = 'RE_GRADE' AND rq.status = 'OPEN'
       AND (rq.target_department = 'QH' OR rq.target_title IN ('Quy hoạch', 'Hai phòng chấm điểm'))
  )`;
  const plRegradeExists = `EXISTS (
    SELECT 1 FROM proposal_requests rp
     WHERE rp.proposal_id = p.id AND rp.request_type = 'RE_GRADE' AND rp.status = 'OPEN'
       AND (rp.target_department = 'PL' OR rp.target_title IN ('Pháp lý', 'Hai phòng chấm điểm'))
  )`;
  const supplementExists = `EXISTS (
    SELECT 1 FROM proposal_requests rs
     WHERE rs.proposal_id = p.id AND rs.request_type = 'SUPPLEMENT' AND rs.status = 'OPEN'
  )`;
  const qhSupplementExists = gradingSupplement.blockedSql(QH_ROLE);
  const plSupplementExists = gradingSupplement.blockedSql(PL_ROLE);
  const qhDone = `(p.quy_hoach_score IS NOT NULL AND NOT ${qhRegradeExists})`;
  const plDone = `(p.phap_ly_score IS NOT NULL AND NOT ${plRegradeExists})`;

  if (safeTab === 'pending') {
    if (dept === QH_ROLE) {
      where.push(`(((p.status IN (?, ?, ?) AND p.quy_hoach_score IS NULL) OR (p.status = ? AND ${qhRegradeExists})) AND NOT ${qhSupplementExists})`);
      params.push(GRADING_STATUS, 'GDTTKD_EVALUATING', REGRADING_STATUS, REGRADING_STATUS);
    } else if (dept === PL_ROLE) {
      where.push(`(((p.status IN (?, ?, ?) AND p.phap_ly_score IS NULL) OR (p.status = ? AND ${plRegradeExists})) AND NOT ${plSupplementExists})`);
      params.push(GRADING_STATUS, 'GDTTKD_EVALUATING', REGRADING_STATUS, REGRADING_STATUS);
    } else {
      where.push(`((p.status IN (?, ?, ?) AND ((p.quy_hoach_score IS NULL AND NOT ${qhSupplementExists}) OR (p.phap_ly_score IS NULL AND NOT ${plSupplementExists})))
        OR (p.status = ? AND ((${qhRegradeExists} AND NOT ${qhSupplementExists}) OR (${plRegradeExists} AND NOT ${plSupplementExists}))))`);
      params.push(GRADING_STATUS, 'GDTTKD_EVALUATING', REGRADING_STATUS, REGRADING_STATUS);
    }
  } else if (safeTab === 'completed') {
    if (dept === QH_ROLE) where.push(`(p.status = 'CANCELLED' OR ${qhDone})`);
    else if (dept === PL_ROLE) where.push(`(p.status = 'CANCELLED' OR ${plDone})`);
    else where.push(`(p.status = 'CANCELLED' OR (${qhDone} AND ${plDone}))`);
  }

  if (search) {
    const like = `%${String(search).trim()}%`;
    where.push('(p.ma_de_xuat_gen LIKE ? OR p.owner_name LIKE ? OR p.owner_phone LIKE ? OR p.address LIKE ? OR u.full_name LIKE ?)');
    params.push(like, like, like, like, like);
  }

  const { addProposalAdvancedFilters } = require('../utils/proposalAdvancedFilters');
  await addProposalAdvancedFilters(where, params, filters);

  const scoped = buildScopeClause(scope, params);
  const whereClause = `WHERE ${where.length > 0 ? where.join(' AND ') : '1 = 1'}${scoped}`;

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total
     FROM station_proposals p
     LEFT JOIN users u ON u.id = p.user_id
     ${whereClause}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  const [rows] = await pool.query(
    `SELECT p.*, p.ma_de_xuat_gen AS ma_de_xuat, u.full_name AS user_name, u.email AS user_email,
            JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.department')) AS owner_department,
            u.parent_id AS manager_user_id, manager.full_name AS manager_name,
            (SELECT rq.id FROM proposal_requests rq
              WHERE rq.proposal_id = p.id AND rq.request_type = 'RE_GRADE' AND rq.status = 'OPEN'
                AND (rq.target_department = 'QH' OR rq.target_title IN ('Quy hoạch', 'Hai phòng chấm điểm'))
              ORDER BY rq.created_at DESC, rq.id DESC LIMIT 1) AS quy_hoach_regrade_request_id,
            (SELECT rq.description FROM proposal_requests rq
              WHERE rq.proposal_id = p.id AND rq.request_type = 'RE_GRADE' AND rq.status = 'OPEN'
                AND (rq.target_department = 'QH' OR rq.target_title IN ('Quy hoạch', 'Hai phòng chấm điểm'))
              ORDER BY rq.created_at DESC, rq.id DESC LIMIT 1) AS quy_hoach_regrade_description,
            (SELECT rp.id FROM proposal_requests rp
              WHERE rp.proposal_id = p.id AND rp.request_type = 'RE_GRADE' AND rp.status = 'OPEN'
                AND (rp.target_department = 'PL' OR rp.target_title IN ('Pháp lý', 'Hai phòng chấm điểm'))
              ORDER BY rp.created_at DESC, rp.id DESC LIMIT 1) AS phap_ly_regrade_request_id,
            (SELECT rp.description FROM proposal_requests rp
              WHERE rp.proposal_id = p.id AND rp.request_type = 'RE_GRADE' AND rp.status = 'OPEN'
                AND (rp.target_department = 'PL' OR rp.target_title IN ('Pháp lý', 'Hai phòng chấm điểm'))
              ORDER BY rp.created_at DESC, rp.id DESC LIMIT 1) AS phap_ly_regrade_description,
            (SELECT MAX(rt.created_at) FROM proposal_requests rt
              WHERE rt.proposal_id = p.id AND rt.request_type = 'RE_GRADE' AND rt.status = 'OPEN') AS grading_task_created_at,
            ${supplementExists} AS supplement_pending,
            ${qhSupplementExists} AS quy_hoach_supplement_pending,
            ${plSupplementExists} AS phap_ly_supplement_pending
     FROM station_proposals p
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN users manager ON manager.id = u.parent_id
     ${whereClause}
     ORDER BY ${safeTab === 'pending' ? 'COALESCE(grading_task_created_at, p.created_at) ASC, p.id ASC' : 'p.updated_at DESC, p.id DESC'}
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, offset]
  );

  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const merged = rows.map((row) => dynamicUtils.mergeData(row, fieldDefs)).map(mapGradingRow);
  await refreshGradingNotes(merged);

  return {
    proposals: merged,
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) }
  };
};

  const loadDisplayConfig = async () => {
    const [rows] = await pool.query('SELECT `value` FROM proposal_lifecycle_configs WHERE `key` = ? LIMIT 1', [DISPLAY_CONFIG_KEY]);
    if (!rows[0]?.value) return {};
    try {
      const value = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
      return value && typeof value === 'object' ? value : {};
    } catch {
      return {};
    }
  };

  const loadDetailProposal = async (id, scope = {}) => {
    const proposalId = Number(id);
    if (!Number.isInteger(proposalId) || proposalId <= 0) throw Object.assign(new Error('Đề xuất không hợp lệ'), { statusCode: 400 });
    const params = [proposalId];
    let scopeClause = '';
    if (!scope.all && scope.role === 'SALES') {
      const ids = Array.isArray(scope.branchIds) ? scope.branchIds.map(Number) : [];
      if (!ids.includes(Number(scope.userId))) ids.push(Number(scope.userId));
      if (!ids.length) throw Object.assign(new Error('Bạn không có quyền xem đề xuất này'), { statusCode: 403 });
      scopeClause = ` AND p.user_id IN (${ids.map(() => '?').join(',')})`;
      params.push(...ids);
    } else if (!scope.all && ['CTV', 'NPP'].includes(scope.role)) {
      scopeClause = ' AND p.user_id = ?';
      params.push(Number(scope.userId));
    }
    const [rows] = await pool.query(
      `SELECT p.*, p.ma_de_xuat_gen AS ma_de_xuat, u.full_name AS user_name,
              (SELECT rq.id FROM proposal_requests rq WHERE rq.proposal_id = p.id
                 AND rq.request_type = 'RE_GRADE' AND rq.status = 'OPEN'
                 AND (rq.target_department = 'QH' OR rq.target_title IN ('Quy hoạch', 'Hai phòng chấm điểm'))
                 ORDER BY rq.created_at DESC, rq.id DESC LIMIT 1) AS quy_hoach_regrade_request_id,
              (SELECT rq.description FROM proposal_requests rq WHERE rq.proposal_id = p.id
                 AND rq.request_type = 'RE_GRADE' AND rq.status = 'OPEN'
                 AND (rq.target_department = 'QH' OR rq.target_title IN ('Quy hoạch', 'Hai phòng chấm điểm'))
                 ORDER BY rq.created_at DESC, rq.id DESC LIMIT 1) AS quy_hoach_regrade_description,
              (SELECT rp.id FROM proposal_requests rp WHERE rp.proposal_id = p.id
                 AND rp.request_type = 'RE_GRADE' AND rp.status = 'OPEN'
                 AND (rp.target_department = 'PL' OR rp.target_title IN ('Pháp lý', 'Hai phòng chấm điểm'))
                 ORDER BY rp.created_at DESC, rp.id DESC LIMIT 1) AS phap_ly_regrade_request_id,
              (SELECT rp.description FROM proposal_requests rp WHERE rp.proposal_id = p.id
                 AND rp.request_type = 'RE_GRADE' AND rp.status = 'OPEN'
                 AND (rp.target_department = 'PL' OR rp.target_title IN ('Pháp lý', 'Hai phòng chấm điểm'))
                 ORDER BY rp.created_at DESC, rp.id DESC LIMIT 1) AS phap_ly_regrade_description
         FROM station_proposals p LEFT JOIN users u ON u.id = p.user_id
        WHERE p.id = ?${scopeClause}`,
      params
    );
    if (!rows.length) throw Object.assign(new Error('Không tìm thấy đề xuất hoặc bạn không có quyền xem đề xuất này'), { statusCode: 404 });
    return rows[0];
  };

  exports.assertDetailReadAccess = async (id, user) => {
    await loadDetailProposal(id, await require('../danh-gia-quy-hoach/services/proposalGradingScope')(user));
  };

  exports.getProposalDetail = async (id, scope = {}) => {
    const row = await loadDetailProposal(id, scope);
    const proposalId = Number(id);
    const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
    const proposal = mapGradingRow(dynamicUtils.mergeData(row, fieldDefs));
    const [requests] = await pool.query(
      `SELECT id, request_type, description, target_department, target_title, target_user_id, status, created_at, note,
              grading_supplement_parts, grading_supplement_version
         FROM proposal_requests
        WHERE proposal_id = ? AND status = 'OPEN' AND request_type IN ('SUPPLEMENT', 'UPDATE_INFO', 'RE_GRADE')
        ORDER BY created_at ASC, id ASC`,
      [proposalId]
    );
    const supplements = requests.filter((request) => request.request_type === 'SUPPLEMENT');
    const qhBlocked = gradingSupplement.isBlocked(supplements, QH_ROLE);
    const plBlocked = gradingSupplement.isBlocked(supplements, PL_ROLE);
    const canQH = scope.gradeRole === BOTH_ROLE || scope.gradeRole === QH_ROLE;
    const canPL = scope.gradeRole === BOTH_ROLE || scope.gradeRole === PL_ROLE;
    const supplementStatus = ['GRADING', 'GDTTKD_EVALUATING', 'RE_GRADING'].includes(proposal.status);
    const canRequestQH = canQH && !qhBlocked && supplementStatus
      && (proposal.quy_hoach_score === null || (proposal.status === 'RE_GRADING' && proposal.quy_hoach_regrade_pending));
    const canRequestPL = canPL && !plBlocked && supplementStatus
      && (proposal.phap_ly_score === null || (proposal.status === 'RE_GRADING' && proposal.phap_ly_regrade_pending));
    const config = await loadDisplayConfig();
    const progress = await require('./proposalProgressService').getProgress(proposalId);
    return {
      proposal,
      fieldDefinitions: fieldDefs,
      displayConfig: config,
      requests,
      progress,
      step: proposal.status === REGRADING_STATUS ? 'regrading' : 'grading',
      permissions: {
        canGradeQH: !qhBlocked && ['GRADING', 'GDTTKD_EVALUATING', 'DESIGNING', 'RE_GRADING', 'RE_GDTTKD_EVALUATING'].includes(proposal.status) && canQH,
        canGradePL: !plBlocked && ['GRADING', 'GDTTKD_EVALUATING', 'DESIGNING', 'RE_GRADING', 'RE_GDTTKD_EVALUATING'].includes(proposal.status) && canPL,
        canConfigure: scope.role === 'SUPER_ADMIN',
        canRequestSupplement: canRequestQH || canRequestPL,
        canRequestSupplementQH: canRequestQH,
        canRequestSupplementPL: canRequestPL
      }
    };
  };

  exports.getDisplayConfig = loadDisplayConfig;

  exports.saveDisplayConfig = async (config, fieldDefinitions) => {
    const validKeys = new Set(fieldDefinitions.map((field) => field.key));
    const clean = {};
    for (const step of ['grading', 'regrading']) {
      const keys = Array.isArray(config?.[step]) ? config[step] : [];
      clean[step] = [...new Set(keys.filter((key) => validKeys.has(key)))];
    }
    await pool.query(
      'INSERT INTO proposal_lifecycle_configs (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), updated_at = CURRENT_TIMESTAMP',
      [DISPLAY_CONFIG_KEY, JSON.stringify(clean)]
    );
    return clean;
  };

  exports.requestSupplement = async ({ id, user, gradeRole, department, reason, ip } = {}) => {
    const proposalId = Number(id);
    const cleanReason = String(reason || '').trim();
    if (!Number.isInteger(proposalId) || proposalId <= 0) {
      throw Object.assign(new Error('Đề xuất không hợp lệ'), { statusCode: 400 });
    }
    if (cleanReason.length < 3 || cleanReason.length > 5000) {
      throw Object.assign(new Error('Vui lòng mô tả thông tin cần bổ sung (3–5000 ký tự)'), { statusCode: 400 });
    }
    if (!['QH', 'PL', BOTH_ROLE].includes(gradeRole)) {
      throw Object.assign(new Error('Bạn không có quyền yêu cầu bổ sung thông tin'), { statusCode: 403 });
    }
    const target = gradeRole === BOTH_ROLE ? department : gradeRole;
    if (!gradingSupplement.DEPARTMENTS.includes(target) || (department && department !== target)) {
      throw Object.assign(new Error('Vui lòng chọn phòng yêu cầu bổ sung hợp lệ'), { statusCode: 400 });
    }
    const notificationService = require('../../notifications/services/notificationService');
    const actorName = (await notificationService.getUserName(user.id)) || 'Hệ thống';
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query(
        'SELECT id, status, user_id, custom_data, quy_hoach_score, phap_ly_score FROM station_proposals WHERE id = ? FOR UPDATE',
        [proposalId]
      );
      const proposal = rows[0];
      if (!proposal) throw Object.assign(new Error('Không tìm thấy đề xuất'), { statusCode: 404 });
      if (!['GRADING', 'GDTTKD_EVALUATING', 'RE_GRADING'].includes(proposal.status)) {
        throw Object.assign(new Error('Đề xuất không còn ở bước chấm điểm'), { statusCode: 409 });
      }
      if (!proposal.user_id) {
        throw Object.assign(new Error('Đề xuất chưa có người nhận yêu cầu bổ sung'), { statusCode: 400 });
      }
      const [requests] = await connection.query(
        `SELECT id, grading_supplement_parts, grading_supplement_version
           FROM proposal_requests WHERE proposal_id = ? AND request_type = 'SUPPLEMENT' AND status = 'OPEN'
           FOR UPDATE`, [proposalId]
      );
      if (gradingSupplement.isBlocked(requests, target)) {
        throw Object.assign(new Error('Phòng này đang chờ hoàn thành yêu cầu bổ sung'), { statusCode: 409 });
      }
      const score = target === QH_ROLE ? proposal.quy_hoach_score : proposal.phap_ly_score;
      if (score !== null && score !== undefined) {
        const [regrade] = await connection.query(
          `SELECT target_department, target_title FROM proposal_requests
           WHERE proposal_id = ? AND request_type = 'RE_GRADE' AND status = 'OPEN'`, [proposalId]
        );
        const hasTask = proposal.status === 'RE_GRADING' && regrade.some((item) => {
          const title = normalizeText(item.target_title);
          return item.target_department === target || title.includes('hai phong')
            || (target === QH_ROLE ? title.includes('quy hoach') : title.includes('phap ly'));
        });
        if (!hasTask) throw Object.assign(new Error('Phòng này không còn việc chấm điểm'), { statusCode: 409 });
      }
      if (requests.length > 1) {
        throw Object.assign(new Error('Có nhiều yêu cầu bổ sung đang mở; hãy hoàn thành các yêu cầu trước'), { statusCode: 409 });
      }
      const existing = requests[0];
      const parts = existing ? gradingSupplement.parseParts(existing.grading_supplement_parts) : {};
      parts[target] = { reason: cleanReason, requested_by: Number(user.id) };
      const description = gradingSupplement.formatDescription(parts);
      let requestId;
      if (existing) {
        requestId = existing.id;
        await connection.query(
          `UPDATE proposal_requests SET description = ?, grading_supplement_parts = ?,
             grading_supplement_version = grading_supplement_version + 1 WHERE id = ?`,
          [description, JSON.stringify(parts), requestId]
        );
      } else {
        const [counts] = await connection.query(
          "SELECT COUNT(*) AS n FROM proposal_requests WHERE proposal_id = ? AND request_type = 'SUPPLEMENT'",
          [proposalId]
        );
        const [result] = await connection.query(
          `INSERT INTO proposal_requests
            (proposal_id, request_type, description, requested_by, previous_status, current_status,
             target_user_id, target_title, round_no, status, grading_supplement_parts, grading_supplement_version)
           VALUES (?, 'SUPPLEMENT', ?, ?, ?, ?, ?, 'Người đề xuất', ?, 'OPEN', ?, 1)`,
          [proposalId, description, user.id, proposal.status, proposal.status, proposal.user_id,
            Number(counts[0].n) + 1, JSON.stringify(parts)]
        );
        requestId = result.insertId;
      }
      await require('./proposalLifecycle').logActivity({
        proposalId, action: 'grading_supplement_requested', fromStatus: proposal.status, toStatus: proposal.status,
        changedFields: { supplement_request: { label: gradingSupplement.LABELS[target], old: '', new: cleanReason } },
        actorId: user.id, actorRole: user.role, source: 'user', ip, connection
      });
      await notificationService.create({
        userId: proposal.user_id, type: 'INFO_REOPENED', title: 'Yêu cầu bổ sung thông tin đề xuất',
        message: notificationService.statusMessage({
          code: notificationService.proposalCode(proposal.custom_data, proposalId), actorName,
          status: proposal.status, actionLabel: `Yêu cầu bổ sung (${gradingSupplement.LABELS[target]})`, reason: cleanReason
        }),
        entityType: 'station_proposals', entityId: proposalId, createdBy: user.id
      }, connection);
      await connection.commit();
      return { id: proposalId, requestId, status: proposal.status };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  };

const parseScore = (value, label) => {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 3) {
    const error = new Error(`${label} phải là số nguyên từ 0 đến 3`);
    error.statusCode = 400;
    throw error;
  }
  return num;
};

const parseNote = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text.slice(0, 5000);
};

exports.updateGrading = async ({ id, userId, userRole, gradeRole, payload = {} } = {}) => {
  if (!['SUPER_ADMIN', 'ADMIN', 'SALES'].includes(userRole)) {
    throw Object.assign(new Error('Chỉ nhân sự phòng Quy hoạch hoặc Back Office được chấm điểm'), { statusCode: 403 });
  }
  const proposalId = Number(id);
  if (!Number.isInteger(proposalId) || proposalId <= 0) {
    const error = new Error('Đề xuất không hợp lệ');
    error.statusCode = 400;
    throw error;
  }

  const role = userRole === 'SUPER_ADMIN'
    ? BOTH_ROLE
    : (gradeRole || resolveEffectiveGradingRole({
      role: userRole,
      ...(await getUserGradingProfile(userId))
    }));
  const canQH = role === BOTH_ROLE || role === QH_ROLE;
  const canPL = role === BOTH_ROLE || role === PL_ROLE;
  if (!canQH && !canPL) {
    const error = new Error('Tài khoản không thuộc phòng Quy hoạch hoặc Back Office');
    error.statusCode = 403;
    throw error;
  }

  const connection = await pool.getConnection();
  let committed = false;
  let released = false;
  try {
  await connection.beginTransaction();
  const [rows] = await connection.query(
    `SELECT id, status, note, review_level, quy_hoach_score, quy_hoach_note, phap_ly_score, phap_ly_note, custom_data
     FROM station_proposals WHERE id = ? FOR UPDATE`,
    [proposalId]
  );
  if (rows.length === 0) {
    const error = new Error('Không tìm thấy đề xuất');
    error.statusCode = 404;
    throw error;
  }
  const current = rows[0];
  if (![GRADING_STATUS, 'GDTTKD_EVALUATING', REGRADING_STATUS, 'DESIGNING'].includes(current.status)) {
    const error = new Error('Chỉ được chấm điểm khi đề xuất đang ở bước chấm điểm');
    error.statusCode = 400;
    throw error;
  }
  const isGrading = current.status === GRADING_STATUS;
  const isGdttkdEvaluating = current.status === 'GDTTKD_EVALUATING';
  const isReGrading = current.status === REGRADING_STATUS;
  const isDesigning = current.status === 'DESIGNING';

  const hasQHFields = Object.prototype.hasOwnProperty.call(payload, 'quy_hoach_score')
    || Object.prototype.hasOwnProperty.call(payload, 'quy_hoach_note');
  const hasPLFields = Object.prototype.hasOwnProperty.call(payload, 'phap_ly_score')
    || Object.prototype.hasOwnProperty.call(payload, 'phap_ly_note');
  const hasQHScore = Object.prototype.hasOwnProperty.call(payload, 'quy_hoach_score');
  const hasPLScore = Object.prototype.hasOwnProperty.call(payload, 'phap_ly_score');
  if ((hasQHFields && !canQH) || (hasPLFields && !canPL)) {
    const error = new Error('Bạn không có quyền cập nhật điểm của phòng ban khác');
    error.statusCode = 403;
    throw error;
  }

  const [supplementRows] = await connection.query(
    "SELECT grading_supplement_parts FROM proposal_requests WHERE proposal_id = ? AND request_type = 'SUPPLEMENT' AND status = 'OPEN' FOR UPDATE",
    [proposalId]
  );
  if ((hasQHFields && gradingSupplement.isBlocked(supplementRows, QH_ROLE))
    || (hasPLFields && gradingSupplement.isBlocked(supplementRows, PL_ROLE))) {
    const error = new Error('Phòng này đang chờ hoàn thành yêu cầu bổ sung thông tin');
    error.statusCode = 400;
    throw error;
  }
  let activeRegradeRequests = [];
  const activeDepartments = new Set();
  if (isReGrading) {
    const [requestRows] = await connection.query(
      `SELECT id, target_department, target_title, description, requested_by,
              previous_status, current_status, round_no, note
         FROM proposal_requests
        WHERE proposal_id = ? AND request_type = 'RE_GRADE' AND status = 'OPEN'`,
      [proposalId]
    );
    activeRegradeRequests = requestRows.filter((request) => {
      const target = normalizeText(request.target_department);
      const title = normalizeText(request.target_title);
      return (target === 'qh' || title.includes('quy hoach') || title.includes('hai phong'))
        || (target === 'pl' || title.includes('phap ly') || title.includes('hai phong'));
    });
    activeRegradeRequests.forEach((request) => {
      const target = normalizeText(request.target_department);
      const title = normalizeText(request.target_title);
      if (target === 'qh' || title.includes('quy hoach') || title.includes('hai phong')) activeDepartments.add(QH_ROLE);
      if (target === 'pl' || title.includes('phap ly') || title.includes('hai phong')) activeDepartments.add(PL_ROLE);
    });
    if (!hasQHFields && !hasPLFields) {
      const error = new Error('Vui lòng nhập điểm của phòng được yêu cầu chấm lại');
      error.statusCode = 400;
      throw error;
    }
    if ((hasQHFields && !hasQHScore) || (hasPLFields && !hasPLScore)) {
      const error = new Error('Chấm lại phải gửi điểm mới của phòng được yêu cầu');
      error.statusCode = 400;
      throw error;
    }
  }

  const qhScoreMissing = current.quy_hoach_score === null || current.quy_hoach_score === undefined;
  const plScoreMissing = current.phap_ly_score === null || current.phap_ly_score === undefined;
  const canSubmitQH = isGrading
    || isDesigning
    || ((isGdttkdEvaluating || isReGrading) && (qhScoreMissing || true))
    || (isReGrading && activeDepartments.has(QH_ROLE));
  const canSubmitPL = isGrading
    || isDesigning
    || ((isGdttkdEvaluating || isReGrading) && (plScoreMissing || true))
    || (isReGrading && activeDepartments.has(PL_ROLE));
  if ((hasQHFields && (!canQH || !canSubmitQH)) || (hasPLFields && (!canPL || !canSubmitPL))) {
    const error = new Error('Chỉ được chấm phòng chưa có điểm hoặc phòng đang có yêu cầu chấm lại');
    error.statusCode = 403;
    throw error;
  }
  if (isReGrading && activeDepartments.size === 0 && !qhScoreMissing && !plScoreMissing) {
    const error = new Error('Không còn yêu cầu chấm lại đang mở cho đề xuất này');
    error.statusCode = 400;
    throw error;
  }

  const legalDocs = getLegalDocsState(current.custom_data);
  const updates = [];
  const params = [];
  const changedFields = {};

  let nextQH = current.quy_hoach_score === null || current.quy_hoach_score === undefined
    ? null : Number(current.quy_hoach_score);
  let nextPL = current.phap_ly_score === null || current.phap_ly_score === undefined
    ? null : Number(current.phap_ly_score);

  if (Object.prototype.hasOwnProperty.call(payload, 'quy_hoach_score')) {
    const score = parseScore(payload.quy_hoach_score, 'Điểm Quy hoạch');
    updates.push('quy_hoach_score = ?');
    params.push(score);
    changedFields.quy_hoach_score = { label: 'Quy hoạch chấm điểm', old: nextQH, new: score };
    nextQH = score;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'quy_hoach_note')) {
    const note = parseNote(payload.quy_hoach_note);
    updates.push('quy_hoach_note = ?');
    params.push(note);
    changedFields.quy_hoach_note = { label: 'Quy hoạch đánh giá', old: current.quy_hoach_note || '', new: note || '' };
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'phap_ly_score')) {
    const score = parseScore(payload.phap_ly_score, 'Điểm Pháp lý');
    if (score !== null && !legalDocs.complete) {
      const error = new Error(`Chưa đủ hồ sơ pháp lý: ${legalDocs.blockingMissing.join(', ')}`);
      error.statusCode = 400;
      throw error;
    }
    updates.push('phap_ly_score = ?');
    params.push(score);
    changedFields.phap_ly_score = { label: 'Pháp lý chấm điểm', old: nextPL, new: score };
    nextPL = score;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'phap_ly_note')) {
    const note = parseNote(payload.phap_ly_note);
    updates.push('phap_ly_note = ?');
    params.push(note);
    changedFields.phap_ly_note = { label: 'Pháp lý đánh giá', old: current.phap_ly_note || '', new: note || '' };
  }

  if (updates.length === 0) {
    const error = new Error('Không có dữ liệu đánh giá để cập nhật');
    error.statusCode = 400;
    throw error;
  }

  let nextNote = current.note;
  if (isGrading) {
    nextNote = computeGradingStatus({
      quyHoachScore: nextQH,
      phapLyScore: nextPL,
      legalDocsComplete: legalDocs.complete
    });
    updates.push('note = ?');
    params.push(nextNote);
  }

  updates.push('updated_at = NOW()');
  params.push(proposalId);
  await connection.query(
    `UPDATE station_proposals SET ${updates.join(', ')} WHERE id = ?`,
    params
  );

  if (isReGrading) {
    const sharedRequests = activeRegradeRequests.filter((request) =>
      normalizeText(request.target_title).includes('hai phong')
    );
    const targetedRequests = activeRegradeRequests.filter((request) => !sharedRequests.includes(request));
    const requestTargetsDepartment = (request, department) => {
      const target = normalizeText(request.target_department);
      const title = normalizeText(request.target_title);
      return department === 'QH'
        ? target === 'qh' || title.includes('quy hoach')
        : target === 'pl' || title.includes('phap ly');
    };
    const shouldCancelShared = nextQH === 0 || nextPL === 0;
    const requestService = require('./proposalRequestService');

    for (const request of sharedRequests) {
      await connection.query(
        `UPDATE proposal_requests SET status = ?, resolved_by = ?, resolved_at = NOW(),
                resolution_note = ? WHERE id = ? AND status = 'OPEN'`,
        [
          shouldCancelShared ? 'CANCELLED' : 'DONE',
          userId || null,
          shouldCancelShared ? 'Đề xuất bị hủy sau khi chấm điểm' : 'Đã chuyển yêu cầu cũ thành công việc riêng theo phòng',
          request.id
        ]
      );

      if (shouldCancelShared) continue;
      for (const target of [
        { department: 'QH', title: 'Quy hoạch', submitted: hasQHScore },
        { department: 'PL', title: 'Pháp lý', submitted: hasPLScore }
      ]) {
        if (target.submitted || targetedRequests.some((request) => requestTargetsDepartment(request, target.department))) continue;
        await requestService.createRequest({
          proposalId,
          type: 'RE_GRADE',
          description: request.description,
          requestedBy: request.requested_by,
          previousStatus: request.previous_status,
          currentStatus: request.current_status || REGRADING_STATUS,
          targetDepartment: target.department,
          targetTitle: target.title,
          note: request.note,
          roundNo: request.round_no,
          connection
        });
      }
    }

    const resolvedRequestIds = activeRegradeRequests
      .filter((request) => !sharedRequests.includes(request)
        && ((hasQHScore && requestTargetsDepartment(request, 'QH'))
          || (hasPLScore && requestTargetsDepartment(request, 'PL'))))
      .map((request) => Number(request.id));
    if (resolvedRequestIds.length) {
      await connection.query(
        `UPDATE proposal_requests SET status = 'DONE', resolved_by = ?, resolved_at = NOW(),
                resolution_note = 'Đã cập nhật kết quả chấm điểm lại'
          WHERE id IN (${resolvedRequestIds.map(() => '?').join(',')}) AND status = 'OPEN'`,
        [userId || null, ...resolvedRequestIds]
      );
    }
  }

  await connection.commit();
  committed = true;
  connection.release();
  released = true;
  const proposalLifecycle = require('./proposalLifecycle');
  await proposalLifecycle.logActivity({
    proposalId,
    action: 'grading_updated',
    fromStatus: current.status,
    toStatus: current.status,
    changedFields,
    actorId: userId || null,
    actorRole: userRole || null,
    source: 'user'
  });

  let transition = null;
  let transitionError = null;
  let reviewRequestError = null;
  let nextReviewLevel = current.review_level === null || current.review_level === undefined
    ? null : Number(current.review_level);
  if (isGrading || isGdttkdEvaluating || isReGrading || isDesigning) {
    let target = null;
    let reason = null;
    let hasOpenRegrade = false;
    if (isReGrading) {
      const [openRows] = await pool.query(
        "SELECT COUNT(*) AS n FROM proposal_requests WHERE proposal_id = ? AND request_type = 'RE_GRADE' AND status = 'OPEN'",
        [proposalId]
      );
      hasOpenRegrade = Number(openRows[0]?.n || 0) > 0;
    }
    if (nextQH === 0 || nextPL === 0) {
      target = 'CANCELLED';
      reason = nextQH === 0 && nextPL === 0
        ? 'Điểm Quy hoạch và Pháp lý đều bằng 0'
        : nextQH === 0
          ? 'Điểm Quy hoạch bằng 0'
          : 'Điểm Pháp lý bằng 0';
    } else if (!hasOpenRegrade && nextQH !== null && nextPL !== null) {
      const total = nextQH + nextPL;
      if (total >= 5 || (nextQH === 2 && nextPL === 2)) {
        target = isNqDirectPayment(current.custom_data)
          ? 'PROPOSAL_REPORT_CREATING'
          : 'DESIGNING';
        reason = `Điểm Quy hoạch + Pháp lý đạt ${total}/6${
          target === 'PROPOSAL_REPORT_CREATING' ? ', nhượng quyền trả thẳng 100% nên bỏ qua đánh giá layout' : ''
        }`;
      } else if (isReGrading) {
        target = 'RE_GDTTKD_EVALUATING';
        reason = `Điểm Quy hoạch + Pháp lý đạt ${total}/6, cần GĐTTKD xem xét lại`;
      } else if (isGrading || isDesigning) {
        target = 'GDTTKD_EVALUATING';
        reason = `Điểm Quy hoạch + Pháp lý đạt ${total}/6, cần GĐTTKD đánh giá`;
      }
    } else if (
      (isGrading || isDesigning) &&
      ((nextQH === 1 && nextPL === null) || (nextPL === 1 && nextQH === null))
    ) {
      target = 'GDTTKD_EVALUATING';
      reason = 'Một phòng chấm 1 điểm; chuyển GĐTTKD xem xét trong khi chờ phòng còn lại chấm điểm';
    }

    if (target) {
      try {
        let expectedStatus = current.status;
        let expectedScores = { quyHoachScore: nextQH, phapLyScore: nextPL };
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            transition = await proposalLifecycle.transition(proposalId, target, {
              reason, actorId: userId || null, actorRole: userRole || null, source: 'system_auto',
              expectedFromStatus: expectedStatus, expectedGrading: expectedScores
            });
            break;
          } catch (error) {
            if (error.statusCode !== 409 || target !== 'CANCELLED' || attempt === 2) throw error;
            const [latestRows] = await pool.query(
              'SELECT status, quy_hoach_score, phap_ly_score FROM station_proposals WHERE id = ?', [proposalId]
            );
            const latest = latestRows[0];
            if (latest?.status === 'CANCELLED') {
              transition = { id: proposalId, status: 'CANCELLED', unchanged: true };
              break;
            }
            if (!latest || !['GRADING', 'GDTTKD_EVALUATING', 'RE_GRADING', 'RE_GDTTKD_EVALUATING', 'DESIGNING'].includes(latest.status)
              || ![latest.quy_hoach_score, latest.phap_ly_score].some((score) => score != null && Number(score) === 0)) throw error;
            expectedStatus = latest.status;
            expectedScores = {
              quyHoachScore: latest.quy_hoach_score == null ? null : Number(latest.quy_hoach_score),
              phapLyScore: latest.phap_ly_score == null ? null : Number(latest.phap_ly_score)
            };
          }
        }
        if (target === 'CANCELLED') {
          await require('./proposalRequestService').closeRequests(
            proposalId,
            ['RE_GRADE', 'SUPPLEMENT'],
            { resolvedBy: userId || null, status: 'CANCELLED' }
          );
        }
        if (['DESIGNING', 'PROPOSAL_REPORT_CREATING'].includes(target)) {
          await require('./proposalRequestService').closeRequests(
            proposalId,
            ['RE_GRADE'],
            { resolvedBy: userId || null }
          );
        }

        const reviewLevelForTarget = ['DESIGNING', 'PROPOSAL_REPORT_CREATING', 'CANCELLED'].includes(target)
          ? null
          : (target === 'RE_GDTTKD_EVALUATING' ? 2 : 1);
        const currentReviewLevel = current.review_level === null || current.review_level === undefined
          ? null : Number(current.review_level);
        nextReviewLevel = reviewLevelForTarget;
        if (currentReviewLevel !== reviewLevelForTarget) {
          const [reviewUpdate] = await pool.query(
            'UPDATE station_proposals SET review_level = ? WHERE id = ? AND status = ?',
            [reviewLevelForTarget, proposalId, target]
          );
          if (reviewUpdate.affectedRows) {
            await proposalLifecycle.logActivity({
              proposalId,
              action: 'review_level_changed',
              fromStatus: current.status,
              toStatus: target,
              changedFields: {
                review_level: { label: 'Mức độ xem xét', old: current.review_level ?? '', new: reviewLevelForTarget }
              },
              actorId: userId || null,
              actorRole: userRole || null,
              source: 'system_auto'
            });
          }
        }
      } catch (error) {
        transitionError = error.message || 'Không chuyển được trạng thái tự động';
      }
    }
  }

  const finalStatus = transition ? transition.status : current.status;
  if (finalStatus === 'GDTTKD_EVALUATING') {
    const requestService = require('./proposalRequestService');
    let taskConnection;
    try {
      taskConnection = await pool.getConnection();
      await taskConnection.beginTransaction();
      const [latestRows] = await taskConnection.query(
        'SELECT id, status, quy_hoach_score, phap_ly_score FROM station_proposals WHERE id = ? FOR UPDATE',
        [proposalId]
      );
      const latest = latestRows[0];
      if (latest?.status === 'GDTTKD_EVALUATING') {
        const qh = latest.quy_hoach_score == null ? null : Number(latest.quy_hoach_score);
        const pl = latest.phap_ly_score == null ? null : Number(latest.phap_ly_score);
        const scoreLabel = (score) => score === null ? 'Chưa chấm' : `${score}/3`;
        const note = `Quy hoạch: ${scoreLabel(qh)} · Pháp lý: ${scoreLabel(pl)}`;
        const bothScored = qh !== null && pl !== null;
        const description = bothScored
          ? `Đề xuất đạt ${qh + pl}/6 điểm, cần Giám đốc Trung tâm Kinh doanh đánh giá.`
          : (qh === 1 || pl === 1)
            ? 'Một phòng chấm 1 điểm; phòng còn lại vẫn cần hoàn thành phần việc.'
            : 'Đã có kết quả chấm từ một phòng; phòng còn lại vẫn cần hoàn thành phần việc.';
        const [existingRequests] = await taskConnection.query(
          `SELECT id FROM proposal_requests
            WHERE proposal_id = ? AND request_type = 'RE_GRADE' AND status = 'OPEN'
              AND target_title = 'Giám đốc Trung tâm Kinh doanh'
            ORDER BY id DESC LIMIT 1`,
          [proposalId]
        );
        if (existingRequests.length > 0) {
          await taskConnection.query(
            `UPDATE proposal_requests
                SET description = ?, note = ?, current_status = 'GDTTKD_EVALUATING'
              WHERE id = ? AND status = 'OPEN'`,
            [description, note, existingRequests[0].id]
          );
        } else {
          await requestService.createRequest({
            proposalId,
            type: 'RE_GRADE',
            description,
            requestedBy: userId || null,
            previousStatus: isGrading ? GRADING_STATUS : current.status,
            currentStatus: 'GDTTKD_EVALUATING',
            targetTitle: 'Giám đốc Trung tâm Kinh doanh',
            note,
            connection: taskConnection
          });
        }
      }
      await taskConnection.commit();
    } catch (error) {
      if (taskConnection) await taskConnection.rollback();
      reviewRequestError = error.message || 'Không tạo/cập nhật được yêu cầu GĐTTKD';
    } finally {
      if (taskConnection) taskConnection.release();
    }
  }

  return {
    id: proposalId,
    status: finalStatus,
    quy_hoach_score: nextQH,
    phap_ly_score: nextPL,
    note: nextNote,
    review_level: nextReviewLevel,
    grading_status: nextNote,
    grading_status_label: nextNote ? (GRADING_NOTE_LABELS[nextNote] || nextNote) : null,
    legal_docs_complete: legalDocs.complete,
    legal_docs_required: legalDocs.required,
    legal_docs_uploaded_complete: legalDocs.uploadedComplete,
    legal_docs_missing: legalDocs.missing,
    legal_docs: legalDocs.documents,
    transition,
    transitionError,
    reviewRequestError
  };
  } catch (error) {
    if (!committed) await connection.rollback();
    throw error;
  } finally {
    if (!released) connection.release();
  }
};

exports.syncNoteForProposal = async (id) => {
  const [rows] = await pool.query(
    `SELECT id, status, note, quy_hoach_score, phap_ly_score, custom_data
     FROM station_proposals WHERE id = ?`,
    [id]
  );
  if (rows.length === 0 || rows[0].status !== GRADING_STATUS) return null;
  const row = rows[0];
  const legalDocs = getLegalDocsState(row.custom_data);
  const code = computeGradingStatus({
    quyHoachScore: row.quy_hoach_score,
    phapLyScore: row.phap_ly_score,
    legalDocsComplete: legalDocs.complete
  });
  if ((row.note || null) !== (code || null)) {
    await pool.query('UPDATE station_proposals SET note = ? WHERE id = ? AND status = ?', [code || null, id, GRADING_STATUS]);
  }
  return code;
};

exports.clearGradingNote = async (id) => {
  await pool.query(
    `UPDATE station_proposals SET note = NULL
     WHERE id = ? AND note IN (${GRADING_NOTE_VALUES.map(() => '?').join(',')})`,
    [id, ...GRADING_NOTE_VALUES]
  );
};

exports.QH_ROLE = QH_ROLE;
exports.PL_ROLE = PL_ROLE;
exports.BOTH_ROLE = BOTH_ROLE;
