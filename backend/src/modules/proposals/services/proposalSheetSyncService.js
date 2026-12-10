const fs = require('fs');
const { google } = require('googleapis');
const pool = require('../../../utils/db');
const proposalGradingService = require('./proposalGradingService');
const readiness = require('../../charging-stations/services/chargingStationReadiness');
const stationDisplay = require('../../charging-stations/services/chargingStationDisplay');
const { isGdkv, isGdtt } = require('../../../constants/salesRanks');
const ttlCache = require('../../../utils/ttlCache');
const { actualOnDateSerial } = require('../../../utils/sheetDate');

const LOCK_NAME = 'proposal_google_sheet_sync_worker';
const MANUAL_LOCK_NAME = 'proposal_google_sheet_daily_enqueue';
const BATCH_SIZE = 100;
const SHEET_WRITE_BATCH_SIZE = 100;
const MAX_ATTEMPTS = 8;
const EXPORT_FIELD_CACHE_TTL = 120000;
const EXPORT_EXCLUDED_FIELD_TYPES = new Set(['password', 'table']);

const POLE_CATEGORIES = [
  ['AC7', 'AC 7 kW'], ['AC22', 'AC 22 kW'],
  ['DC20', 'DC 20 kW'], ['DC30', 'DC 30 kW'], ['DC60', 'DC 60 kW'],
  ['DC120', 'DC 120 kW'], ['DC240', 'DC 240 kW'], ['DC320', 'DC 320 kW'],
  ['DC400', 'DC 400 kW'], ['DC480', 'DC 480 kW'], ['DC960', 'DC 960 kW'],
  ['GBT60', 'GBT 60 kW']
];

const poleColumns = (group) => POLE_CATEGORIES.map(([code, header]) => ({
  kind: 'poleCount', key: `__${group}_${code}`, header
}));

const BASE_COLUMNS = [
  { kind: 'serial', key: '__serial', header: 'STT' },
  { kind: 'proposalId', key: '__proposal_id', header: 'ID đề xuất' },
  { kind: 'proposalCode', key: '__proposal_code', header: 'Mã đề xuất' },
  { kind: 'createdAt', key: '__created_at', header: 'Ngày tạo' },
  { kind: 'submitter', key: '__submitter_name', header: 'Người đề xuất' },
  { kind: 'areaDirector', key: '__area_director', header: 'GĐKV quản lý' },
  { kind: 'areaDepartment', key: '__area_department', header: 'Phòng ban' },
  { kind: 'centerDirector', key: '__center_director', header: 'Giám đốc TTKD' },
  { kind: 'legalName', key: '__legal_name', header: 'Pháp nhân / Chủ trạm' },
  { kind: 'contactPhone', key: '__contact_phone', header: 'SĐT liên hệ' },
  { kind: 'model', key: '__investment_model', header: 'Mô hình đầu tư' },
  { kind: 'address', key: '__address', header: 'Địa chỉ' },
  { kind: 'latitude', key: '__latitude', header: 'Vĩ độ' },
  { kind: 'longitude', key: '__longitude', header: 'Kinh độ' },
  { kind: 'ward', key: '__ward', header: 'Phường/Xã' },
  { kind: 'province', key: '__province', header: 'Tỉnh/Thành phố' },
  { kind: 'region', key: '__region', header: 'Miền' },
  { kind: 'landType', key: '__land_type', header: 'Loại đất' },
  { kind: 'area', key: '__area', header: 'Diện tích mặt bằng' },
  { kind: 'proposedScale', key: '__proposed_scale', header: 'Quy mô trụ đề xuất' },
  ...poleColumns('proposed'),
  { kind: 'committedScale', key: '__committed_scale', header: 'Quy mô trụ chốt' },
  ...poleColumns('committed'),
  { kind: 'totalCost', key: '__total_cost', header: 'Tổng chi phí' },
  { kind: 'committedTotal', key: '__committed_total', header: 'Tổng giá trị trụ chốt' },
  { kind: 'proposalStatus', key: '__proposal_status', header: 'Trạng thái đề xuất' },
  { kind: 'statusChangedAt', key: '__status_changed_at', header: 'Thời gian cập nhật trạng thái' },
  { kind: 'reviewLevel', key: '__review_level', header: 'Mức độ xem xét' },
  { kind: 'qhStatus', key: '__qh_status', header: 'Trạng thái Quy hoạch' },
  { kind: 'plStatus', key: '__pl_status', header: 'Trạng thái Pháp lý' },
  { kind: 'proposalNote', key: '__proposal_note', header: 'Ghi chú trạng thái' },
  { kind: 'expectedOnDate', key: '__expected_on_date', header: 'Ngày dự kiến ON' },
  { kind: 'actualOnDate', key: '__actual_on_date', header: 'Ngày ON thực tế' },
  { kind: 'updatedAt', key: '__updated_at', header: 'Ngày cập nhật' },
  { kind: 'mapUrl', key: '__map_url', header: 'Google Maps' }
];

const DATA_QT1_FIELDS = [
  ['area', 'Diện tích (dạng chữ)'],
  ['description', 'Mô tả'],
  ['ma_tinh', 'Mã tỉnh'],
  ['phap_ly_dat', 'Pháp lý đất'],
  ['ghi_chu', 'Ghi chú'],
  ['tdt_tong_cong', 'Tổng cộng chi phí'],
  ['lk_dia_chi_dkkd', 'Địa chỉ ĐKKD'],
  ['lk_sdt', 'SĐT CĐT'],
  ['nq_gia_niem_yet', 'Giá niêm yết'],
  ['nq_gia_uu_dai', 'Giá ưu đãi'],
  ['nq_ten_khach_hang', 'Tên khách hàng'],
  ['nq_mst', 'MST'],
  ['nq_so_tai_khoan', 'Số tài khoản'],
  ['link_de_xuat', 'Kiểm tra quy hoạch'],
  ['loai_uu_tien', 'Loại ưu tiên'],
  ['ngan_hang', 'Tên ngân hàng'],
  ['chinh_sach_nq', 'Chính sách Nhượng quyền'],
  ['chi_phi_van_chuyen', 'Chi phí vận chuyển'],
  ['chi_phi_tram_bien_ap', 'Chi phí trạm biến áp'],
  ['chi_phi_ha_tang', 'Chi phí hạ tầng'],
  ['chi_phi_thue_vi_tri', 'Chi phí thuê vị trí'],
  ['dat_coc', 'Đặt cọc'],
  ['ghi_chu_dat_coc', 'Ghi chú về khoản cọc'],
  ['hien_trang_mat_bang', 'Ảnh toàn mặt bằng'],
  ['video_mat_bang', 'Video mặt bằng (nếu có)'],
  ['doi_tac', 'Người liên hệ'],
  ['hop_dong_thue', 'Hợp đồng thuê đất (Nếu có)'],
  ['quan_he_mat_bang', 'Quan hệ với mặt bằng'],
  ['thoi_han_thue_dat', 'Thời hạn sử dụng/thuê'],
  ['do_rong_loi_ra', 'Độ rộng lối ra, vào (m)'],
  ['loai_khach_hang', 'Phân loại khách hàng'],
  ['note_phap_ly', 'Ghi chú về hồ sơ pháp lý'],
  ['note_quy_hoach', 'Ghi chú về Quy hoạch'],
  ['note_tai_chinh', 'Ghi chú về Tài chính'],
  ['nhom_mat_bang', 'Nhóm mặt bằng'],
  ['vi_tri_lap_tru', 'Ảnh vị trí dự kiến lắp đặt trụ sạc'],
  ['chinh_sach_lk', 'Chính sách Liên kết'],
  ['CCCD_ng_dai_dien', 'CCCD người đại diện'],
  ['ban_ve_tay', 'Bản vẽ tay'],
  ['chieu_rong_mat_tien', 'Chiều rộng mặt tiền(m)'],
  ['chieu_rong_long_duong', 'Bề rộng lòng đường phía trc lô đất(m)'],
  ['dien_ba_pha', 'Điện ba pha'],
  ['tram_bien_ap', 'Trạm biến áp'],
  ['cong_suat_tba_kha_dung', 'Công suất khả dụng của trạm biến áp để làm trạm sạc (kW).'],
  ['email', 'Email'],
  ['quy_hoach_note', 'Quy hoạch đánh giá'],
  ['phap_ly_note', 'Pháp lý đánh giá']
];

const ON_STATION_COLUMNS = [
  { kind: 'onContract', key: '__on_contract', header: 'Trạng thái hợp đồng' },
  { kind: 'onPower', key: '__on_power', header: 'Trạng thái hạ tầng điện' },
  { kind: 'onSite', key: '__on_site', header: 'Trạng thái hạ tầng mặt bằng' },
  { kind: 'onFinance', key: '__on_finance', header: 'Trạng thái tài chính' },
  { kind: 'onPaidPercent', key: '__on_paid_percent', header: 'Phần trăm đã thanh toán' }
];

