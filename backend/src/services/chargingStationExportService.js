const ExcelJS = require('exceljs');
const stationService = require('./chargingStationService');
const { CONTRACT_LABELS: CONTRACT, INFRA_LABELS: INFRA, financeLabel } = require('./chargingStationDisplay');

const STAGES = ['thong-tin-chung', 'khoi-tao-hop-dong', 'xay-dung-ha-tang', 'giao-tru', 'lap-tru', 'nghiem-thu', 'on-tram'];
const COLUMNS = [
  ['Mã trạm', 18], ['Trạng thái hợp đồng', 24], ['Hạ tầng điện', 18], ['Hạ tầng mặt bằng', 20],
  ['Trạng thái tài chính', 34], ['Trạng thái giao trụ', 30], ['Trạng thái lắp trụ', 23],
  ['Trạng thái nghiệm thu', 30], ['Trạng thái ON trạm', 25], ['Mã đề xuất', 23], ['Tên pháp nhân', 32],
  ['SĐT', 17], ['Mô hình', 30], ['Địa chỉ chi tiết', 48], ['Tỉnh/thành phố', 23], ['Vùng miền', 18],
  ['Vĩ độ', 15], ['Kinh độ', 15], ['Link Google Maps', 48], ['Người đề xuất', 25],
  ['Người phụ trách', 25], ['GĐTTKD', 25], ['Quy mô trụ chốt', 45], ['Thời gian tạo đề xuất', 25],
  ['Tổng chi phí', 20]
];
const MODELS = { NQ: 'Nhượng quyền', LK: 'Liên kết', TDT: 'Tự đầu tư', NQ_LK: 'Nhượng quyền + Liên kết' };
const REGIONS = { Bac: 'Miền Bắc', Trung: 'Miền Trung', Nam: 'Miền Nam' };
const DELIVERY = { NOT: 'Chưa giao', SHIPPING: 'Đang vận chuyển', PARTIAL: 'Đã giao một phần',
  DONE: 'Đã giao hàng thành công', FAILED: 'Giao thất bại', RETURN_PENDING: 'Có chuyến chờ hoàn hàng', RETURNED: 'Đã hoàn' };
const INSTALLATION = { NOT: 'Chưa lắp trụ', DOING: 'Đang lắp trụ', DONE: 'Đã lắp xong' };
const ACCEPTANCE = { NOT: 'Chưa nghiệm thu', DOING: 'Đã nghiệm thu một phần', DONE: 'Đã nghiệm thu' };
const ON = { NOT: 'Chưa tích hợp', DOING: 'Đã tích hợp một phần', DONE: 'Đã tích hợp xong' };
const localDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium'
});
const text = (value) => {
  const label = value && typeof value === 'object' ? value.label ?? value.full_name ?? value.name ?? value.value : value;
  return ['number', 'string'].includes(typeof label) ? String(label).trim() : '';
};
const json = (value) => typeof value === 'string' ? JSON.parse(value) : value;
const number = (value) => text(value) && Number.isFinite(Number(value)) ? Number(value) : null;
const cost = (value) => {
  if (typeof value === 'number') return number(value);
  const amount = text(value).replace(/\s*(?:VNĐ|VND|₫|đ)$/i, '');
  if (/^-?\d{1,3}([., ])\d{3}(?:\1\d{3})*$/.test(amount)) return Number(amount.replace(/[., ]/g, ''));
  return number(amount);
};
const label = (options, value) => Object.hasOwn(options, value) ? options[value] : '';

const exportRow = (row) => {
  const data = json(row.proposal_data) || {};
  const scale = json(row.chot_so_luong_tru);
  const latitude = number(row.latitude);
  const longitude = number(row.longitude);
  const mapUrl = text(data.link_google_map) || text(data.link_gg_map) || (
    latitude !== null && longitude !== null ? `https://www.google.com/maps?q=${latitude},${longitude}` : ''
  );
  const model = text(data.mo_hinh_dau_tu);
  const region = text(data.vung_mien);
  const created = number(row.proposal_created_epoch);
  return [
    text(row.ma_tram), label(CONTRACT, row.contract_status), label(INFRA, row.infra_power_status), label(INFRA, row.infra_site_status),
    financeLabel(row), label(DELIVERY, row.filter_delivery_status),
    label(INSTALLATION, row.filter_installation_status), label(ACCEPTANCE, row.filter_acceptance_status),
    label(ON, row.filter_on_status),
    text(row.ma_de_xuat), text(data.lk_ten_phap_nhan) || text(data.nq_ten_khach_hang) || text(row.owner_name),
    text(data.lk_sdt) || text(data.nq_sdt) || text(row.owner_phone), label(MODELS, model) || model,
    text(row.address), text(data.province), label(REGIONS, region) || region, latitude, longitude, mapUrl,
    text(row.proposer_name), text(row.assignee_name) || text(data.nguoi_phu_trach),
    text(row.director_name) || text(data.nguoi_giao_phu_trach),
    (Array.isArray(scale) ? scale : []).map((item) => {
      const count = number(item?.so_luong ?? item?.quantity);
      const pole = text(item?.loai_tru) || text(item?.ten_loai_tru);
      const modelCode = text(item?.mo_hinh);
      return count > 0 && pole ? `${modelCode ? `${modelCode}_` : ''}${count} ${pole}` : '';
    }).filter(Boolean).join(' + '),
    created === null ? '' : localDateTime.format(created * 1000).replace(', ', ' '),
    cost(data.tong_chi_phi) ?? cost(data.investment_cost)
  ];
};

const buildExport = async ({ stage, tab = 'need', search = '', user, filters = {} }) => {
  if (!STAGES.includes(stage) || !['need', 'completed', 'all'].includes(tab) || typeof search !== 'string') {
    throw Object.assign(new Error('Bước, tab hoặc từ khóa ON trạm không hợp lệ'), { statusCode: 400 });
  }
  const rows = await stationService.listChargingStationsForExport({ stage, tab, search, user, filters });
  if (!rows.length) throw Object.assign(new Error('Không có ON trạm phù hợp để xuất Excel'), { statusCode: 404 });

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('ON trạm', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = COLUMNS.map(([header, width]) => ({ header, width }));
  sheet.getRow(1).font = { bold: true };
  sheet.autoFilter = { from: 'A1', to: 'Y1' };
  sheet.getColumn(25).numFmt = '#,##0.##';
  for (const row of rows) sheet.addRow(exportRow(row));

  const stamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium'
  }).format(new Date()).replace(/[-:]/g, '').replace(' ', '_');
  return { workbook, filename: `on-tram_${stage}_${tab}_${stamp}.xlsx` };
};

module.exports = { buildExport };
