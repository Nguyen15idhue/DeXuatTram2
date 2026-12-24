const cmsApi = require('./cmsApiService');
const reports = require('../modules/reports/services/cmsReportService');
const { createKeyedSheetWriter } = require('./cmsVehicleSheetService');

const TAB_NAME = 'Danh_sach_khach_hang';
const HEADERS = [
  'Mã CMS', 'Mã khách hàng', 'Tên khách hàng', 'Số điện thoại', 'Email',
  'Trạng thái', 'Giới tính', 'Biển số xe', 'Loại giá sạc',
  'Ngày tạo', 'Ngày cập nhật', 'Hoạt động gần nhất'
];
let currentRun = null;
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

const getConfig = () => {
  const base = reports.getConfig();
  const enabled = process.env.CMS_CUSTOMER_SHEET_ENABLED === 'true';
  const vehicleTab = String(process.env.CMS_VEHICLE_SHEET_TAB_NAME || 'thong_tin_xe').trim();
  const conflict = [base.tabName, 'Phien_sac_raw', vehicleTab, 'Danh_sach_tram_sac', 'Danh_sach_dia_diem']
    .some(name => String(name || '').toLowerCase() === TAB_NAME.toLowerCase());
  return {
    enabled, tabName: TAB_NAME, configured: enabled && base.configured && !conflict,
    message: !enabled ? 'Chưa bật đồng bộ danh sách khách hàng (CMS_CUSTOMER_SHEET_ENABLED).'
      : !base.configured ? base.message : conflict ? 'Tab khách hàng trùng với tab CMS khác.' : '',
    spreadsheetId: base.spreadsheetId, credentialsFile: base.credentialsFile
  };
};

const text = value => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw error('CMS trả trường khách hàng không hợp lệ', 502);
  return value.trim() || null;
};
const timestamp = value => {
  const result = text(value);
  if (result && !Number.isFinite(Date.parse(result))) throw error('CMS trả ngày khách hàng không hợp lệ', 502);
  return result;
};
const projectCustomer = row => {
  const id = String(row.userId ?? '').trim();
  if (!/^[1-9]\d*$/.test(id)) throw error('CMS trả mã khách hàng không hợp lệ', 502);
  const plates = row.plates == null ? null : [...new Set(row.plates.map(text).filter(Boolean))].join(', ') || null;
  let price = null;
  if (row.discountRate != null && row.discountRate !== '') {
    const raw = row.discountRate;
    if ((typeof raw !== 'number' && typeof raw !== 'string')
      || (typeof raw === 'string' && !raw.trim())) throw error('CMS trả tỷ lệ giảm giá không hợp lệ', 502);
    const rate = Number(raw);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw error('CMS trả tỷ lệ giảm giá không hợp lệ', 502);
    price = rate === 0 ? 'Tiêu chuẩn' : `Ưu đãi ${Number((rate * 100).toPrecision(12))}%`;
  }
  return {
    userId: id, values: [id, text(row.userCode), text(row.fullname), text(row.phone), text(row.email),
      text(row.status), text(row.gender), plates, price,
      timestamp(row.createdAt), timestamp(row.updatedAt), timestamp(row.lastActive)]
  };
};

const getStatus = () => {
  const { enabled, configured, message, tabName } = getConfig();
  return { enabled, configured, message, tabName, schedule: 'Mỗi giờ (Asia/Ho_Chi_Minh)', run: currentRun };
};

const startRun = ({ trigger = 'manual' } = {}) => {
  if (currentRun?.status === 'RUNNING') throw error('Đồng bộ khách hàng đang chạy. Vui lòng thử lại sau.', 409);
  const config = getConfig();
  if (!config.configured) throw error(config.message, 503);
  const run = { trigger, status: 'RUNNING', startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null };
  currentRun = run;
  setImmediate(async () => {
    try {
      const client = cmsApi.createClient();
      await client.renewKey();
      const customers = (await client.getCustomerDirectory()).map(projectCustomer);
      const writer = await createKeyedSheetWriter(config, {
        headers: HEADERS, key: 'userId', keyLabel: 'mã khách hàng', toRow: row => row.values
      });
      run.result = { total: customers.length, ...await writer.write(customers) };
      run.status = 'SUCCESS';
    } catch (cause) {
      console.error('[CmsCustomerSheet] Đồng bộ thất bại:', cause.message);
      run.error = cause.message;
      run.status = 'FAILED';
    } finally {
      run.finishedAt = new Date().toISOString();
    }
  });
  return run;
};

module.exports = { getConfig, getStatus, startRun, projectCustomer, HEADERS, TAB_NAME };
