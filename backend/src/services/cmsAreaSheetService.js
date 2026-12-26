const cmsApi = require('./cmsApiService');
const reports = require('../modules/reports/services/cmsReportService');
const { createKeyedSheetWriter } = require('./cmsVehicleSheetService');

const TAB_NAME = 'Danh_sach_dia_diem';
const HEADERS = [
  'Area_ID', 'Parent_ID', 'Ten_dia_diem', 'Ma_loai', 'Tinh_TP_ID', 'Ten_tinh_TP',
  'Ma_thue_khu_vuc', 'Ban_kinh_m', 'Mo_ta', 'Ngay_tao', 'Ngay_cap_nhat'
];
const CUSTOMER_TAB = 'Danh_sach_khach_hang';
const STATION_TAB = 'Danh_sach_tram_sac';
let currentRun = null;
const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

const getConfig = () => {
  const base = reports.getConfig();
  const enabled = process.env.CMS_AREA_SHEET_ENABLED === 'true';
  const vehicleTab = String(process.env.CMS_VEHICLE_SHEET_TAB_NAME || 'thong_tin_xe').trim();
  const conflict = [base.tabName, 'Phien_sac_raw', vehicleTab, CUSTOMER_TAB, STATION_TAB]
    .some(name => String(name || '').toLowerCase() === TAB_NAME.toLowerCase());
  return {
    enabled, tabName: TAB_NAME, configured: enabled && base.configured && !conflict,
    message: !enabled ? 'Chưa bật đồng bộ địa điểm/khu vực (CMS_AREA_SHEET_ENABLED).'
      : !base.configured ? base.message : conflict ? 'Tab địa điểm/khu vực trùng với tab CMS khác.' : '',
    spreadsheetId: base.spreadsheetId, credentialsFile: base.credentialsFile
  };
};

const text = value => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw error('CMS trả trường khu vực không hợp lệ', 502);
  return value.trim() || null;
};
const timestamp = value => {
  const result = text(value);
  if (result && !Number.isFinite(Date.parse(result))) throw error('CMS trả ngày khu vực không hợp lệ', 502);
  return result;
};

const flattenAreaTree = tree => {
  if (!tree || typeof tree !== 'object' || Array.isArray(tree)) throw error('CMS trả cây khu vực không hợp lệ', 502);
  const rows = [];
  const walk = (node, province) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) throw error('CMS trả cây khu vực không hợp lệ', 502);
    const idRaw = typeof node.areaId === 'number' ? node.areaId : Number(String(node.areaId ?? '').trim());
    if (!Number.isSafeInteger(idRaw) || idRaw <= 0) throw error('CMS trả mã khu vực không hợp lệ', 502);
    const createdAt = timestamp(node.createdAt);
    const updatedAt = timestamp(node.updatedAt);
    const name = text(node.name);
    const typeCode = text(node.typeCode);
    const currentProvince = typeCode === 'P' ? { id: idRaw, name } : province;
    rows.push({
      areaId: idRaw,
      values: [
        idRaw,
        node.parentId ?? '',
        name,
        typeCode,
        currentProvince?.id ?? '',
        currentProvince?.name ?? '',
        node.taxAreaId ?? '',
        node.radius ?? '',
        text(node.description) ?? '',
        createdAt,
        updatedAt
      ]
    });
    if (Array.isArray(node.subAreas)) {
      for (const child of node.subAreas) walk(child, currentProvince);
    }
  };
  walk(tree, null);
  return rows;
};

const getStatus = () => {
  const { enabled, configured, message, tabName } = getConfig();
  return { enabled, configured, message, tabName, schedule: 'Mỗi ngày 06:00 (Asia/Ho_Chi_Minh)', run: currentRun };
};

const startRun = ({ trigger = 'manual' } = {}) => {
  if (currentRun?.status === 'RUNNING') throw error('Đồng bộ địa điểm/khu vực đang chạy. Vui lòng thử lại sau.', 409);
  const config = getConfig();
  if (!config.configured) throw error(config.message, 503);
  const run = { trigger, status: 'RUNNING', startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null };
  currentRun = run;
  setImmediate(async () => {
    try {
      const client = cmsApi.createClient();
      await client.renewKey();
      const areas = flattenAreaTree(await client.getAreaTree());
      const writer = await createKeyedSheetWriter(config, {
        headers: HEADERS, key: 'areaId', keyLabel: 'mã khu vực', toRow: row => row.values
      });
      run.result = { total: areas.length, ...await writer.write(areas) };
      run.status = 'SUCCESS';
    } catch (cause) {
      console.error('[CmsAreaSheet] Đồng bộ thất bại:', cause.message);
      run.error = cause.message;
      run.status = 'FAILED';
    } finally {
      run.finishedAt = new Date().toISOString();
    }
  });
  return run;
};

module.exports = { getConfig, getStatus, startRun, flattenAreaTree, HEADERS, TAB_NAME };