const EXPLICIT_FIELD_KEYS = new Set([
  'ma_de_xuat', 'ma_de_xuat_gen', 'created_at', 'updated_at', 'user_name',
  'owner_name', 'owner_phone', 'mo_hinh_dau_tu', 'address', 'latitude', 'longitude',
  'xa_phuong', 'province', 'vung_mien', 'land_type', 'dien_tich_mat_bang',
  'loai_tru', 'so_luong_tru', 'tdt_tru', 'loai_tru_nq', 'loai_tru_nq_cs', 'loai_tru_lk',
  'chot_so_luong_tru', 'tong_chi_phi', 'tong_gia_tri_chot', 'status', 'review_level',
  'quy_hoach_score', 'phap_ly_score', 'note', 'ngay_du_kien_on', 'status_changed_at',
  'on_date', 'link_google_map', 'link_gg_map'
]);

const REVIEW_LEVEL_LABELS = {
  1: 'GĐTTKD xem xét',
  2: 'Quy hoạch và Pháp lý chấm lại',
  3: 'Tổng Giám đốc xem xét'
};

const GRADING_NOTE_LABELS = {
  NO_QH_NO_PL: 'Quy hoạch và Pháp lý chưa chấm điểm',
  NO_QH_YES_PL: 'Quy hoạch chưa chấm điểm, Pháp lý đã chấm',
  NO_QH_WAIT_PL: 'Quy hoạch chưa chấm điểm, Pháp lý chờ bổ sung thông tin',
  YES_QH_NO_PL: 'Quy hoạch đã chấm, Pháp lý chưa chấm điểm',
  YES_QH_WAIT_PL: 'Quy hoạch đã chấm, Pháp lý chờ bổ sung thông tin'
};

const STATUS_FALLBACK_LABELS = {
  PENDING: 'Đang đề xuất',
  REVIEWING: 'Đang xem xét',
  PRINCIPLE_APPROVED: 'Đã duyệt chủ trương',
  APPROVED: 'Đã duyệt BCĐX',
  REJECTED: 'Bị từ chối',
  CANCELLED: 'Đã hủy',
  CONTRACT_SIGNED: 'Đã ký hợp đồng',
  CONTRACT_FAILED: 'Ký hợp đồng thất bại',
  ARCHIVED: 'Đã lưu trữ',
  GRADING: 'Đánh giá Quy hoạch và Pháp lý',
  GDTTKD_EVALUATING: 'GĐTTKD đánh giá',
  RE_GRADING: 'Chấm điểm lại Quy hoạch và Pháp lý',
  RE_GDTTKD_EVALUATING: 'GĐTTKD xem xét lại',
  TGD_REVIEW: 'Tổng Giám đốc xem xét',
  DESIGNING: 'Đánh giá layout',
  INFOR_WAITING: 'Chờ bổ sung thông tin',
  PROPOSAL_REPORT_CREATING: 'Lập tờ trình BCĐX',
  PROPOSAL_REPORT_RE_CREATING: 'Yêu cầu tạo lại BCĐX',
  PROPOSAL_REPORT_REVIEWING: 'Đang duyệt BCĐX',
  PROPOSAL_REPORT_UPDATING: 'Chờ cập nhật lại BCĐX',
  SIGNATURE_PENDING: 'Trình ký',
  PAUSED: 'Tạm dừng',
  DEPLOYING: 'Đang triển khai',
  ACTIVE: 'Đang hoạt động'
};

const parseObject = (value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const parseArray = (value) => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (Array.isArray(value.rows)) return value.rows;
    if (Array.isArray(value.data)) return value.data;
  }
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
    if (parsed && Array.isArray(parsed.data)) return parsed.data;
    return [];
  } catch {
    return [];
  }
};

const scalarValue = (value) => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(scalarValue).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    return scalarValue(value.label ?? value.value ?? value.name ?? value.code ?? '');
  }
  return String(value).trim();
};

const userFieldId = (value) => {
  const raw = value && typeof value === 'object' ? (value.id ?? value.user_id ?? value.value) : value;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const getConfig = () => {
  const credentialsFile = process.env.GOOGLE_APPLICATION_CREDENTIALS || '';
  const missing = [];
  if (!process.env.PROPOSAL_GOOGLE_SHEETS_SPREADSHEET_ID) missing.push('Spreadsheet ID đề xuất chưa cấu hình');
  if (!process.env.PROPOSAL_GOOGLE_SHEETS_TAB_NAME) missing.push('Tên tab Google Sheet đề xuất chưa cấu hình');
  if (!credentialsFile || !fs.existsSync(credentialsFile)) missing.push('Không tìm thấy file service account trong backend');
  const pollMs = Math.max(1000, Math.min(60000, Number(process.env.PROPOSAL_SHEET_SYNC_POLL_MS) || 3000));
  return {
    configured: missing.length === 0,
    message: missing.join('; '),
    spreadsheetId: process.env.PROPOSAL_GOOGLE_SHEETS_SPREADSHEET_ID || '',
    tabName: process.env.PROPOSAL_GOOGLE_SHEETS_TAB_NAME || '',
    credentialsFile,
    pollMs
  };
};

const quoteTab = (tabName) => `'${String(tabName).replace(/'/g, "''")}'`;

const createSheetsClient = async (config) => {
  if (!config.configured) {
    const error = new Error(config.message || 'Google Sheet đề xuất chưa được cấu hình');
    error.statusCode = 503;
    throw error;
  }
  const auth = new google.auth.GoogleAuth({
    keyFile: config.credentialsFile,
    scopes: ['https://www.googleapis.com/auth/spreadsheets']
  });
  return google.sheets({ version: 'v4', auth: await auth.getClient() });
};

const parseOptions = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const optionLabel = (definitions, key, value, fallback = '') => {
  const normalized = scalarValue(value);
  if (!normalized) return fallback;
  const definition = (definitions || []).find((field) => field && field.key === key);
  const option = parseOptions(definition?.options).find((item) => {
    const optionValue = item && typeof item === 'object' ? (item.value ?? item.label) : item;
    return String(optionValue ?? '') === normalized;
  });
  if (option && typeof option === 'object') return String(option.label || option.value || normalized);
  return STATUS_FALLBACK_LABELS[normalized] || normalized || fallback;
};

const formatDateTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(date);
};

const formatStatusChangeTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Thời gian cập nhật trạng thái không hợp lệ');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(({ type, value: part }) => [type, part]));
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
};

const formatDate = (value, { padded = false } = {}) => {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    if (padded) {
      return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(value);
    }
    return new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(value);
  }
  const text = String(value).slice(0, 10);
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text;
};

const formatMoney = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return '';
  const amount = typeof value === 'number'
    ? value
    : Number(String(value ?? '').replace(/[^\d.-]/g, ''));
  return Number.isFinite(amount) ? `${new Intl.NumberFormat('vi-VN').format(amount)} ₫` : '';
};

const formatPoleScale = (value, definitions) => parseArray(value)
  .map((row) => {
    const model = scalarValue(row?.mo_hinh);
    const quantity = Number(row?.so_luong);
    const pole = scalarValue(row?.loai_tru || row?.ten_loai_tru);
    if (!pole) return '';
    const modelLabel = model
      ? optionLabel(definitions, 'mo_hinh_dau_tu', model, ({ NQ: 'Nhượng quyền', TDT: 'Tự đầu tư', LK: 'Liên kết', NQ_LK: 'Nhượng quyền + Liên kết' })[model] || model)
      : '';
    const quantityLabel = Number.isSafeInteger(quantity) && quantity > 0 ? quantity : '?';
    return `${modelLabel ? `${modelLabel}: ` : ''}${quantityLabel} × ${pole}`;
  })
  .filter(Boolean)
  .join('; ');

const PROPOSAL_POLE_FIELDS = {
  NQ: [{ model: 'NQ', field: 'loai_tru_nq' }],
  TDT: [{ model: 'TDT', field: 'tdt_tru' }],
  LK: [{ model: 'LK', field: 'loai_tru_lk' }],
  NQ_LK: [{ model: 'NQ', field: 'loai_tru_nq' }, { model: 'LK', field: 'loai_tru_lk' }]
};

const getProposalModelCode = (value) => {
  const model = scalarValue(value).trim().toUpperCase();
  if (['NQ', 'TDT', 'LK', 'NQ_LK'].includes(model)) return model;
  return '';
};

const parsePoleRows = (value, proposalId, field) => {
  if (value === null || value === undefined || value === '') return [];
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      console.warn(`[ProposalSheetSync] Đề xuất ${proposalId}: dữ liệu bảng ${field} không hợp lệ`);
      return [];
    }
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
  if (parsed && Array.isArray(parsed.data)) return parsed.data;
  console.warn(`[ProposalSheetSync] Đề xuất ${proposalId}: dữ liệu bảng ${field} không hợp lệ`);
  return [];
};

