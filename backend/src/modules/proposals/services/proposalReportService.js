const pool = require('../../../utils/db');
const path = require('path');
const crypto = require('crypto');
const { isDeepStrictEqual } = require('node:util');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const proposalGradingService = require('./proposalGradingService');

const { normalizeText, parseCustomData, normalizeFileEntries, toFileSummaries } = proposalGradingService;

const CREATING_STATUS = 'PROPOSAL_REPORT_CREATING';
const RE_CREATING_STATUS = 'PROPOSAL_REPORT_RE_CREATING';
const REVIEWING_STATUS = 'PROPOSAL_REPORT_REVIEWING';
const UPDATING_STATUS = 'PROPOSAL_REPORT_UPDATING';
const SIGNATURE_STATUS = 'SIGNATURE_PENDING';
const APPROVED_STATUS = 'APPROVED';
const CANCELLED_STATUS = 'CANCELLED';

const TAB_STATUSES = {
  all: [
    CREATING_STATUS, RE_CREATING_STATUS, UPDATING_STATUS, REVIEWING_STATUS,
    SIGNATURE_STATUS, APPROVED_STATUS, CANCELLED_STATUS
  ],
  pending: [CREATING_STATUS, RE_CREATING_STATUS, UPDATING_STATUS],
  completed: [REVIEWING_STATUS, SIGNATURE_STATUS, APPROVED_STATUS, CANCELLED_STATUS]
};

const REPORT_FIELD = 'file_bc_dx';
const LAYOUT_FIELD = 'ban_ve_layout';
const REVISION_REQUEST_TYPE = 'REVISE_BCDX';
const UPDATE_INFO_REQUEST_TYPE = 'UPDATE_INFO';
const CLOSED_ON_UPLOAD_TYPES = [REVISION_REQUEST_TYPE, UPDATE_INFO_REQUEST_TYPE];

const err = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const isBackOffice = (department) => {
  const dept = normalizeText(department);
  return !!dept && (dept.includes('back office') || dept.includes('backoffice'));
};

const isFinanceDepartment = (department) => {
  const dept = normalizeText(department);
  return !!dept && (dept.includes('tai chinh') || dept.includes('finance'));
};

const getUserProfile = async (userId) => {
  if (!userId) return { department: null, chucVu: null, customData: {} };
  const [rows] = await pool.query('SELECT custom_data FROM users WHERE id = ? LIMIT 1', [userId]);
  const customData = rows.length > 0 ? parseCustomData(rows[0].custom_data) : {};
  return {
    department: customData.department || null,
    chucVu: customData.chuc_vu || null,
    customData
  };
};

const resolveScope = async (user) => {
  const proposalReviewService = require('./proposalReviewService');
  const profile = await getUserProfile(user && user.id);
  const isAdmin = !!user && ['SUPER_ADMIN', 'ADMIN'].includes(user.role);
  const roleKey = proposalReviewService.resolveRoleKey({
    role: user && user.role,
    department: profile.department,
    chucVu: profile.chucVu
  });
  const region = roleKey === 'GDTTKD'
    ? (proposalReviewService.resolveRegion(profile.department)
      || proposalReviewService.resolveRegion(profile.customData.vung_mien))
    : null;
  return {
    userId: user && user.id,
    role: user && user.role,
    isAdmin,
    isBackOffice: ['ADMIN', 'SALES'].includes(user?.role) && isBackOffice(profile.department),
    isFinance: isFinanceDepartment(profile.department),
    roleKey,
    region,
    department: profile.department,
    chucVu: profile.chucVu,
    customData: profile.customData
  };
};

const getManagementScope = async (scope) => {
  if (!scope.managementScopePromise) {
    scope.managementScopePromise = require('./proposalReviewScope').build({
      id: scope.userId, department: scope.department, region: null
    });
  }
  return scope.managementScopePromise;
};

const scopeClause = async (scope, params) => {
  if (scope.isAdmin || scope.isBackOffice || scope.roleKey === 'TGD') return '';
  if (scope.roleKey === 'GDTTKD') {
    return ` AND ${require('./proposalReviewScope').sql(await getManagementScope(scope), params)}`;
  }
  if (['SALES', 'NPP'].includes(scope.role)) {
    const adminProposalService = require('./adminProposalService');
    const branchUserIds = await adminProposalService.getBranchUserIds(scope.userId);
    const ids = [scope.userId, ...branchUserIds].filter(Boolean).map(Number);
    if (ids.length === 0) return ' AND 1 = 0';
    const placeholders = ids.map(() => '?').join(',');
    const ors = [];
    ors.push(`p.user_id IN (${placeholders})`);
    params.push(...ids);
    ors.push(`(CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nguoi_phu_trach.id')) AS UNSIGNED) IN (${placeholders}))`);
    params.push(...ids);
    ors.push(`(CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED) IN (${placeholders}))`);
    params.push(...ids);
    return ` AND (${ors.join(' OR ')})`;
  }
  params.push(scope.userId);
  return ' AND p.user_id = ?';
};

const canUploadReport = async (scope, proposal) => {
  if (scope.role === 'SUPER_ADMIN' || scope.isBackOffice) return true;
  if (scope.roleKey === 'TGD') return false;
  if (scope.roleKey === 'GDTTKD') {
    return require('./proposalReviewScope').matches(await getManagementScope(scope), proposal);
  }
  return require('./proposalAccessService').canActAsProposalOwner(
    { id: scope.userId, role: scope.role }, proposal
  );
};

