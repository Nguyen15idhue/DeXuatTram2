const ExcelJS = require('exceljs');

const COLUMNS = [
  ['Mã đề xuất', 22],
  ['Tên pháp nhân', 32],
  ['SĐT liên hệ', 18],
  ['Mô hình đầu tư', 24],
  ['Quy mô trụ', 42],
  ['Người đề xuất', 26],
  ['Phòng ban đề xuất', 28],
  ['Miền đề xuất', 18],
  ['Người phụ trách', 26],
  ['Tỉnh/Thành phố', 24],
  ['Địa chỉ chi tiết', 48],
  ['Thời gian tạo', 22],
  ['Lần cập nhật cuối', 22],
  ['Số lần YC cập nhật thông tin', 28],
  ['Trạng thái Quy trình', 32]
];

const MODEL_LABELS = {
  NQ: 'Nhượng quyền',
  TDT: 'Tự đầu tư',
  LK: 'Liên kết',
  NQ_LK: 'Nhượng quyền + Liên kết'
};

const REGION_LABELS = {
  Bac: 'Miền Bắc',
  Trung: 'Miền Trung',
  Nam: 'Miền Nam'
};

const parseJson = (value, fallback) => {
  if (typeof value !== 'string') return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const customDataOf = row => parseJson(row?.custom_data, {}) || {};

const fieldValue = (row, key) => {
  const custom = customDataOf(row);
  const value = row?.[key] ?? custom[key];
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.value ?? value.label ?? value.name ?? value.code ?? value;
  }
  return value;
};

const text = value => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'object') {
    const label = value.label ?? value.full_name ?? value.name ?? value.value;
    return label === undefined || label === null ? '' : String(label).trim();
  }
  return String(value).trim();
};

const optionLabel = (fieldDefs, key, value, fallback = value) => {
  const raw = text(value);
  if (!raw) return '';
  const definition = fieldDefs.find(field => field.key === key);
  const options = parseJson(definition?.options, []);
  if (!Array.isArray(options)) return text(fallback);
  const option = options.find(item => String(item?.value) === raw);
  return text(option?.label) || text(fallback);
};

const tableRows = value => {
  const parsed = parseJson(value, []);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.rows)) return parsed.rows;
  if (Array.isArray(parsed?.data)) return parsed.data;
  return [];
};

const poleText = (row, defaultModel = '') => {
  const model = text(row?.mo_hinh ?? row?.model ?? defaultModel).toUpperCase();
  const quantityValue = Number(text(row?.so_luong ?? row?.quantity));
  const quantity = Number.isFinite(quantityValue) && quantityValue > 0 ? Math.trunc(quantityValue) : 1;
  const pole = text(row?.loai_tru ?? row?.ten_loai_tru ?? row?.pole_type);
  if (!model && !pole) return '';
  return `${model ? `${model}_` : ''}${quantity}${pole ? ` ${pole}` : ''}`;
};

const proposalScale = row => {
  const committed = tableRows(fieldValue(row, 'chot_so_luong_tru')).map(item => poleText(item)).filter(Boolean);
  if (committed.length) return committed.join(' + ');

  const model = text(fieldValue(row, 'mo_hinh_dau_tu')).toUpperCase();
  const configs = model === 'TDT'
    ? [['tdt_tru', 'TDT']]
    : model === 'NQ'
      ? [['loai_tru_nq', 'NQ']]
      : model === 'LK'
        ? [['loai_tru_lk', 'LK']]
        : model === 'NQ_LK'
          ? [['loai_tru_nq', 'NQ'], ['loai_tru_lk', 'LK']]
          : [['loai_tru_nq', 'NQ'], ['loai_tru_lk', 'LK'], ['tdt_tru', 'TDT']];
  const proposed = configs.flatMap(([key, poleModel]) => tableRows(fieldValue(row, key))
    .map(item => poleText(item, poleModel))
    .filter(Boolean));
  if (proposed.length) return proposed.join(' + ');

  const legacyPole = text(fieldValue(row, 'loai_tru'));
  return legacyPole ? poleText({
    loai_tru: legacyPole,
    so_luong: fieldValue(row, 'so_luong_tru')
  }, model) : '';
};

const legalName = row => text(
  fieldValue(row, 'lk_ten_phap_nhan') ||
  fieldValue(row, 'nq_ten_khach_hang') ||
  row?.owner_name
);

const contactPhone = row => text(
  fieldValue(row, 'lk_sdt') ||
  fieldValue(row, 'nq_sdt') ||
  row?.owner_phone
);

const dateTime = value => {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return text(value);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'short',
    timeStyle: 'medium'
  }).format(date);
};

const mapProposalRow = (row, fieldDefs) => {
  const model = fieldValue(row, 'mo_hinh_dau_tu');
  const status = row?.status;
  const region = text(fieldValue(row, 'vung_mien'));
  return [
    text(row?.ma_de_xuat) || `#${row?.id}`,
    legalName(row),
    contactPhone(row),
    optionLabel(fieldDefs, 'mo_hinh_dau_tu', model, MODEL_LABELS[text(model)] || model),
    proposalScale(row),
    text(row?.user_name),
    text(row?.owner_department),
    REGION_LABELS[region] || region,
    text(row?.manager_name),
    text(fieldValue(row, 'province')),
    text(row?.address),
    dateTime(row?.created_at),
    dateTime(row?.updated_at),
    Number(row?.supplement_request_count) || 0,
    optionLabel(fieldDefs, 'status', status, status)
  ];
};

const buildWorkbook = (proposals, fieldDefs = []) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Đánh giá layout', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });
  sheet.columns = COLUMNS.map(([header, width]) => ({ header, width }));
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = { from: 'A1', to: 'O1' };
  for (const proposal of proposals) sheet.addRow(mapProposalRow(proposal, fieldDefs));
  return workbook;
};

module.exports = { buildWorkbook, mapProposalRow };