const getProposedPoleRows = (custom, proposalId) => {
  const model = getProposalModelCode(custom.mo_hinh_dau_tu);
  const configs = PROPOSAL_POLE_FIELDS[model] || [
    ...PROPOSAL_POLE_FIELDS.NQ, ...PROPOSAL_POLE_FIELDS.LK, ...PROPOSAL_POLE_FIELDS.TDT
  ];
  const rows = configs.flatMap((config) => {
    let rows = parsePoleRows(custom[config.field], proposalId, config.field);
    if (config.field === 'loai_tru_nq' && rows.length === 0) {
      rows = parsePoleRows(custom.loai_tru_nq_cs, proposalId, 'loai_tru_nq_cs');
    }
    return rows.map((row) => ({ ...row, mo_hinh: config.model }));
  });
  if (rows.length) return rows;
  const legacyPole = scalarValue(custom.loai_tru);
  if (!legacyPole) return [];
  return legacyPole.split(/[;+\n]/).map((part) => {
    const text = part.trim();
    const match = /^(\d+)\s*(?:[x×]\s*)?((?:AC|DC|GBT)\s*\d+.*)$/i.exec(text);
    return match
      ? { loai_tru: match[2], so_luong: Number(match[1]) }
      : { loai_tru: text, so_luong: custom.so_luong_tru };
  }).filter((row) => row.loai_tru);
};

const getPoleCategory = (value) => {
  const text = scalarValue(value).toUpperCase().trim();
  const match = /^(AC|DC|GBT)\s*[-_]?\s*(\d+)(?:\s*KW(?=$|[\s\-_(])|(?=$|[\s\-_(])|(?=S$|AC$))/.exec(text)
    || /^(\d+)\s*(GBT)(?:\s*KW)?$/.exec(text);
  if (!match) return null;
  const code = match[1] === 'GBT' || match[2] === 'GBT'
    ? `GBT${match[1] === 'GBT' ? match[2] : match[1]}`
    : `${match[1]}${match[2]}`;
  return POLE_CATEGORIES.some(([category]) => category === code) ? code : null;
};

const countPoleRows = (rows, proposalId, group) => {
  const counts = Object.fromEntries(POLE_CATEGORIES.map(([code]) => [code, rows.length ? 0 : '']));
  let unknown = 0;
  let invalid = 0;
  const invalidCategories = new Set();
  for (const row of rows) {
    const category = getPoleCategory(row?.loai_tru || row?.ten_loai_tru);
    const quantity = Number(row?.so_luong);
    if (!category) unknown++;
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      invalid++;
      if (category) invalidCategories.add(category);
    } else if (category) {
      counts[category] += quantity;
    }
  }
  for (const category of invalidCategories) counts[category] = '';
  if (unknown || invalid) {
    console.warn(`[ProposalSheetSync] Đề xuất ${proposalId}, ${group}: ${unknown} loại trụ chưa nhận diện, ${invalid} số lượng không hợp lệ`);
  }
  return counts;
};

const salesProfile = (user) => ({
  name: user?.full_name || '',
  department: user?.department || '',
  chucVu: user?.chuc_vu || ''
});

const resolveProposalManagers = (proposal, usersById = new Map()) => {
  const salesManager = salesProfile({
    full_name: proposal.sales_quan_ly_name || '',
    department: proposal.sales_quan_ly_department || '',
    chuc_vu: proposal.sales_quan_ly_chuc_vu || ''
  });
  const responsibleUser = (value) => {
    const id = userFieldId(value);
    const user = id ? usersById.get(Number(id)) : null;
    if (!user) return salesProfile({});
    return salesProfile({ full_name: user.full_name, department: user.department, chuc_vu: user.chuc_vu });
  };
  const chain = [
    salesManager,
    responsibleUser(parseObject(proposal.custom_data).nguoi_phu_trach),
    responsibleUser(parseObject(proposal.custom_data).nguoi_gio_phu_trach),
    responsibleUser(parseObject(proposal.custom_data).nguoi_de_xuat),
    salesProfile({ full_name: proposal.submitter_name, department: proposal.submitter_department, chuc_vu: proposal.submitter_chuc_vu }),
    salesProfile({ full_name: proposal.parent_name, department: proposal.parent_department, chuc_vu: proposal.parent_chuc_vu }),
    salesProfile({ full_name: proposal.grandparent_name, department: proposal.grandparent_department, chuc_vu: proposal.grandparent_chuc_vu })
  ];
  const areaDirector = chain.find((user) => isGdkv(user.chucVu, user.department) || isGdtt(user.chucVu, user.department));
  const centerDirectorUser = responsibleUser(parseObject(proposal.custom_data).nguoi_gio_phu_trach);
  const centerDirector = centerDirectorUser && isGdtt(centerDirectorUser.chucVu, centerDirectorUser.department)
    ? centerDirectorUser.name
    : chain.find((user) => isGdtt(user.chucVu, user.department))?.name || '';
  return {
    areaDirector: areaDirector?.name || '',
    areaDepartment: areaDirector?.department || '',
    centerDirector
  };
};

const departmentReviewLabel = ({ score, regradePending, legalDocsComplete, department }) => {
  if (regradePending) return `Đang chờ ${department} chấm lại`;
  if (score !== null && score !== undefined) return `Đã chấm (${score}/3)`;
  if (department === 'Pháp lý' && !legalDocsComplete) return 'Chờ bổ sung hồ sơ pháp lý';
  return 'Chưa chấm xong';
};

const getAllFieldDefinitions = async () => {
  const cacheKey = 'fielddefs:all:station_proposals';
  const cached = ttlCache.get(cacheKey);
  if (cached) return cached;
  const [rows] = await pool.query(
    'SELECT * FROM field_definitions WHERE entity = ? ORDER BY id ASC',
    ['station_proposals']
  );
  ttlCache.set(cacheKey, rows || [], EXPORT_FIELD_CACHE_TTL);
  return rows || [];
};

const getExportFields = (definitions) => {
  const explicitKeys = EXPLICIT_FIELD_KEYS;
  return (definitions || [])
    .filter((field) => field && field.key && !explicitKeys.has(field.key) && !EXPORT_EXCLUDED_FIELD_TYPES.has(field.type))
    .map((field) => ({ key: field.key, label: field.label || field.key, type: field.type, options: field.options }));
};

const isDataQt1Tab = (tabName) => tabName === 'Data_QT1' || tabName === 'TEST_Data_QT1';

const buildColumns = (fields, tabName) => {
  if (isDataQt1Tab(tabName)) {
    const base = BASE_COLUMNS.map((column) => column.key.startsWith('__proposed_') && column.kind === 'poleCount'
      ? { ...column, header: `ĐX_${column.header}` }
      : column);
    base.splice(base.findIndex((column) => column.kind === 'actualOnDate') + 1, 0, ...ON_STATION_COLUMNS);
    return [
      ...base,
      ...DATA_QT1_FIELDS.map(([key, header]) => ({ kind: 'field', key, header }))
    ];
  }
  return [
    ...BASE_COLUMNS,
    ...(fields || []).map((field) => ({ kind: 'field', key: field.key, header: field.label }))
  ];
};

const migratePoleColumns = async (sheets, config, fields, { apply = false } = {}) => {
  const columns = buildColumns(fields, config.tabName);
  const addedKinds = new Set(['areaDepartment', 'statusChangedAt', 'actualOnDate']);
  const withoutOnColumns = columns.filter((column) => !ON_STATION_COLUMNS.some((item) => item.kind === column.kind));
  const layouts = [columns, withoutOnColumns].flatMap((layout) => [layout, layout.filter((column) => !addedKinds.has(column.kind))])
    .map((layout) => ({
      expected: layout.map((column) => column.header),
      previous: layout.filter((column) => column.kind !== 'poleCount').map((column) => column.header)
    }));
  const [headerResponse, metadataResponse] = await Promise.all([
    sheets.spreadsheets.values.get({
      spreadsheetId: config.spreadsheetId,
      range: `${quoteTab(config.tabName)}!1:1`
    }),
    sheets.spreadsheets.get({
      spreadsheetId: config.spreadsheetId,
      fields: 'sheets(properties(sheetId,title),merges)'
    })
  ]);
  const existing = (headerResponse.data.values?.[0] || []).map((value) => String(value || '').trim());
  const sheet = (metadataResponse.data.sheets || []).find((item) => item.properties?.title === config.tabName);
  if (!sheet || !Number.isInteger(sheet.properties.sheetId)) throw new Error('Không tìm thấy tab Google Sheet cần chuyển đổi');
  if (layouts.some(({ expected }) => expected.every((header, index) => existing[index] === header))) {
    return { status: 'already_migrated' };
  }
  const layout = layouts.find(({ previous }) => previous.every((header, index) => existing[index] === header));
  if (!layout) {
    throw new Error('Header hiện tại không khớp cấu trúc cũ; không thể tự chèn cột an toàn');
  }
  const { expected, previous } = layout;
  const proposedIndex = previous.indexOf('Quy mô trụ đề xuất') + 1;
  const committedIndex = previous.indexOf('Quy mô trụ chốt') + 1;
  const count = POLE_CATEGORIES.length;
  if ((sheet.merges || []).some((range) =>
    [proposedIndex, committedIndex].some((index) =>
      (range.startColumnIndex || 0) < index && range.endColumnIndex > index))) {
    throw new Error('Có ô gộp cắt qua vị trí chèn cột; cần kiểm tra và xử lý thủ công');
  }
  if (!apply) return { status: 'ready', columnsPerGroup: count };
  const sheetId = sheet.properties.sheetId;
  const insert = (index) => ({
    insertDimension: {
      range: { sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + count },
      inheritFromBefore: false
    }
  });
  const header = (index) => ({
    updateCells: {
      range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: index, endColumnIndex: index + count },
      rows: [{ values: expected.slice(index, index + count).map((title) => ({ userEnteredValue: { stringValue: title } })) }],
      fields: 'userEnteredValue'
    }
  });
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: config.spreadsheetId,
    requestBody: {
      requests: [insert(committedIndex), insert(proposedIndex), header(proposedIndex), header(committedIndex + count)]
    }
  });
  const verification = await sheets.spreadsheets.values.get({
    spreadsheetId: config.spreadsheetId,
    range: `${quoteTab(config.tabName)}!1:1`
  });
  const updated = (verification.data.values?.[0] || []).map((value) => String(value || '').trim());
  if (!expected.every((value, index) => updated[index] === value)) {
    throw new Error('Đã gửi yêu cầu chèn cột nhưng header xác minh không khớp; kiểm tra Sheet trước khi chạy lại');
  }
  return { status: 'migrated', columnsPerGroup: count };
};