const mapReportRow = (row) => {
  const custom = parseCustomData(row.custom_data);
  const reportFiles = toFileSummaries(custom[REPORT_FIELD] ?? row[REPORT_FIELD]);
  const layoutFiles = toFileSummaries(custom[LAYOUT_FIELD] ?? row[LAYOUT_FIELD]);
  const taskDescription = row.task_description || null;
  return {
    ...row,
    custom_data: custom,
    report_files: reportFiles,
    layout_files: layoutFiles,
    has_report: reportFiles.length > 0,
    has_layout: layoutFiles.length > 0,
    task_description: taskDescription,
    revision_request_count: Number(row.revision_request_count || 0),
    quy_hoach_score: row.quy_hoach_score === null || row.quy_hoach_score === undefined ? null : Number(row.quy_hoach_score),
    phap_ly_score: row.phap_ly_score === null || row.phap_ly_score === undefined ? null : Number(row.phap_ly_score)
  };
};

exports.CREATING_STATUS = CREATING_STATUS;
exports.RE_CREATING_STATUS = RE_CREATING_STATUS;
exports.REVIEWING_STATUS = REVIEWING_STATUS;
exports.UPDATING_STATUS = UPDATING_STATUS;
exports.REPORT_FIELD = REPORT_FIELD;
exports.REVISION_REQUEST_TYPE = REVISION_REQUEST_TYPE;
exports.UPDATE_INFO_REQUEST_TYPE = UPDATE_INFO_REQUEST_TYPE;
exports.TAB_STATUSES = TAB_STATUSES;
exports.resolveScope = resolveScope;
exports.isBackOffice = isBackOffice;
exports.isFinanceDepartment = isFinanceDepartment;
exports.canUploadReport = canUploadReport;
exports.getManagementScope = getManagementScope;
exports.assertReportReadAccess = async (user, id) => {
  const scope = await resolveScope(user);
  const params = [id];
  const filter = await scopeClause(scope, params);
  const [rows] = await pool.query(`SELECT p.id FROM station_proposals p WHERE p.id=?${filter}`, params);
  if (!rows.length) throw err('Bạn không có quyền xem tài liệu đề xuất này', 403);
};

