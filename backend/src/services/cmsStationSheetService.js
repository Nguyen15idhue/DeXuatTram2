const cmsApi = require('./cmsApiService');
const reports = require('../modules/reports/services/cmsReportService');
const { createKeyedSheetWriter } = require('./cmsVehicleSheetService');

const TAB_NAME = 'Danh_sach_tram_sac';
const HEADERS = [
  'Id_tram', 'Ma_tram_sac', 'Ten_tram_sac', 'Trang_thai', 'Dia_chi',
  'Vi_do', 'Kinh_do', 'Area_ID', 'Ngay_van_hanh', 'Loai_xe',
  'Ten_lien_he', 'SDT_lien_he', 'Don_vi_van_hanh', 'Tong_so_tru', 'So_tru_DC',
  'So_tru_AC', 'So_tru_ket_noi', 'Tong_cong_suat_kW', 'Tong_sung_DC', 'Tong_sung_AC',
  'Sung_DC_kha_dung', 'Sung_AC_kha_dung', 'Tong_giao_dich', 'Tong_dien_nang_kWh', 'Ngay_tao',
  'Ngay_cap_nhat', 'So_tru_hoat_dong', 'So_tru_loi', 'Ghi_chu_loi_tru'
];
const CUSTOMER_TAB = 'Danh_sach_khach_hang';
const MIN_POLE_WATTS = 3000;
// Trạng thái trụ lỗi/mất kết nối (case-insensitive) — trạng thái lạ không nằm đây vẫn tính khỏe khi connected=1.
const BAD_POINT_STATUSES = new Set([
  'FAULT', 'FAULTED', 'UNAVAILABLE', 'INACTIVE', 'DELETED', 'MAINTENANCE'
]);
const STATUS_LABELS = {
  NORMAL: 'Đang hoạt động',
  MAINTAINING: 'Đang bảo trì',
  DELETED: 'Đã xóa',
  STOPPED: 'Ngừng hoạt động'
};
let currentRun = null;
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

const getConfig = () => {
  const base = reports.getConfig();
  const enabled = process.env.CMS_STATION_SHEET_ENABLED === 'true';
  const vehicleTab = String(process.env.CMS_VEHICLE_SHEET_TAB_NAME || 'thong_tin_xe').trim();
  const conflict = [base.tabName, 'Phien_sac_raw', vehicleTab, CUSTOMER_TAB, 'Danh_sach_dia_diem']
    .some(name => String(name || '').toLowerCase() === TAB_NAME.toLowerCase());
  return {
    enabled, tabName: TAB_NAME, configured: enabled && base.configured && !conflict,
    message: !enabled ? 'Chưa bật đồng bộ danh sách trạm sạc (CMS_STATION_SHEET_ENABLED).'
      : !base.configured ? base.message : conflict ? 'Tab trạm sạc trùng với tab CMS khác.' : '',
    spreadsheetId: base.spreadsheetId, credentialsFile: base.credentialsFile
  };
};

const text = value => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw error('CMS trả trường trạm sạc không hợp lệ', 502);
  return value.trim() || null;
};
const timestamp = value => {
  const result = text(value);
  if (result && !Number.isFinite(Date.parse(result))) throw error('CMS trả ngày trạm sạc không hợp lệ', 502);
  return result;
};
const statusLabel = value => {
  const raw = text(value);
  if (raw == null) return null;
  return STATUS_LABELS[raw.toUpperCase()] ?? raw;
};
const projectStation = row => {
  const id = String(row.stationId ?? '').trim();
  if (!/^[1-9]\d*$/.test(id)) throw error('CMS trả mã trạm không hợp lệ', 502);
  const createdAt = timestamp(row.createdAt);
  const updatedAt = timestamp(row.updatedAt);
  const cps = (Array.isArray(row.chargePoints) ? row.chargePoints : [])
    .filter(point => (Number(point.power) || 0) > MIN_POLE_WATTS);
  const isHealthyPoint = point => Number(point.connected) === 1
    && !BAD_POINT_STATUSES.has(String(point.status || '').trim().toUpperCase());
  const brokenPoints = cps.filter(point => !isHealthyPoint(point));
  const faultReasons = [...new Set(brokenPoints
    .map(point => String(point.reason || '').trim())
    .filter(Boolean))];
  const connectorsOf = type => cps
    .filter(point => point.type === type)
    .map(point => ({
      connected: Number(point.connected) === 1,
      list: Array.isArray(point.chargeConnectors) ? point.chargeConnectors : []
    }));
  const dc = connectorsOf('DC');
  const ac = connectorsOf('AC');
  const countConnectors = groups => groups.reduce((sum, group) => sum + group.list.length, 0);
  const countAvailable = groups => groups.reduce((sum, group) => sum + (
    group.connected ? group.list.filter(connector => connector.status === 'AVAILABLE').length : 0
  ), 0);
  const vehicleTypes = Array.isArray(row.vehicleTypes)
    ? row.vehicleTypes.filter(value => typeof value === 'string' && value.trim()).join(', ')
    : '';
  const contacts = [row.contactPhone, row.phone]
    .map(value => { const result = text(value); return result; })
    .find(Boolean) || null;
  const powerKw = cps.reduce((sum, point) => sum + (Number(point.power) || 0), 0) / 1000;
  const transactionCount = Number(row.totalTransactions);
  const energyKwh = (Number(row.totalEnergy) || 0) / 1000;
  return {
    stationId: id,
    values: [
      id, text(row.stationCode), text(row.name), statusLabel(row.status), text(row.address),
      row.latitude ?? null, row.longitude ?? null, row.areaId ?? null,
      timestamp(row.operationalDate), vehicleTypes,
      text(row.contactName), contacts,
      text(row.chargeOperator?.name),
      cps.length,
      cps.filter(point => point.type === 'DC').length,
      cps.filter(point => point.type === 'AC').length,
      cps.filter(point => Number(point.connected) === 1).length,
      powerKw,
      countConnectors(dc), countConnectors(ac),
      countAvailable(dc), countAvailable(ac),
      Number.isFinite(transactionCount) ? transactionCount : 0,
      energyKwh,
      createdAt, updatedAt,
      cps.length - brokenPoints.length,
      brokenPoints.length,
      faultReasons.join(' | ')
    ]
  };
};

const getStatus = () => {
  const { enabled, configured, message, tabName } = getConfig();
  return { enabled, configured, message, tabName, schedule: 'Mỗi ngày 06:00 (Asia/Ho_Chi_Minh)', run: currentRun };
};

const startRun = ({ trigger = 'manual' } = {}) => {
  if (currentRun?.status === 'RUNNING') throw error('Đồng bộ trạm sạc đang chạy. Vui lòng thử lại sau.', 409);
  const config = getConfig();
  if (!config.configured) throw error(config.message, 503);
  const run = { trigger, status: 'RUNNING', startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null };
  currentRun = run;
  setImmediate(async () => {
    try {
      const client = cmsApi.createClient();
      await client.renewKey();
      const stations = (await client.getStations()).map(projectStation);
      const writer = await createKeyedSheetWriter(config, {
        headers: HEADERS, key: 'stationId', keyLabel: 'mã trạm', toRow: row => row.values
      });
      run.result = { total: stations.length, ...await writer.write(stations) };
      run.status = 'SUCCESS';
    } catch (cause) {
      console.error('[CmsStationSheet] Đồng bộ thất bại:', cause.message);
      run.error = cause.message;
      run.status = 'FAILED';
    } finally {
      run.finishedAt = new Date().toISOString();
    }
  });
  return run;
};

module.exports = { getConfig, getStatus, startRun, projectStation, HEADERS, TAB_NAME };