const resolveBaseRowValues = (proposal, definitions, serial, usersById) => {
  const custom = parseObject(proposal.custom_data);
  const proposer = custom.nguoi_de_xuat;
  const proposerId = userFieldId(proposer);
  const proposerUser = proposerId ? usersById.get(proposerId) : null;
  if (proposerId && !proposerUser?.full_name) {
    throw new Error(`Đề xuất ${proposal.id}: không tìm thấy người đề xuất #${proposerId}`);
  }
  const proposerName = proposerId ? proposerUser.full_name : scalarValue(proposer);
  const legalDocs = proposalGradingService.getLegalDocsState(custom);
  const modelCode = scalarValue(custom.mo_hinh_dau_tu);
  const modelFallback = {
    NQ: 'Nhượng quyền',
    TDT: 'Tự đầu tư',
    LK: 'Liên kết',
    NQ_LK: 'Nhượng quyền + Liên kết'
  }[modelCode] || modelCode;
  const landLabel = optionLabel(definitions, 'land_type', proposal.land_type, proposal.land_type || '');
  const statusLabel = optionLabel(definitions, 'status', proposal.status, STATUS_FALLBACK_LABELS[proposal.status] || proposal.status);
  const reviewLevel = proposal.review_level === null || proposal.review_level === undefined
    ? ''
    : REVIEW_LEVEL_LABELS[Number(proposal.review_level)] || `Mức ${proposal.review_level}`;
  const noteCode = String(proposal.note || '').trim();
  const noteLabel = GRADING_NOTE_LABELS[noteCode] || noteCode;
  const legalName = scalarValue(custom.lk_ten_phap_nhan || custom.nq_ten_khach_hang || proposal.owner_name);
  const phone = scalarValue(custom.lk_sdt || custom.nq_sdt || proposal.owner_phone);
  const managers = resolveProposalManagers(proposal, usersById);
  const province = scalarValue(custom.province);
  const ward = scalarValue(custom.xa_phuong || custom.ward);
  const region = optionLabel(definitions, 'vung_mien', custom.vung_mien, scalarValue(custom.vung_mien));
  const proposedRows = getProposedPoleRows(custom, proposal.id);
  const committedRows = parsePoleRows(proposal.chot_so_luong_tru, proposal.id, 'chot_so_luong_tru');
  const proposalScale = formatPoleScale(proposedRows, definitions);
  const scale = formatPoleScale(committedRows, definitions);
  const proposedCounts = countPoleRows(proposedRows, proposal.id, 'đề xuất');
  const committedCounts = countPoleRows(committedRows, proposal.id, 'chốt');
  const mapUrl = proposal.latitude !== null && proposal.latitude !== undefined
    && proposal.longitude !== null && proposal.longitude !== undefined
    ? `https://www.google.com/maps?q=${encodeURIComponent(`${proposal.latitude},${proposal.longitude}`)}`
    : '';
  return {
    __serial: serial,
    __proposal_id: String(proposal.id),
    __proposal_code: proposal.ma_de_xuat_gen || '',
    __created_at: formatDateTime(proposal.created_at),
    __submitter_name: proposerName || proposal.submitter_name || '',
    __area_director: managers.areaDirector,
    __area_department: managers.areaDepartment,
    __center_director: managers.centerDirector,
    __legal_name: legalName,
    __contact_phone: phone,
    __investment_model: optionLabel(definitions, 'mo_hinh_dau_tu', modelCode, modelFallback),
    __address: scalarValue(proposal.address || custom.address),
    __latitude: scalarValue(proposal.latitude),
    __longitude: scalarValue(proposal.longitude),
    __ward: ward,
    __province: province,
    __region: region,
    __land_type: landLabel,
    __area: scalarValue(custom.dien_tich_mat_bang),
    __proposed_scale: proposalScale,
    __committed_scale: scale,
    ...Object.fromEntries(POLE_CATEGORIES.map(([code]) => [`__proposed_${code}`, proposedCounts[code]])),
    ...Object.fromEntries(POLE_CATEGORIES.map(([code]) => [`__committed_${code}`, committedCounts[code]])),
    __total_cost: formatMoney(custom.tong_chi_phi),
    __committed_total: formatMoney(proposal.tong_gia_tri_chot),
    __proposal_status: statusLabel,
    __status_changed_at: formatStatusChangeTime(proposal.status_changed_at),
    __review_level: reviewLevel,
    __qh_status: departmentReviewLabel({
      score: proposal.quy_hoach_score,
      regradePending: Number(proposal.qh_regrade_pending) === 1,
      legalDocsComplete: legalDocs.complete,
      department: 'Quy hoạch'
    }),
    __pl_status: departmentReviewLabel({
      score: proposal.phap_ly_score,
      regradePending: Number(proposal.pl_regrade_pending) === 1,
      legalDocsComplete: legalDocs.complete,
      department: 'Pháp lý'
    }),
    __proposal_note: noteLabel,
    __expected_on_date: formatDate(proposal.ngay_du_kien_on),
    __actual_on_date: formatDate(proposal.actual_on_date, { padded: true }),
    __updated_at: formatDateTime(proposal.updated_at),
    __map_url: mapUrl
  };
};

const resolveFieldValue = (proposal, custom, key, definitions, usersById) => {
  const field = (definitions || []).find((item) => item && item.key === key) || null;
  const raw = proposal[key] !== undefined && proposal[key] !== null && proposal[key] !== ''
    ? proposal[key]
    : custom[key];
  const text = scalarValue(raw);
  switch (field?.type) {
    case 'select':
      return optionLabel(definitions, key, raw, text);
    case 'multiselect': {
      const rows = parseArray(raw);
      const labels = rows.map((row) => {
        const optionValue = row && typeof row === 'object' ? (row.label ?? row.value ?? row.name ?? row.code) : row;
        const option = parseOptions(field?.options).find((item) => {
          const value = item && typeof item === 'object' ? (item.value ?? item.label) : item;
          return String(value ?? '') === String(optionValue ?? '');
        });
        return option && typeof option === 'object' ? String(option.label || option.value) : String(optionValue ?? '');
      }).filter(Boolean);
      return labels.join('; ');
    }
    case 'boolean': {
      if (!text) return '';
      if (['true', '1'].includes(text.toLowerCase())) return 'Có';
      if (['false', '0'].includes(text.toLowerCase())) return 'Không';
      throw new Error(`Giá trị boolean không hợp lệ cho trường ${key}: ${text}`);
    }
    case 'user': {
      const rawId = raw && typeof raw === 'object'
        ? (raw.id ?? raw.user_id ?? null)
        : (raw === null || raw === undefined || raw === '' ? null : Number(raw));
      const user = rawId ? usersById.get(Number(rawId)) : null;
      return user ? user.full_name || '' : text;
    }
    default:
      return text;
  }
};