exports.listProposals = async ({
  user,
  tab = 'all',
  search = '',
  page = 1,
  limit = 10,
  filters = {}
} = {}) => {
  const safeTab = Object.prototype.hasOwnProperty.call(TAB_STATUSES, tab) ? tab : 'all';
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.max(1, Math.min(200, parseInt(limit, 10) || 10));
  const offset = (safePage - 1) * safeLimit;
  const scope = await resolveScope(user);
  const statuses = TAB_STATUSES[safeTab];

  const where = [`p.status IN (${statuses.map(() => '?').join(',')})`];
  const params = [...statuses];
  if (statuses.includes(APPROVED_STATUS)) {
    where.push("(p.status <> 'APPROVED' OR p.signed_file_id IS NOT NULL)");
  }

  const scoped = await scopeClause(scope, params);
  if (scoped) where.push(scoped.replace(/^ AND /, ''));
  if (safeTab === 'pending') {
    const taskScope = await require('./proposalAccessService').buildReportTaskScopeSql(user, 'p', scope);
    where.push(taskScope.sql);
    params.push(...taskScope.params);
  }

  if (search) {
    const like = `%${String(search).trim()}%`;
    where.push(`(
      p.ma_de_xuat_gen LIKE ? OR p.owner_name LIKE ? OR p.owner_phone LIKE ? OR p.address LIKE ?
      OR u.full_name LIKE ?
      OR JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.lk_ten_phap_nhan')) LIKE ?
      OR JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nq_ten_khach_hang')) LIKE ?
    )`);
    params.push(like, like, like, like, like, like, like);
  }

  const { addProposalAdvancedFilters, patternForNormalizedRegion } = require('../utils/proposalAdvancedFilters');
  await addProposalAdvancedFilters(where, params, filters, value => patternForNormalizedRegion(normalizeText(value)));

  const whereClause = `WHERE ${where.join(' AND ')}`;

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
            u.parent_id AS owner_parent_id, u.parent_id AS manager_user_id, manager.full_name AS manager_name,
            (SELECT COUNT(*) FROM proposal_requests r
              WHERE r.proposal_id = p.id AND r.request_type = ?) AS revision_request_count,
            (SELECT r.description FROM proposal_requests r
              WHERE r.proposal_id = p.id AND r.request_type IN (?, ?) AND r.status = 'OPEN'
              ORDER BY r.id DESC LIMIT 1) AS task_description
     FROM station_proposals p
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN users manager ON manager.id = u.parent_id
     ${whereClause}
     ORDER BY p.updated_at DESC, p.id DESC
     LIMIT ? OFFSET ?`,
    [REVISION_REQUEST_TYPE, REVISION_REQUEST_TYPE, UPDATE_INFO_REQUEST_TYPE, ...params, safeLimit, offset]
  );

  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const proposals = await Promise.all(rows.map(async (row) => ({
    ...mapReportRow(dynamicUtils.mergeData(row, fieldDefs)),
    can_upload: await canUploadReport(scope, row)
  })));

  return {
    proposals,
    pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) },
    meta: {
      isAdmin: !!scope.isAdmin,
      isSuperAdmin: scope.role === 'SUPER_ADMIN',
      isBackOffice: !!scope.isBackOffice,
      roleKey: scope.roleKey,
      region: scope.region,
      department: scope.department
    }
  };
};

exports.getFilterOptions = async (user) => {
  const scope = await resolveScope(user);
  const proposalRequestService = require('./proposalRequestService');
  let filterScope;
  if (scope.isAdmin || scope.isBackOffice) {
    filterScope = { all: true };
  } else if (scope.roleKey === 'GDTTKD') {
    const params = [];
    filterScope = {
      proposalVisibility: {
        sql: require('./proposalReviewScope').sql(await getManagementScope(scope), params),
        params
      }
    };
  } else if (scope.role === 'SALES') {
    const adminProposalService = require('./adminProposalService');
    const branchIds = await adminProposalService.getBranchUserIds(scope.userId);
    filterScope = { role: 'SALES', userId: scope.userId, branchIds: [scope.userId, ...branchIds] };
  } else if (['CTV', 'NPP'].includes(scope.role)) {
    filterScope = { role: 'CTV', userId: scope.userId };
  } else {
    filterScope = { role: scope.role, userId: scope.userId, branchIds: [] };
  }
  return proposalRequestService.getFilterOptions(filterScope);
};

const loadDetailProposal = async ({ user, id } = {}) => {
  const proposalId = Number(id);
  if (!Number.isInteger(proposalId) || proposalId <= 0) throw err('Đề xuất không hợp lệ', 400);
  const scope = await resolveScope(user);
  const params = [proposalId];
  const scoped = await scopeClause(scope, params);
  const [rows] = await pool.query(
    `SELECT p.*, p.ma_de_xuat_gen AS ma_de_xuat, u.full_name AS user_name,
            u.email AS user_email, u.parent_id AS owner_parent_id
       FROM station_proposals p
       LEFT JOIN users u ON u.id = p.user_id
      WHERE p.id = ?${scoped}`,
    params
  );
  if (rows.length === 0) {
    const [existing] = await pool.query('SELECT id FROM station_proposals WHERE id = ?', [proposalId]);
    if (existing.length > 0) throw err('Bạn không có quyền xem đề xuất này', 403);
    throw err('Không tìm thấy đề xuất', 404);
  }
  const proposal = rows[0];
  if (!TAB_STATUSES.all.includes(proposal.status)
    || (proposal.status === APPROVED_STATUS && !proposal.signed_file_id)) {
    throw err('Đề xuất chưa thuộc quy trình lập tờ trình BCĐX', 404);
  }
  return { scope, proposal };
};

exports.assertDetailReadAccess = loadDetailProposal;

exports.getProposalDetail = async ({ user, id } = {}) => {
  const { scope, proposal } = await loadDetailProposal({ user, id });
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const people = await require('./proposalPeopleService').enrichProposalPeople(
    mapReportRow(dynamicUtils.mergeData(proposal, fieldDefs)), fieldDefs, user
  );
  const progress = await require('./proposalProgressService').getProgress(Number(id));
  const requests = progress.requests.filter((request) => (
    [REVISION_REQUEST_TYPE, 'LAYOUT_SUPPLEMENT', 'UPDATE_INFO'].includes(request.request_type)
  ));
  return {
    proposal: people.proposal,
    userDetailAccess: people.userDetailAccess,
    fieldDefinitions: fieldDefs,
    requests,
    activity: progress.activity,
    progress,
    permissions: { canUpload: await canUploadReport(scope, proposal) },
    meta: {
      isAdmin: !!scope.isAdmin,
      isSuperAdmin: scope.role === 'SUPER_ADMIN',
      isBackOffice: !!scope.isBackOffice,
      roleKey: scope.roleKey,
      region: scope.region
    }
  };
};

const loadProposal = async (id) => {
  const proposalId = Number(id);
  if (!Number.isInteger(proposalId) || proposalId <= 0) throw err('Đề xuất không hợp lệ', 400);
  const [rows] = await pool.query(
    `SELECT p.id, p.user_id, p.status, p.owner_name, p.custom_data,
            DATE_FORMAT(p.ngay_du_kien_on, '%Y-%m-%d') AS ngay_du_kien_on,
            p.chot_so_luong_tru, p.tong_gia_tri_chot, u.parent_id AS owner_parent_id
       FROM station_proposals p
       LEFT JOIN users u ON u.id = p.user_id
      WHERE p.id = ?`,
    [proposalId]
  );
  if (rows.length === 0) throw err('Không tìm thấy đề xuất', 404);
  return rows[0];
};

const assertCanUpload = async (scope, proposal) => {
  if (await canUploadReport(scope, proposal)) return;
  if (scope.roleKey === 'GDTTKD') throw err('Đề xuất không thuộc phạm vi quản lý của bạn', 403);
  throw err('Bạn không có quyền tải tờ trình BCĐX cho đề xuất này', 403);
};

const assertCanReview = (scope) => {
  if (scope.role === 'SUPER_ADMIN' || scope.isBackOffice) return;
  throw err('Chỉ Back Office hoặc SUPER_ADMIN được duyệt BCĐX', 403);
};

const normalizeReportFiles = async (value, existingIds = []) => {
  const entries = normalizeFileEntries(value);
  const ids = [];
  entries.forEach((entry) => {
    const raw = entry && typeof entry === 'object' ? (entry.id ?? entry.file_id) : entry;
    const fileId = Number(raw);
    if (Number.isInteger(fileId) && fileId > 0 && !ids.includes(fileId)) ids.push(fileId);
  });
  if (ids.length === 0) return [];
  const [rows] = await pool.query(
    `SELECT id, original_name, mime_type, size FROM files
     WHERE id IN (${ids.map(() => '?').join(',')}) AND status <> 'deleted'`,
    ids
  );
  if (rows.length !== ids.length) throw err('Một hoặc nhiều file tờ trình không tồn tại hoặc đã bị xóa', 400);
  const existingFileIds = new Set(existingIds.map(Number));
  const allowedExtensions = new Set(['.pdf', '.doc', '.docx']);
  const allowedMimeTypes = new Set([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]);
  for (const row of rows) {
    if (existingFileIds.has(Number(row.id))) continue;
    const extension = path.extname(String(row.original_name || '')).toLowerCase();
    const mimeType = String(row.mime_type || '').toLowerCase().split(';')[0].trim();
    if (!allowedExtensions.has(extension) || !allowedMimeTypes.has(mimeType)) {
      throw err('File tờ trình chỉ chấp nhận định dạng Word (.doc, .docx) hoặc PDF', 400);
    }
  }
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return ids.map((fileId) => byId.get(fileId)).filter(Boolean).map((row) => ({
    id: Number(row.id),
    original_name: row.original_name,
    mime_type: row.mime_type,
    size: row.size
  }));
};

const TRU_LIST_ID = 18;
const INVESTMENT_MODELS = new Set(['TDT', 'LK', 'NQ']);

const loadTruPrices = async () => {
  const [rows] = await pool.query(
    'SELECT data FROM data_list_rows WHERE list_id = ?',
    [TRU_LIST_ID]
  );
  const map = new Map();
  rows.forEach((row) => {
    const data = typeof row.data === 'string' ? parseCustomData(row.data) : (row.data || {});
    const ten = data.ten;
    if (!ten) return;
    const gia = Number(data.gia);
    const giaUuDai = data.gia_uu_dai !== undefined && data.gia_uu_dai !== null && data.gia_uu_dai !== ''
      ? Number(data.gia_uu_dai)
      : (Number.isFinite(gia) ? gia : null);
    if (Number.isFinite(gia)) {
      map.set(String(ten), { gia, gia_uu_dai: Number.isFinite(giaUuDai) ? giaUuDai : gia });
    }
  });
  return map;
};

const normalizeChotRows = (rows, prices) => {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length > 50) throw err('Số lượng dòng trụ chốt không được vượt quá 50', 400);
  const result = [];
  list.forEach((item, index) => {
    const row = item && typeof item === 'object' ? item : {};
    const moHinh = String(row.mo_hinh || '').trim();
    if (moHinh === 'NQ_LK') {
      throw err(`Dòng ${index + 1}: vui lòng sửa hoặc tách NQ_LK thành các dòng LK/NQ`, 400);
    }
    if (!INVESTMENT_MODELS.has(moHinh)) {
      throw err(`Dòng ${index + 1}: mô hình không hợp lệ, chỉ chọn TDT, LK hoặc NQ`, 400);
    }
    const soLuong = Number(row.so_luong);
    if (!Number.isInteger(soLuong) || soLuong <= 0) {
      throw err(`Dòng ${index + 1}: số lượng trụ chốt không hợp lệ`, 400);
    }
    const loaiTru = String(row.loai_tru || '').trim();
    if (!loaiTru) {
      throw err(`Dòng ${index + 1}: thiếu loại trụ`, 400);
    }
    const priceInfo = prices.get(loaiTru);
    const giaChotListed = priceInfo ? priceInfo.gia : undefined;
    const giaUuDaiRaw = priceInfo ? priceInfo.gia_uu_dai : undefined;
    const giaUuDai = Number.isFinite(giaUuDaiRaw) ? giaUuDaiRaw : giaChotListed;
    if (giaChotListed === undefined || !Number.isFinite(giaChotListed) || giaChotListed < 0) {
      throw err(`Dòng ${index + 1}: thiếu giá chốt cho loại trụ "${loaiTru}"`, 400);
    }
    const giaChot = moHinh === 'NQ' && Number.isFinite(giaUuDai) ? giaUuDai : giaChotListed;
    result.push({
      mo_hinh: moHinh,
      so_luong: soLuong,
      loai_tru: loaiTru,
      gia_chot: giaChot,
      gia_niem_yet: giaChotListed,
      gia_uu_dai: Number.isFinite(giaUuDai) ? giaUuDai : giaChotListed,
      thanh_tien: soLuong * giaChot,
      ghi_chu: String(row.ghi_chu || '').trim(),
    });
  });
  return result;
};

const sumChotTotal = (rows) => rows.reduce((sum, row) => sum + (Number(row.thanh_tien) || 0), 0);

exports.normalizePreviewChotRows = async (rows) => {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw err('Vui lòng nhập ít nhất một dòng số lượng trụ chốt', 400);
  }
  const normalized = normalizeChotRows(rows, await loadTruPrices());
  return { rows: normalized, total: sumChotTotal(normalized) };
};

const normalizeExpectedOnDate = (value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw err('Ngày dự kiến ON không hợp lệ', 400);
  const dateValue = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (!match) throw err('Ngày dự kiến ON phải theo định dạng YYYY-MM-DD', 400);
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 1000
    || date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day) {
    throw err('Ngày dự kiến ON không hợp lệ', 400);
  }
  return dateValue;
};

const draftRevision = (proposal) => crypto.createHash('sha256').update(JSON.stringify([
  typeof proposal.chot_so_luong_tru === 'string' ? JSON.parse(proposal.chot_so_luong_tru) : proposal.chot_so_luong_tru,
  proposal.tong_gia_tri_chot === null ? null : String(proposal.tong_gia_tri_chot),
  proposal.saved_on_date
])).digest('hex');

const proposalEditRevision = ({ saved_on_date, ...proposal }) =>
  crypto.createHash('sha256').update(JSON.stringify(proposal)).digest('hex');
exports.proposalEditRevision = proposalEditRevision;

exports.getGenerationDraft = async (id) => {
  const [rows] = await pool.query(
    "SELECT *, DATE_FORMAT(ngay_du_kien_on, '%Y-%m-%d') AS saved_on_date FROM station_proposals WHERE id=?",
    [id]
  );
  if (!rows.length) throw err('Không tìm thấy đề xuất', 404);
  const proposal = rows[0];
  return {
    chot_so_luong_tru: typeof proposal.chot_so_luong_tru === 'string' ? JSON.parse(proposal.chot_so_luong_tru) : proposal.chot_so_luong_tru,
    tong_gia_tri_chot: proposal.tong_gia_tri_chot,
    ngay_du_kien_on: proposal.saved_on_date,
    revision: draftRevision(proposal),
    proposal_revision: proposalEditRevision(proposal)
  };
};

exports.saveGenerationDraft = async ({
  user, id, chotSoLuongTru, ngayDuKienOn, revision, ip,
  fieldEdits, expectedProposalRevision
} = {}) => {
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw err('Đề xuất không hợp lệ', 400);
  const date = normalizeExpectedOnDate(ngayDuKienOn);
  if (!date) throw err('Vui lòng nhập ngày dự kiến ON', 400);
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) {
    throw err('Phiên bản dữ liệu không hợp lệ, vui lòng tải lại', 400);
  }
  const { rows, total } = await exports.normalizePreviewChotRows(chotSoLuongTru);
  const scope = await resolveScope(user);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [proposals] = await connection.query(
      'SELECT *, DATE_FORMAT(ngay_du_kien_on, \'%Y-%m-%d\') AS saved_on_date FROM station_proposals WHERE id=? FOR UPDATE',
      [id]
    );
    if (!proposals.length) throw err('Không tìm thấy đề xuất', 404);
    const proposal = proposals[0];
    if (![CREATING_STATUS, RE_CREATING_STATUS, UPDATING_STATUS].includes(proposal.status)) {
      throw err('Đề xuất không ở trạng thái lập tờ trình BCĐX', 409);
    }
    await assertCanUpload(scope, proposal);
    if (draftRevision(proposal) !== revision) {
      throw err('Trụ chốt hoặc ngày dự kiến ON đã thay đổi, vui lòng tải lại', 409);
    }
    if (fieldEdits !== undefined && expectedProposalRevision !== proposalEditRevision(proposal)) {
      throw err('Thông tin đề xuất đã thay đổi, vui lòng tải lại trước khi lưu', 409);
    }
    const fields = fieldEdits === undefined ? [] : await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
    const updates = fieldEdits === undefined ? {} : await require('./proposalReportGenerationService').normalizeGenerationEdits({
      entries: fieldEdits, proposal, fields
    });
    if (Object.hasOwn(updates, 'ngay_du_kien_on') && updates.ngay_du_kien_on !== date) {
      throw err('Ngày dự kiến ON trong mẫu không khớp ngày ON đã chọn', 400);
    }
    delete updates.ngay_du_kien_on;
    const merged = dynamicUtils.mergeData(proposal, fields);
    const changedFields = {};
    for (const [key, value] of Object.entries(updates)) {
      const old = merged[key] instanceof Date
        ? normalizeExpectedOnDate(merged[key].toISOString().slice(0, 10)) : merged[key];
      if (String(old ?? '') !== String(value ?? '')) {
        changedFields[key] = { label: fields.find(field => field.key === key)?.label || key, old: old ?? null, new: value };
      }
    }
    const oldRows = typeof proposal.chot_so_luong_tru === 'string'
      ? JSON.parse(proposal.chot_so_luong_tru) : proposal.chot_so_luong_tru;
    const draftChanged = !isDeepStrictEqual(oldRows, rows)
      || Number(proposal.tong_gia_tri_chot) !== Number(total) || proposal.saved_on_date !== date;
    const changed = draftChanged || Object.keys(changedFields).length > 0;
    if (changed) {
      const changedUpdates = Object.fromEntries(Object.keys(changedFields).map(key => [key, updates[key]]));
      const { fixedData, dynamicData } = dynamicUtils.splitData('station_proposals', changedUpdates, fields);
      const custom = { ...parseCustomData(proposal.custom_data), ...dynamicData };
      if (fieldEdits !== undefined) {
        const computed = await require('../../dynamic-data/services/dynamicEngineService').computePostFormulas(
          'station_proposals', proposal.id,
          { ...merged, ...updates, chot_so_luong_tru: rows, tong_gia_tri_chot: total, ngay_du_kien_on: date },
          proposal.user_id, null, { connection, excludeKeys: ['ma_de_xuat'] }
        );
        for (const [key, value] of Object.entries(computed)) {
          if (fields.some(field => field.key === key && field.source_type === 'json')) {
            if (!isDeepStrictEqual(custom[key], value)) {
              changedFields[key] = { label: fields.find(field => field.key === key).label, old: custom[key] ?? null, new: value };
            }
            custom[key] = value;
          }
        }
      }
      const extra = Object.entries(fixedData);
      if (fieldEdits !== undefined) extra.push(['custom_data', JSON.stringify(custom)]);
      await connection.query(
        `UPDATE station_proposals SET chot_so_luong_tru=?, tong_gia_tri_chot=?, ngay_du_kien_on=?${extra.map(([key]) => `, \`${key}\`=?`).join('')}, updated_at=NOW() WHERE id=?`,
        [JSON.stringify(rows), total, date, ...extra.map(([, value]) => value === '' ? null : value), proposal.id]
      );
    }
    if (changed) {
      await require('./proposalLifecycle').logActivity({
        proposalId: proposal.id, action: 'updated', fromStatus: proposal.status, toStatus: proposal.status,
        actorId: user.id, actorRole: user.role, source: 'user', ip, connection,
        changedFields: {
          ...changedFields,
          ...(draftChanged ? {
            chot_so_luong_tru: { label: 'Số lượng trụ chốt', old: JSON.stringify(proposal.chot_so_luong_tru || []), new: JSON.stringify(rows) },
            tong_gia_tri_chot: { label: 'Tổng giá trị chốt', old: String(proposal.tong_gia_tri_chot ?? ''), new: String(total) },
            ngay_du_kien_on: { label: 'Ngày dự kiến ON', old: proposal.saved_on_date || '', new: date }
          } : {})
        }
      });
    }
    const [saved] = await connection.query(
      "SELECT *, DATE_FORMAT(ngay_du_kien_on, '%Y-%m-%d') AS saved_on_date FROM station_proposals WHERE id=?",
      [proposal.id]
    );
    const nextRevision = draftRevision(saved[0]);
    const savedValues = dynamicUtils.mergeData(saved[0], fields);
    await connection.commit();
    return {
      chot_so_luong_tru: rows, tong_gia_tri_chot: total, ngay_du_kien_on: date,
      revision: nextRevision, proposal_revision: proposalEditRevision(saved[0]),
      changed,
      values: Object.fromEntries(Object.keys(updates).map(key => {
        const value = savedValues[key];
        return [key, value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '')];
      }))
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const uploadReport = async ({ user, id, files, chotSoLuongTru, ngayDuKienOn, ip, expectedDraftRevision, expectedProposalSnapshot, expectedResponsiblePhoneHash, signatureAnchorSnapshot, pairedDocuments, onReportSaved } = {}) => {
  const scope = await resolveScope(user);
  const proposal = await loadProposal(id);
  if (![CREATING_STATUS, RE_CREATING_STATUS, UPDATING_STATUS].includes(proposal.status)) {
    throw err('Đề xuất không ở trạng thái lập tờ trình BCĐX', 400);
  }
  await assertCanUpload(scope, proposal);

  const custom = parseCustomData(proposal.custom_data);
  const previous = toFileSummaries(custom[REPORT_FIELD]);
  const previousSources = toFileSummaries(custom.file_bc_dx_sources || custom[REPORT_FIELD]);
  const reportFiles = await normalizeReportFiles(files, previous.map((file) => file.id));
  if (reportFiles.length === 0) {
    throw err('Vui lòng tải lên file tờ trình BCĐX', 400);
  }

  const prices = await loadTruPrices();
  const chotRows = normalizeChotRows(chotSoLuongTru, prices);
  if (chotRows.length === 0) {
    throw err('Vui lòng nhập số lượng trụ chốt (mô hình liên kết, số lượng, loại trụ, giá chốt)', 400);
  }
  const totalValue = sumChotTotal(chotRows);
  const models = new Set(chotRows.map(row => row.mo_hinh));
  const nextModel = models.has('LK')
    ? (models.has('NQ') ? 'NQ_LK' : 'LK')
    : (models.has('NQ') ? 'NQ' : 'TDT');
  const nextPriority = nextModel === 'TDT' ? 1 : 2;
  if (pairedDocuments && (nextModel !== 'NQ_LK' || models.size !== 2
    || !Array.isArray(pairedDocuments) || pairedDocuments.length !== 2
    || new Set(pairedDocuments.map(item => item.model)).size !== 2
    || new Set(pairedDocuments.map(item => Number(item.fileId))).size !== 2
    || pairedDocuments.some(item => !['NQ', 'LK'].includes(item.model)))) {
    throw err('Bộ BCĐX phải gồm đúng một tài liệu NQ và một tài liệu LK', 400);
  }
  let previousModel;

  if ([RE_CREATING_STATUS, UPDATING_STATUS].includes(proposal.status)) {
    const existingFileIds = new Set([...previous, ...previousSources].map((file) => Number(file.id)).filter(Number.isFinite));
    if (!reportFiles.some((file) => !existingFileIds.has(Number(file.id)))) {
      throw err('Vui lòng tải lên file BCĐX mới theo yêu cầu cập nhật', 400);
    }
  }
  const previousChotRows = Array.isArray(proposal.chot_so_luong_tru)
    ? proposal.chot_so_luong_tru
    : parseCustomData(proposal.chot_so_luong_tru);
  const previousTotal = proposal.tong_gia_tri_chot;
  const previousExpectedOnDate = proposal.ngay_du_kien_on || null;
  const normalizedExpectedOnDate = normalizeExpectedOnDate(ngayDuKienOn);
  const nextExpectedOnDate = normalizedExpectedOnDate === undefined
    ? previousExpectedOnDate
    : normalizedExpectedOnDate;
  const documentService = require('./proposalReportDocumentService');
  const documents = await documentService.prepareDocuments({ proposalId: proposal.id, files: reportFiles, user, ip });
  const canonicalFiles = documents.map(document => document.signing_file);
  if (canonicalFiles.some(file => !file)) throw err('Thiếu tài liệu dùng để duyệt BCĐX', 409);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [locked] = await connection.query(
      expectedDraftRevision
        ? "SELECT *, DATE_FORMAT(ngay_du_kien_on, '%Y-%m-%d') AS saved_on_date FROM station_proposals WHERE id=? FOR UPDATE"
        : 'SELECT status,custom_data FROM station_proposals WHERE id=? FOR UPDATE',
      [proposal.id]
    );
    if (!locked.length || locked[0].status !== proposal.status) throw err('Đề xuất đã đổi trạng thái, vui lòng tải lại', 409);
    if (expectedDraftRevision) {
      await assertCanUpload(scope, locked[0]);
      const { saved_on_date: savedOnDate, ...snapshot } = locked[0];
      if (draftRevision(locked[0]) !== expectedDraftRevision
        || require('./proposalReportGenerationService').snapshotHash(snapshot) !== expectedProposalSnapshot) {
        throw err('Đề xuất đã thay đổi, vui lòng xem lại PDF', 409);
      }
      if (expectedResponsiblePhoneHash) {
        const manager = await require('../../documents/services/documentService').resolveManagerPhone(locked[0], connection, true);
        if (require('./proposalReportGenerationService').phoneHash(manager) !== expectedResponsiblePhoneHash) {
          throw err('SĐT GĐKV quản lý hoặc vai trò tài khoản đã thay đổi, vui lòng xem lại PDF', 409);
        }
      }
      const savedRows = typeof locked[0].chot_so_luong_tru === 'string'
        ? JSON.parse(locked[0].chot_so_luong_tru) : locked[0].chot_so_luong_tru;
      const comparable = (list) => list.map((row) => [
        row.mo_hinh, Number(row.so_luong), row.loai_tru, Number(row.gia_chot),
        Number(row.gia_niem_yet), Number(row.gia_uu_dai), Number(row.thanh_tien), row.ghi_chu || ''
      ]);
      if (!Array.isArray(savedRows) || JSON.stringify(comparable(savedRows)) !== JSON.stringify(comparable(chotRows))
        || savedOnDate !== nextExpectedOnDate || Number(locked[0].tong_gia_tri_chot) !== totalValue) {
        throw err('Giá trụ hoặc dữ liệu đã thay đổi, vui lòng xem lại PDF', 409);
      }
    }
    const lockedCustom = parseCustomData(locked[0].custom_data);
    if (pairedDocuments) {
      if (!expectedDraftRevision || lockedCustom.mo_hinh_dau_tu !== 'NQ_LK') {
        throw err('Mô hình đề xuất đã thay đổi, vui lòng xem lại PDF', 409);
      }
      for (const item of pairedDocuments) {
        const document = documents.find(doc => Number(doc.source_file_id) === Number(item.fileId));
        if (!document) throw err('Tài liệu BCĐX không khớp bộ đã chọn', 409);
        const [current] = await connection.query(
          'SELECT id, is_current, report_model, signed_file_id FROM proposal_report_documents WHERE id=? AND proposal_id=? FOR UPDATE',
          [document.id, proposal.id]
        );
        if (!current.length || (item.retainedDocumentId && (
          Number(item.retainedDocumentId) !== Number(current[0].id) || !current[0].is_current || current[0].signed_file_id
          || (current[0].report_model && current[0].report_model !== item.model)
        ))) throw err('Tài liệu giữ lại đã thay đổi hoặc không phù hợp mô hình', 409);
        if (item.retainedDocumentId) {
          await connection.query(
            "UPDATE proposal_document_recoveries SET status='CONFIRMED', active_document_id=NULL WHERE document_id=? AND status='ACTIVE'",
            [document.id]
          );
        }
        await connection.query(
          'UPDATE proposal_report_documents SET report_model=?, signature_anchor_snapshot=COALESCE(?, signature_anchor_snapshot) WHERE id=? AND proposal_id=?',
          [item.model, item.signatureAnchorSnapshot ? JSON.stringify(item.signatureAnchorSnapshot) : null, document.id, proposal.id]
        );
      }
    }
    previousModel = lockedCustom.mo_hinh_dau_tu || '';
    const nextCustom = {
      ...lockedCustom, [REPORT_FIELD]: canonicalFiles, file_bc_dx_sources: reportFiles,
      mo_hinh_dau_tu: nextModel, loai_uu_tien: nextPriority
    };
    await documentService.activateDocuments(proposal.id, documents, connection);
    if (signatureAnchorSnapshot) {
      if (!expectedDraftRevision || documents.length !== 1) throw err('Không thể gắn cấu hình mẫu cho tài liệu BCĐX', 409);
      const [snapshotResult] = await connection.query(
        'UPDATE proposal_report_documents SET signature_anchor_snapshot=? WHERE id=? AND proposal_id=? AND signing_file_id=?',
        [JSON.stringify(signatureAnchorSnapshot), documents[0].id, proposal.id, canonicalFiles[0].id]
      );
      if (snapshotResult.affectedRows !== 1) throw err('Không thể gắn cấu hình mẫu cho tài liệu BCĐX', 409);
    }
    await connection.query(
    `UPDATE station_proposals
     SET custom_data = ?, chot_so_luong_tru = ?, tong_gia_tri_chot = ?, ngay_du_kien_on = ?, updated_at = NOW()
     WHERE id = ?`,
    [JSON.stringify(nextCustom), JSON.stringify(chotRows), totalValue, nextExpectedOnDate, proposal.id]
    );
    await connection.commit();
    if (onReportSaved) onReportSaved();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }

  const proposalLifecycle = require('./proposalLifecycle');
  await proposalLifecycle.logActivity({
    proposalId: proposal.id,
    action: 'report_uploaded',
    fromStatus: proposal.status,
    toStatus: proposal.status,
    changedFields: {
      [REPORT_FIELD]: {
        label: 'Tờ trình BCĐX',
        old: previous.map((file) => file.name || file.id).join(', '),
        new: reportFiles.map((file) => file.original_name || file.id).join(', ')
      },
      chot_so_luong_tru: {
        label: 'Số lượng trụ chốt',
        old: Array.isArray(previousChotRows)
          ? previousChotRows.map((row) => `${row.mo_hinh}_${row.so_luong} ${row.loai_tru}`).join(' + ')
          : '',
        new: chotRows.map((row) => `${row.mo_hinh}_${row.so_luong} ${row.loai_tru}`).join(' + ')
      },
      tong_gia_tri_chot: {
        label: 'Tổng giá trị chốt',
        old: previousTotal === null || previousTotal === undefined ? '' : String(previousTotal),
        new: String(totalValue)
      },
      ...(previousModel !== nextModel ? {
        mo_hinh_dau_tu: { label: 'Mô hình đầu tư', old: previousModel, new: nextModel }
      } : {}),
      ...(ngayDuKienOn !== undefined ? {
        ngay_du_kien_on: {
          label: 'Ngày dự kiến ON',
          old: previousExpectedOnDate || '',
          new: nextExpectedOnDate || ''
        }
      } : {})
    },
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  await require('./proposalRequestService').closeRequests(
    proposal.id,
    CLOSED_ON_UPLOAD_TYPES,
    { resolvedBy: user.id }
  );

  const transition = await proposalLifecycle.transition(proposal.id, REVIEWING_STATUS, {
    reason: 'Đã tải lên tờ trình BCĐX',
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip,
    ...(expectedDraftRevision ? { expectedFromStatus: proposal.status } : {})
  });

  return {
    id: proposal.id,
    status: REVIEWING_STATUS,
    report_files: canonicalFiles,
    documents,
    chot_so_luong_tru: chotRows,
    tong_gia_tri_chot: totalValue,
    mo_hinh_dau_tu: nextModel,
    loai_uu_tien: nextPriority,
    ngay_du_kien_on: nextExpectedOnDate,
    transition
  };
};

const activeUploads = new Set();
exports.uploadReport = async (input = {}) => {
  const key = Number(input.id);
  if (!Number.isSafeInteger(key) || key <= 0) throw err('Đề xuất không hợp lệ', 400);
  if (activeUploads.has(key)) throw err('Đề xuất đang nộp BCĐX, vui lòng đợi', 409);
  if (activeUploads.size >= 3) throw err('Hệ thống đang xử lý nhiều BCĐX, vui lòng thử lại sau', 429);
  activeUploads.add(key);
  let connection;
  let locked = false;
  const lockName = `report_upload_${key}`;
  try {
    connection = await pool.getConnection();
    const [rows] = await connection.query('SELECT GET_LOCK(?,0) AS acquired', [lockName]);
    locked = Number(rows[0].acquired) === 1;
    if (!locked) throw err('Đề xuất đang nộp BCĐX ở phiên khác, vui lòng đợi', 409);
    return await uploadReport(input);
  } finally {
    try {
      if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [lockName]);
    } finally {
      connection?.release();
      activeUploads.delete(key);
    }
  }
};

exports.requestRevision = async ({ user, id, description, ip } = {}) => {
  const scope = await resolveScope(user);
  assertCanReview(scope);
  const proposal = await loadProposal(id);
  if (proposal.status !== REVIEWING_STATUS) {
    throw err('Đề xuất không ở trạng thái đang duyệt BCĐX', 400);
  }
  const cleanDescription = String(description || '').trim();
  if (!cleanDescription) {
    throw err('Vui lòng mô tả nội dung cần tạo lại BCĐX', 400);
  }

  const proposalLifecycle = require('./proposalLifecycle');
  const transition = await proposalLifecycle.transition(proposal.id, RE_CREATING_STATUS, {
    reason: cleanDescription,
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  const round = await (async () => {
    const [rows] = await pool.query(
      'SELECT COUNT(*) AS n FROM proposal_requests WHERE proposal_id = ? AND request_type = ?',
      [proposal.id, REVISION_REQUEST_TYPE]
    );
    return Number(rows[0]?.n || 0) + 1;
  })();

  const request = await require('./proposalRequestService').createRequest({
    proposalId: proposal.id,
    type: REVISION_REQUEST_TYPE,
    description: cleanDescription,
    requestedBy: user.id,
    previousStatus: REVIEWING_STATUS,
    currentStatus: RE_CREATING_STATUS,
    targetUserId: proposal.user_id || null,
    targetTitle: 'Người đề xuất',
    targetOwner: true,
    note: `Lần yêu cầu tạo lại BCĐX: ${round}`,
    roundNo: round
  });

  await proposalLifecycle.logActivity({
    proposalId: proposal.id,
    action: 'report_revision_requested',
    fromStatus: REVIEWING_STATUS,
    toStatus: RE_CREATING_STATUS,
    reason: cleanDescription,
    changedFields: {
      round_no: { label: 'Số lần yêu cầu tạo lại BCĐX', old: round - 1, new: round }
    },
    actorId: user.id,
    actorRole: user.role,
    source: 'user',
    ip
  });

  return { id: proposal.id, status: RE_CREATING_STATUS, roundNo: round, request, transition };
};