const mapProposalToRow = (proposal, fields, serial = '', usersById = new Map(), definitions = [], tabName) => {
  const custom = parseObject(proposal.custom_data);
  const values = resolveBaseRowValues(proposal, definitions, serial, usersById);
  if (isDataQt1Tab(tabName)) {
    values.__actual_on_date = actualOnDateSerial(proposal.actual_on_date, proposal.id);
  }
  if (isDataQt1Tab(tabName) && proposal.on_station_id != null) {
    const displayLabel = (labels, value, field) => {
      if (value == null || value === '') return '—';
      if (!Object.hasOwn(labels, value)) throw new Error(`Đề xuất ${proposal.id}: ${field} không hợp lệ`);
      return labels[value];
    };
    const model = scalarValue(custom.mo_hinh_dau_tu);
    const station = {
      ...proposal,
      mo_hinh_dau_tu: model,
      contract_amount: proposal.tong_gia_tri_chot,
      requires_deposit: readiness.getFinanceRequirements(model).requiresDeposit
    };
    const percent = stationDisplay.paidPercent(station);
    Object.assign(values, {
      __on_contract: displayLabel(stationDisplay.CONTRACT_LABELS, proposal.contract_status, 'trạng thái hợp đồng'),
      __on_power: displayLabel(stationDisplay.INFRA_LABELS, proposal.infra_power_status, 'trạng thái hạ tầng điện'),
      __on_site: displayLabel(stationDisplay.INFRA_LABELS, proposal.infra_site_status, 'trạng thái hạ tầng mặt bằng'),
      __on_finance: stationDisplay.financeLabel(station),
      __on_paid_percent: percent === null ? '' : percent / 100
    });
  }
  return buildColumns(fields, tabName).map(({ kind, key }) => kind === 'field'
    ? resolveFieldValue(proposal, custom, key, definitions, usersById)
    : ON_STATION_COLUMNS.some((column) => column.kind === kind) ? (values[key] ?? '') : values[key]);
};

const columnName = (columnNumber) => {
  let number = Number(columnNumber);
  let label = '';
  while (number > 0) {
    number -= 1;
    label = String.fromCharCode(65 + (number % 26)) + label;
    number = Math.floor(number / 26);
  }
  return label;
};

const inspectSheet = async (sheets, config, fields = []) => {
  const metadata = await sheets.spreadsheets.get({
    spreadsheetId: config.spreadsheetId,
    fields: 'sheets.properties'
  });
  const sheet = metadata.data.sheets?.find((item) => item.properties.title === config.tabName)?.properties;
  if (!sheet?.gridProperties) throw new Error('Không tìm thấy cấu trúc tab đồng bộ đề xuất');
  const width = buildColumns(fields, config.tabName).length;
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId: config.spreadsheetId,
    range: `${quoteTab(config.tabName)}!A2:${columnName(sheet.gridProperties.columnCount)}`,
    valueRenderOption: 'FORMULA'
  });
  const rows = response.data.values || [];
  const rowById = new Map();
  let maxSerial = 0;
  let lastOccupiedRow = 1;
  const orphanSerialRows = [];
  const shiftedBlocks = [];
  const duplicateRows = [];
  const invalidRows = [];
  const hasValue = (value) => value !== null && value !== undefined && String(value).trim() !== '';
  rows.forEach((row, index) => {
    const rowNumber = index + 2;
    if (row.some(hasValue)) lastOccupiedRow = rowNumber;
    for (let start = 1; start + 2 < row.length; start++) {
      if (/^[1-9]\d*$/.test(String(row[start] ?? ''))
          && /^[1-9]\d*$/.test(String(row[start + 1] ?? ''))
          && /^(NQ_LK|NQ|LK|TDT)_[A-Z0-9_]+_\d+$/.test(String(row[start + 2] ?? ''))) {
        shiftedBlocks.push({ row: rowNumber, start, id: String(row[start + 1]), code: String(row[start + 2]) });
      }
    }
    const first = String(row[0] ?? '').trim();
    const second = String(row[1] ?? '').trim();
    const firstNum = /^[1-9]\d*$/.test(first) && Number.isSafeInteger(Number(first)) ? Number(first) : null;
    const secondNum = /^[1-9]\d*$/.test(second) && Number.isSafeInteger(Number(second)) ? Number(second) : null;
    if (!second && row.slice(1, width).some(hasValue)) invalidRows.push(rowNumber);
    if (second && secondNum === null) invalidRows.push(rowNumber);
    if (firstNum !== null && !second && !row.slice(1, width).some(hasValue)) orphanSerialRows.push(rowNumber);
    const id = secondNum !== null ? String(secondNum) : '';
    const serial = firstNum !== null && secondNum !== null ? firstNum : null;
    if (!id) return;
    if (rowById.has(id)) duplicateRows.push({ id, row: rowNumber, firstRow: rowById.get(id).row });
    else rowById.set(id, { row: rowNumber, serial });
    if (serial && serial > maxSerial) maxSerial = serial;
  });
  return { rowById, maxSerial, orphanSerialRows, shiftedBlocks, duplicateRows, invalidRows,
    rows, sheet, width, lastOccupiedRow };
};

const readSheetRows = async (sheets, config, fields) => {
  const result = await inspectSheet(sheets, config, fields);
  if (result.shiftedBlocks.length) {
    const block = result.shiftedBlocks[0];
    throw new Error(`Dữ liệu đề xuất bị lệch tại ${columnName(block.start + 1)}${block.row}; cần sao lưu và phục hồi Sheet trước khi đồng bộ`);
  }
  if (result.duplicateRows.length) {
    const duplicate = result.duplicateRows[0];
    throw new Error(`ID đề xuất ${duplicate.id} bị trùng trên Google Sheet tại dòng ${duplicate.firstRow}, ${duplicate.row}`);
  }
  if (result.invalidRows.length) throw new Error(`ID đề xuất không hợp lệ hoặc thiếu tại dòng ${result.invalidRows[0]}`);
  return result;
};

const chunks = (items, size) => {
  const result = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
};

const compactSheetSerials = async (sheets, config, rowById) => {
  const ordered = [...rowById.values()].sort((a, b) => a.row - b.row);
  const updates = ordered.map((entry, index) => ({
    range: `${quoteTab(config.tabName)}!A${entry.row}`,
    values: [[index + 1]]
  }));
  for (const batch of chunks(updates, SHEET_WRITE_BATCH_SIZE)) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: config.spreadsheetId,
      requestBody: { valueInputOption: 'RAW', data: batch }
    });
  }
};

const loadProposals = async (proposalIds, tabName) => {
  if (!proposalIds.length) return [];
  const useStatusLog = isDataQt1Tab(tabName);
  const statusTime = useStatusLog
    ? 'CASE WHEN status_log.id IS NULL THEN pst.changed_at ELSE status_log.created_at END'
    : 'pst.changed_at';
  const statusLogJoin = useStatusLog
    ? `LEFT JOIN proposal_activity_logs status_log ON status_log.id = (
         SELECT l.id FROM proposal_activity_logs l
          WHERE l.proposal_id = p.id AND l.action = 'status_change'
            AND NOT (l.from_status <=> l.to_status)
          ORDER BY l.created_at DESC, l.id DESC LIMIT 1
       )`
    : '';
  const onColumns = useStatusLog ? `,
            cs.id AS on_station_id, cs.contract_status, cs.infra_power_status, cs.infra_site_status,
            cs.deposit_status, cs.payment_status, cs.deposit_refund_required,
            (SELECT COALESCE(SUM(i.amount), 0) FROM charging_station_invoices i WHERE i.charging_station_id = cs.id AND i.invoice_type = 'DEPOSIT') AS deposit_total,
            (SELECT COALESCE(SUM(i.amount), 0) FROM charging_station_invoices i WHERE i.charging_station_id = cs.id AND i.invoice_type = 'PAYMENT') AS payment_total,
            (SELECT COALESCE(SUM(i.amount), 0) FROM charging_station_invoices i WHERE i.charging_station_id = cs.id AND i.invoice_type = 'REFUND') AS refund_total` : '';
  const [rows] = await pool.query(
    `SELECT p.*, cs.on_date AS actual_on_date${onColumns}, ${statusTime} AS status_changed_at,
            ${useStatusLog ? 'status_log.id' : 'NULL'} AS status_log_id,
            u.full_name AS submitter_name,
            JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.department')) AS submitter_department,
            JSON_UNQUOTE(JSON_EXTRACT(u.custom_data, '$.chuc_vu')) AS submitter_chuc_vu,
            parent.full_name AS parent_name,
            JSON_UNQUOTE(JSON_EXTRACT(parent.custom_data, '$.department')) AS parent_department,
            JSON_UNQUOTE(JSON_EXTRACT(parent.custom_data, '$.chuc_vu')) AS parent_chuc_vu,
            grandparent.full_name AS grandparent_name,
            JSON_UNQUOTE(JSON_EXTRACT(grandparent.custom_data, '$.department')) AS grandparent_department,
            JSON_UNQUOTE(JSON_EXTRACT(grandparent.custom_data, '$.chuc_vu')) AS grandparent_chuc_vu,
            sm.full_name AS sales_quan_ly_name,
            JSON_UNQUOTE(JSON_EXTRACT(sm.custom_data, '$.department')) AS sales_quan_ly_department,
            JSON_UNQUOTE(JSON_EXTRACT(sm.custom_data, '$.chuc_vu')) AS sales_quan_ly_chuc_vu,
            EXISTS (
              SELECT 1 FROM proposal_requests r
               WHERE r.proposal_id = p.id AND r.request_type = 'RE_GRADE' AND r.status = 'OPEN'
                 AND r.target_department = 'QH'
            ) AS qh_regrade_pending,
            EXISTS (
              SELECT 1 FROM proposal_requests r
               WHERE r.proposal_id = p.id AND r.request_type = 'RE_GRADE' AND r.status = 'OPEN'
                 AND r.target_department = 'PL'
            ) AS pl_regrade_pending
        FROM station_proposals p
        LEFT JOIN charging_stations cs ON cs.proposal_id = p.id
        LEFT JOIN proposal_status_change_times pst ON pst.proposal_id = p.id
        ${statusLogJoin}
        LEFT JOIN users u ON u.id = p.user_id
        LEFT JOIN users parent ON parent.id = u.parent_id
        LEFT JOIN users grandparent ON grandparent.id = parent.parent_id
        LEFT JOIN users sm ON sm.id = CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED)
        WHERE p.id IN (${proposalIds.map(() => '?').join(',')})`,
    proposalIds
  );
  for (const row of rows) {
    if (row.status_log_id != null && !row.status_changed_at) {
      throw new Error(`Đề xuất ${row.id}: nhật ký đổi trạng thái không có thời gian`);
    }
  }
  return rows;
};

const writeSheetRows = async (sheets, config, jobs, proposalsById, fields, definitions, usersById = new Map()) => {
  const tab = quoteTab(config.tabName);
  const index = await readSheetRows(sheets, config, fields);
  const { rowById, maxSerial, orphanSerialRows } = index;
  const columns = buildColumns(fields, config.tabName);
  const endColumn = columnName(columns.length);
  const updates = [];
  const newRows = [];
  const clears = [];
  let nextSerial = maxSerial + 1;
  let nextRow = index.lastOccupiedRow + 1;
  const jobIds = new Set();

  for (const job of jobs) {
    const id = String(job.proposal_id);
    if (jobIds.has(id)) throw new Error(`ID đề xuất ${id} bị trùng trong lô đồng bộ`);
    jobIds.add(id);
    const existing = rowById.get(id);
    if (job.operation === 'DELETE' || !proposalsById.has(Number(job.proposal_id))) {
      if (existing) clears.push(`${tab}!A${existing.row}:${endColumn}${existing.row}`);
      continue;
    }
    const proposal = proposalsById.get(Number(job.proposal_id));
    if (existing) {
      const serial = existing.serial || nextSerial++;
      updates.push({
        range: `${tab}!A${existing.row}:${endColumn}${existing.row}`,
        values: [mapProposalToRow(proposal, fields, serial, usersById, definitions, config.tabName)]
      });
    } else {
      const row = nextRow++;
      const write = {
        range: `${tab}!A${row}:${endColumn}${row}`,
        values: [mapProposalToRow(proposal, fields, nextSerial++, usersById, definitions, config.tabName)]
      };
      newRows.push(write);
      updates.push(write);
    }
  }

  if (newRows.length) {
    const lastRow = nextRow - 1;
    if (lastRow > index.sheet.gridProperties.rowCount) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: config.spreadsheetId,
        requestBody: { requests: [{ appendDimension: {
          sheetId: index.sheet.sheetId, dimension: 'ROWS',
          length: lastRow - index.sheet.gridProperties.rowCount
        } }] }
      });
    }
    const destination = await sheets.spreadsheets.values.get({
      spreadsheetId: config.spreadsheetId,
      range: `${tab}!A${index.lastOccupiedRow + 1}:${endColumn}${lastRow}`,
      valueRenderOption: 'FORMULA'
    });
    if ((destination.data.values || []).some((row) => row.some((value) => String(value ?? '').trim()))) {
      throw new Error('Vùng ghi đề xuất mới đã có dữ liệu; tải lại Sheet trước khi thử lại');
    }
  }
  for (const batch of chunks(updates, SHEET_WRITE_BATCH_SIZE)) {
    const result = await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: config.spreadsheetId,
      requestBody: { valueInputOption: 'RAW', data: batch }
    });
    if (result.data.responses?.length !== batch.length
        || batch.some((write, i) => {
          const actual = result.data.responses[i]?.updatedRange?.split('!').at(-1);
          return actual !== write.range.split('!').at(-1);
        })) {
      throw new Error('Google Sheet trả vùng ghi không đúng; kiểm tra Sheet trước khi thử lại');
    }
  }
  for (const batch of chunks(clears, SHEET_WRITE_BATCH_SIZE)) {
    await sheets.spreadsheets.values.batchClear({
      spreadsheetId: config.spreadsheetId,
      requestBody: { ranges: batch }
    });
  }
  if (orphanSerialRows.length) {
    for (const batch of chunks(orphanSerialRows, SHEET_WRITE_BATCH_SIZE)) {
      await sheets.spreadsheets.values.batchClear({
        spreadsheetId: config.spreadsheetId,
        requestBody: { ranges: batch.map((row) => `${tab}!A${row}`) }
      });
    }
  }
  const updatedIndex = await readSheetRows(sheets, config, fields);
  for (const job of jobs) {
    const id = String(job.proposal_id);
    const exists = updatedIndex.rowById.has(id);
    const deleted = job.operation === 'DELETE' || !proposalsById.has(Number(job.proposal_id));
    if (exists === deleted) throw new Error(`Không xác minh được ID đề xuất ${id} tại cột B sau khi ghi Sheet`);
    if (!deleted) {
      const write = updates.find((item) => String(item.values[0][1]) === id);
      const row = Number(/!A(\d+):/.exec(write.range)[1]);
      if (updatedIndex.rowById.get(id).row !== row) throw new Error(`Đề xuất ${id} không nằm đúng dòng đã ghi`);
    }
  }
  if (clears.length > 0 || orphanSerialRows.length > 0) {
    await compactSheetSerials(sheets, config, updatedIndex.rowById);
  }
};

const assertHeader = async (sheets, config, fields) => {
  const tab = quoteTab(config.tabName);
  const columns = buildColumns(fields, config.tabName);
  const endColumn = columnName(columns.length);
  const response = await sheets.spreadsheets.values.get({ spreadsheetId: config.spreadsheetId, range: `${tab}!1:1` });
  const existing = (response.data.values?.[0] || []).map((value) => String(value || '').trim());
  const expected = columns.map((column) => column.header);
  if (expected.every((header, index) => existing[index] === header)) return;
  const firstOnColumn = columns.findIndex((column) => column.kind === 'onContract');
  if (firstOnColumn >= 0
      && ON_STATION_COLUMNS.every((_, offset) => !existing[firstOnColumn + offset])
      && expected.every((header, index) => (index >= firstOnColumn && index < firstOnColumn + ON_STATION_COLUMNS.length)
        || existing[index] === header)) {
    const first = columnName(firstOnColumn + 1);
    const last = columnName(firstOnColumn + ON_STATION_COLUMNS.length);
    const cells = await sheets.spreadsheets.values.get({
      spreadsheetId: config.spreadsheetId, range: `${tab}!${first}2:${last}`, valueRenderOption: 'FORMULA'
    });
    if ((cells.data.values || []).some((row) => row.some((value) => String(value ?? '').trim()))) {
      throw new Error('Không thể đặt header ON trạm vì các cột mới đã có dữ liệu. Hãy sao lưu và kiểm tra Sheet.');
    }
    await sheets.spreadsheets.values.update({
      spreadsheetId: config.spreadsheetId, range: `${tab}!${first}1:${last}1`,
      valueInputOption: 'RAW', requestBody: { values: [expected.slice(firstOnColumn, firstOnColumn + ON_STATION_COLUMNS.length)] }
    });
    return;
  }
  const statusTimeIndex = columns.findIndex((column) => column.kind === 'statusChangedAt');
  if (!existing[statusTimeIndex]
      && expected.every((header, index) => index === statusTimeIndex || existing[index] === header)) {
    const column = columnName(statusTimeIndex + 1);
    const cells = await sheets.spreadsheets.values.get({
      spreadsheetId: config.spreadsheetId, range: `${tab}!${column}2:${column}`, valueRenderOption: 'FORMULA'
    });
    if ((cells.data.values || []).some((row) => row.some((value) => String(value ?? '').trim()))) {
      throw new Error('Không thể đặt header thời gian trạng thái vì cột đã có dữ liệu. Hãy sao lưu và kiểm tra Sheet.');
    }
    await sheets.spreadsheets.values.update({
      spreadsheetId: config.spreadsheetId, range: `${tab}!${column}1`,
      valueInputOption: 'RAW', requestBody: { values: [[expected[statusTimeIndex]]] }
    });
    return;
  }
  const matchesPrefix = existing.every((header, index) => header === expected[index]);
  if (matchesPrefix && existing.length < expected.length) {
    const firstColumn = columnName(existing.length + 1);
    const cells = await sheets.spreadsheets.values.get({
      spreadsheetId: config.spreadsheetId,
      range: `${tab}!${firstColumn}2:${endColumn}`,
      valueRenderOption: 'FORMULA'
    });
    if ((cells.data.values || []).some((row) => row.some((value) => String(value ?? '').trim()))) {
      throw new Error('Không thể thêm cột đồng bộ vì vùng cột mới đã có dữ liệu. Hãy sao lưu và kiểm tra Sheet.');
    }
    await sheets.spreadsheets.values.update({
      spreadsheetId: config.spreadsheetId,
      range: `${tab}!${firstColumn}1:${endColumn}1`,
      valueInputOption: 'RAW',
      requestBody: { values: [expected.slice(existing.length)] }
    });
    return;
  }
  throw new Error('Header Google Sheet không khớp cấu hình hiện tại. Hãy sao lưu và đối chiếu cấu trúc trước khi đồng bộ.');
};

const ensureDataQt1Formats = async (sheets, config, fields) => {
  if (!isDataQt1Tab(config.tabName)) return;
  const columns = buildColumns(fields, config.tabName);
  const formats = [
    { kind: 'actualOnDate', type: 'DATE', pattern: 'dd/MM/yyyy' },
    { kind: 'onPaidPercent', type: 'PERCENT', pattern: '0%' }
  ];
  const metadata = await sheets.spreadsheets.get({
    spreadsheetId: config.spreadsheetId, fields: 'sheets(properties(sheetId,title))'
  });
  const sheet = (metadata.data.sheets || []).find((item) => item.properties?.title === config.tabName);
  if (!sheet || !Number.isInteger(sheet.properties.sheetId)) throw new Error('Không tìm thấy tab Google Sheet cần định dạng');
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: config.spreadsheetId,
    requestBody: { requests: formats.map(({ kind, type, pattern }) => {
      const index = columns.findIndex((column) => column.kind === kind);
      if (index < 0) throw new Error(`Không tìm thấy cột Google Sheet cần định dạng: ${kind}`);
      return { repeatCell: {
        range: { sheetId: sheet.properties.sheetId, startRowIndex: 1, startColumnIndex: index, endColumnIndex: index + 1 },
        cell: { userEnteredFormat: { numberFormat: { type, pattern } } },
        fields: 'userEnteredFormat.numberFormat'
      } };
    }) }
  });
};

const refreshManualRun = async (runId) => {
  if (!runId) return;
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(status = 'DONE' AND synced_version >= requested_version) AS synced,
            SUM(status = 'FAILED') AS failed,
            SUM(status IN ('PENDING','PROCESSING')) AS pending,
            MAX(CASE WHEN status = 'FAILED' THEN last_error END) AS last_error
       FROM proposal_sheet_sync_queue WHERE manual_run_id = ?`,
    [runId]
  );
  const counts = rows[0] || {};
  const total = Number(counts.total || 0);
  const synced = Number(counts.synced || 0);
  const failed = Number(counts.failed || 0);
  const pending = Number(counts.pending || 0);
  const complete = pending === 0 && synced + failed >= total;
  const status = complete ? (failed > 0 ? 'FAILED' : 'SUCCESS') : 'RUNNING';
  await pool.query(
    `UPDATE proposal_sheet_sync_runs
        SET status = ?, total_count = ?, synced_count = ?, failed_count = ?,
            started_at = COALESCE(started_at, NOW()),
            completed_at = IF(? = 1, NOW(), NULL),
            error_message = IF(? = 1, ?, NULL)
      WHERE id = ? AND status IN ('QUEUED','RUNNING')`,
    [status, total, synced, failed, complete ? 1 : 0, failed > 0 ? 1 : 0, counts.last_error || 'Một số đề xuất không đồng bộ được', runId]
  );
  if (complete) {
    await pool.query(
      `UPDATE proposal_sheet_sync_queue SET manual_run_id = NULL
        WHERE manual_run_id = ? AND status IN ('DONE','FAILED')`,
      [runId]
    );
  }
};

const updateSuccessfulJob = async (job) => {
  await pool.query(
    `UPDATE proposal_sheet_sync_queue
        SET synced_version = GREATEST(synced_version, ?),
            status = IF(requested_version > ?, 'PENDING', 'DONE'),
            attempt_count = 0,
            next_attempt_at = IF(requested_version > ?, NOW(), NULL), last_error = NULL,
            last_synced_at = IF(requested_version > ?, last_synced_at, NOW()), updated_at = NOW()
      WHERE proposal_id = ?`,
    [job.requested_version, job.requested_version, job.requested_version, job.requested_version, job.proposal_id]
  );
};

const updateFailedJob = async (job, error) => {
  const maxed = Number(job.attempt_number) >= MAX_ATTEMPTS;
  const delaySeconds = Math.min(3600, 5 * (2 ** Math.max(0, Number(job.attempt_number) - 1)));
  await pool.query(
    `UPDATE proposal_sheet_sync_queue
        SET status = IF(requested_version > ?, 'PENDING', ?),
            attempt_count = IF(requested_version > ?, 0, attempt_count),
            next_attempt_at = IF(requested_version > ?, NOW(), IF(? = 1, NULL, DATE_ADD(NOW(), INTERVAL ? SECOND))),
            last_error = ?, updated_at = NOW()
      WHERE proposal_id = ? AND status = 'PROCESSING'`,
    [job.requested_version, maxed ? 'FAILED' : 'PENDING', job.requested_version, job.requested_version,
      maxed ? 1 : 0, delaySeconds, String(error?.message || 'Lỗi đồng bộ').slice(0, 2000), job.proposal_id]
  );
};

const refreshRunsForJobs = async (jobs) => {
  const proposalIds = [...new Set(jobs.map((job) => Number(job.proposal_id)).filter(Boolean))];
  if (!proposalIds.length) return;
  const [rows] = await pool.query(
    `SELECT DISTINCT manual_run_id FROM proposal_sheet_sync_queue
      WHERE proposal_id IN (${proposalIds.map(() => '?').join(',')}) AND manual_run_id IS NOT NULL`,
    proposalIds
  );
  const runIds = new Set(rows.map((row) => Number(row.manual_run_id)).filter(Boolean));
  jobs.forEach((job) => { if (job.manual_run_id) runIds.add(Number(job.manual_run_id)); });
  for (const runId of runIds) await refreshManualRun(runId);
};

const processBatch = async (limit = BATCH_SIZE) => {
  const config = getConfig();
  if (!config.configured) return { processed: 0, disabled: true };
  const connection = await pool.getConnection();
  let lockAcquired = false;
  let selectedJobs = [];
  try {
    const [lockRows] = await connection.query('SELECT GET_LOCK(?, 0) AS acquired', [LOCK_NAME]);
    lockAcquired = Number(lockRows[0]?.acquired) === 1;
    if (!lockAcquired) return { processed: 0, skipped: true };

    await pool.query(
      `UPDATE proposal_sheet_sync_queue
          SET status = 'PENDING', attempt_count = 0, next_attempt_at = NOW(), updated_at = NOW()
        WHERE status = 'PROCESSING' AND updated_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE)`
    );
    const [jobs] = await pool.query(
      `SELECT proposal_id, operation, requested_version, attempt_count, manual_run_id
         FROM proposal_sheet_sync_queue
        WHERE status IN ('PENDING','FAILED')
          AND attempt_count < ?
          AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
        ORDER BY COALESCE(next_attempt_at, updated_at), proposal_id
        LIMIT ?`,
      [MAX_ATTEMPTS, limit]
    );
    if (!jobs.length) return { processed: 0 };
    const claimedJobs = [];
    for (const job of jobs) {
      job.attempt_number = Number(job.attempt_count || 0) + 1;
      const [claim] = await pool.query(
        `UPDATE proposal_sheet_sync_queue
            SET status = 'PROCESSING', attempt_count = ?, updated_at = NOW()
          WHERE proposal_id = ? AND requested_version = ? AND status IN ('PENDING','FAILED')`,
        [job.attempt_number, job.proposal_id, job.requested_version]
      );
      if (!claim.affectedRows) continue;
      claimedJobs.push(job);
      selectedJobs.push(job);
      if (job.manual_run_id) {
        await pool.query(
          `UPDATE proposal_sheet_sync_runs SET status = 'RUNNING', started_at = COALESCE(started_at, NOW())
            WHERE id = ? AND status = 'QUEUED'`,
          [job.manual_run_id]
        );
      }
    }
    if (!claimedJobs.length) return { processed: 0 };

    const upsertIds = claimedJobs.filter((job) => job.operation === 'UPSERT').map((job) => Number(job.proposal_id));
    const [proposalRows, definitions] = await Promise.all([
      loadProposals(upsertIds, config.tabName),
      getAllFieldDefinitions()
    ]);
    const fields = getExportFields(definitions);
    let usersById = new Map();
    const userIdSet = new Set();
    for (const proposal of proposalRows) {
      const custom = parseObject(proposal.custom_data);
      const proposerId = userFieldId(custom.nguoi_de_xuat);
      if (proposerId) userIdSet.add(proposerId);
      for (const field of fields) {
        if (field.type !== 'user') continue;
        const raw = proposal[field.key] !== undefined && proposal[field.key] !== null && proposal[field.key] !== ''
          ? proposal[field.key]
          : custom[field.key];
        const rawId = raw && typeof raw === 'object'
          ? (raw.id ?? raw.user_id ?? null)
          : (raw === null || raw === undefined || raw === '' ? null : Number(raw));
        if (rawId) userIdSet.add(Number(rawId));
      }
    }
    if (userIdSet.size) {
      const userIdList = [...userIdSet];
      const [userRows] = await pool.query(
        `SELECT id, full_name,
                JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS department,
                JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.chuc_vu')) AS chuc_vu
           FROM users WHERE id IN (${userIdList.map(() => '?').join(',')})`,
        userIdList
      );
      usersById = new Map(userRows.map((user) => [user.id, user]));
    }
    const proposalsById = new Map(proposalRows.map((proposal) => [Number(proposal.id), proposal]));
    const sheets = await createSheetsClient(config);
    await assertHeader(sheets, config, fields);
    await writeSheetRows(sheets, config, claimedJobs, proposalsById, fields, definitions, usersById);
    await ensureDataQt1Formats(sheets, config, fields);

    for (const job of claimedJobs) await updateSuccessfulJob(job);
    await refreshRunsForJobs(claimedJobs);
    return { processed: claimedJobs.length };
  } catch (error) {
    for (const job of selectedJobs) {
      job.attempt_number = Number(job.attempt_number || Number(job.attempt_count || 0) + 1);
      await updateFailedJob(job, error).catch((logError) => {
        console.error('[ProposalSheetSync] failed to update retry state:', logError.message);
      });
    }
    await refreshRunsForJobs(selectedJobs).catch((runError) => {
      console.error('[ProposalSheetSync] failed to update daily run:', runError.message);
    });
    console.error('[ProposalSheetSync] batch failed:', error.message);
    return { processed: 0, error: error.message };
  } finally {
    if (lockAcquired) {
      await connection.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]).catch(() => {});
    }
    connection.release();
  }
};

const startDailySync = async (triggeredBy) => {
  const config = getConfig();
  if (!config.configured) {
    const error = new Error(config.message || 'Google Sheet đề xuất chưa được cấu hình');
    error.statusCode = 503;
    throw error;
  }
  const connection = await pool.getConnection();
  let lockAcquired = false;
  let transactionStarted = false;
  try {
    const [lockRows] = await connection.query('SELECT GET_LOCK(?, 0) AS acquired', [MANUAL_LOCK_NAME]);
    lockAcquired = Number(lockRows[0]?.acquired) === 1;
    if (!lockAcquired) {
      const error = new Error('Đang tạo một lượt đồng bộ cuối ngày khác');
      error.statusCode = 409;
      throw error;
    }
    await connection.beginTransaction();
    transactionStarted = true;
    const [activeRuns] = await connection.query(
      `SELECT id, status, total_count, synced_count, failed_count, created_at
         FROM proposal_sheet_sync_runs WHERE status IN ('QUEUED','RUNNING')
        ORDER BY id DESC LIMIT 1 FOR UPDATE`
    );
    if (activeRuns.length) {
      await connection.commit();
      transactionStarted = false;
      return { ...activeRuns[0], alreadyRunning: true };
    }

    const [rangeRows] = await connection.query(
      `SELECT '1970-01-01 00:00:00' AS date_from,
              DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS date_to`
    );
    const dateFrom = rangeRows[0].date_from;
    const dateTo = rangeRows[0].date_to;
    const [countRows] = await connection.query(
      `SELECT COUNT(*) AS total FROM (
         SELECT p.id AS proposal_id FROM station_proposals p
         UNION
         SELECT proposal_id FROM proposal_sheet_sync_queue WHERE status IN ('PENDING','PROCESSING','FAILED')
       ) changed_proposals`
    );
    const total = Number(countRows[0]?.total || 0);
    const [runResult] = await connection.query(
      `INSERT INTO proposal_sheet_sync_runs
         (trigger_type, status, triggered_by, date_from, date_to, total_count, started_at, completed_at)
       VALUES ('DAILY_MANUAL', ?, ?, ?, ?, ?, IF(? = 0, NOW(), NULL), IF(? = 0, NOW(), NULL))`,
      [total === 0 ? 'SUCCESS' : 'QUEUED', triggeredBy || null, dateFrom, dateTo, total, total, total]
    );
    const runId = runResult.insertId;
    if (total > 0) {
      await connection.query(
        `INSERT INTO proposal_sheet_sync_queue
         (proposal_id, operation, requested_version, synced_version, status, attempt_count, next_attempt_at, manual_run_id)
         SELECT changed_proposals.proposal_id, 'UPSERT', 1, 0, 'PENDING', 0, NOW(), ?
           FROM (
             SELECT p.id AS proposal_id FROM station_proposals p
           ) changed_proposals
          ON DUPLICATE KEY UPDATE
            requested_version = proposal_sheet_sync_queue.requested_version + 1,
            operation = 'UPSERT',
            status = IF(proposal_sheet_sync_queue.status = 'PROCESSING', 'PROCESSING', 'PENDING'),
            attempt_count = IF(proposal_sheet_sync_queue.status = 'PROCESSING', proposal_sheet_sync_queue.attempt_count, 0),
           next_attempt_at = NOW(),
           manual_run_id = VALUES(manual_run_id),
           last_error = NULL,
           updated_at = NOW()` ,
        [runId]
      );
    }
    await connection.query(
      `UPDATE proposal_sheet_sync_queue
          SET attempt_count = IF(status = 'FAILED', 0, attempt_count),
              last_error = IF(status = 'FAILED', NULL, last_error),
              status = IF(status = 'FAILED', 'PENDING', status),
              next_attempt_at = NOW(), manual_run_id = ?, updated_at = NOW()
        WHERE status IN ('PENDING','PROCESSING','FAILED')`,
      [runId]
    );
    const [created] = await connection.query('SELECT * FROM proposal_sheet_sync_runs WHERE id = ?', [runId]);
    await connection.commit();
    transactionStarted = false;
    return { ...created[0], alreadyRunning: false };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    if (lockAcquired) await connection.query('SELECT RELEASE_LOCK(?)', [MANUAL_LOCK_NAME]).catch(() => {});
    connection.release();
  }
};

const getStatus = async () => {
  const config = getConfig();
  const [[runs], [counts], [errors]] = await Promise.all([
    pool.query(
      `SELECT id, trigger_type, status, triggered_by, date_from, date_to,
              total_count, synced_count, failed_count, error_message, started_at, completed_at, created_at
         FROM proposal_sheet_sync_runs ORDER BY id DESC LIMIT 5`
    ),
    pool.query(
      `SELECT SUM(status IN ('PENDING','PROCESSING')) AS pending_count,
              SUM(status = 'FAILED') AS failed_count
         FROM proposal_sheet_sync_queue`
    ),
    pool.query(
      `SELECT last_error FROM proposal_sheet_sync_queue
        WHERE status IN ('PENDING','FAILED') AND last_error IS NOT NULL
        ORDER BY (status = 'FAILED') DESC, updated_at DESC LIMIT 1`
    )
  ]);
  return {
    configured: config.configured,
    message: config.message,
    spreadsheetUrl: config.spreadsheetId
      ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(config.spreadsheetId)}/edit`
      : '',
    pollMs: config.pollMs,
    pendingCount: Number(counts[0]?.pending_count || 0),
    failedCount: Number(counts[0]?.failed_count || 0),
    lastError: errors[0]?.last_error || null,
    activeRun: runs.find((run) => ['QUEUED','RUNNING'].includes(run.status)) || null,
    recentRuns: runs
  };
};

exports.HEADERS = BASE_COLUMNS.map((column) => column.header);
exports.getConfig = getConfig;
exports.getStatus = getStatus;
exports.startDailySync = startDailySync;
exports.processBatch = processBatch;
exports.mapProposalToRow = mapProposalToRow;
exports.getExportFields = getExportFields;
exports.buildColumns = buildColumns;
exports.ensureDataQt1Formats = ensureDataQt1Formats;
exports.getAllFieldDefinitions = getAllFieldDefinitions;
exports.assertHeader = assertHeader;
exports.writeSheetRows = writeSheetRows;
exports.inspectSheet = inspectSheet;
exports.columnName = columnName;
exports.loadProposals = loadProposals;
exports.createSheetsClient = createSheetsClient;
exports.migratePoleColumns = migratePoleColumns;
exports.LOCK_NAME = LOCK_NAME;
