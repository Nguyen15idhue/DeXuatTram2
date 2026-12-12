const pool = require('../../../../utils/db');
const { normalize } = require('../../../leads/services/leadAccessService');

function parseRows(value, allowObject = false) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'object') return allowObject ? [value] : [];
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
    return allowObject && parsed && typeof parsed === 'object' ? [parsed] : [];
  } catch (error) {
    console.warn('[proposalMapDisplay] Dữ liệu trụ không phải JSON hợp lệ:', error.message);
    return [];
  }
}

function summarize(rows, includeTotal = true) {
  const groups = Object.create(null);
  rows.forEach((row) => {
    if (!row) return;
    const name = row.loai_tru || 'Trụ';
    groups[name] = (groups[name] || 0) + (Number(row.so_luong) || 0);
  });
  const parts = Object.entries(groups).map(([name, qty]) => (qty > 0 ? `${qty}× ${name}` : name));
  const total = Object.values(groups).reduce((a, b) => a + b, 0);
  return includeTotal && total > 0 ? `${parts.join(' + ')} (tổng ${total} trụ)` : parts.join(' + ');
}

function mainSummary(item) {
  const rows = value => parseRows(value, true).filter(row => row && (row.loai_tru || row.so_luong));
  const tdt = () => summarize(rows(item.tdt_tru));
  const nq = () => summarize(rows(item.loai_tru_nq));
  const lk = () => summarize(rows(item.loai_tru_lk));
  if (item.mo_hinh_dau_tu === 'TDT') return tdt() || item.loai_tru || '';
  if (item.mo_hinh_dau_tu === 'NQ') return nq() || item.loai_tru || '';
  if (item.mo_hinh_dau_tu === 'LK') return lk();
  if (item.mo_hinh_dau_tu === 'NQ_LK') return summarize([...rows(item.loai_tru_nq), ...rows(item.loai_tru_lk)]) || item.loai_tru || '';
  return tdt() || nq() || lk() || item.loai_tru || '';
}

function nearbySummary(item) {
  const rows = [...parseRows(item.tdt_tru), ...parseRows(item.loai_tru_nq), ...parseRows(item.loai_tru_lk)];
  return rows.length > 0 ? summarize(rows) : item.loai_tru || '';
}

const isPrivilegedMapUser = user => !!user && ['ADMIN', 'SUPER_ADMIN'].includes(user.role);
async function canViewMapPoleGroups(user) {
  if (isPrivilegedMapUser(user)) return true;
  if (!user?.id) return false;
  const [rows] = await pool.query(
    "SELECT JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS department FROM users WHERE id = ? AND status = 'ACTIVE'",
    [user.id]
  );
  return normalize(rows[0]?.department) === 'ban tong giam doc';
}
const POLE_LABELS = { NQ: 'Trụ NQ', LK: 'Trụ LK', TDT: 'Trụ TDT', OTHER: 'Trụ chưa xác định mô hình' };

function groupedPoleSummary(rows) {
  const groups = new Map();
  for (const { model, row } of rows) {
    if (!row || typeof row !== 'object' || (!row.loai_tru && !row.so_luong)) continue;
    if (!groups.has(model)) groups.set(model, []);
    groups.get(model).push(row);
  }
  return ['NQ', 'LK', 'TDT', 'OTHER']
    .filter(model => groups.has(model))
    .map(model => ({ label: POLE_LABELS[model], value: summarize(groups.get(model), false) }));
}

function privilegedPoleGroups(item) {
  let committed = item.chot_so_luong_tru;
  if (typeof committed === 'string') {
    try {
      committed = JSON.parse(committed);
    } catch {
      console.warn('[proposalMapDisplay] Trụ chốt không hợp lệ, đề xuất:', item.id);
      return [{ label: 'Trụ chốt', value: 'Dữ liệu không hợp lệ' }];
    }
  }
  if (committed !== null && committed !== undefined && !Array.isArray(committed)) {
    console.warn('[proposalMapDisplay] Trụ chốt không phải danh sách, đề xuất:', item.id);
    return [{ label: 'Trụ chốt', value: 'Dữ liệu không hợp lệ' }];
  }
  if (committed?.length) {
    let invalid = false;
    const rows = committed.flatMap(row => {
      const quantity = Number(row?.so_luong);
      if (!row || typeof row !== 'object' || typeof row.loai_tru !== 'string'
        || !row.loai_tru.trim() || !Number.isInteger(quantity) || quantity <= 0) {
        invalid = true;
        return [];
      }
      const model = String(row.mo_hinh || '').trim().toUpperCase();
      return [{ model: POLE_LABELS[model] ? model : 'OTHER', row: { loai_tru: row.loai_tru.trim(), so_luong: quantity } }];
    });
    const groups = groupedPoleSummary(rows);
    if (invalid) {
      console.warn('[proposalMapDisplay] Có dòng trụ chốt không hợp lệ, đề xuất:', item.id);
      groups.push({ label: 'Trụ chốt', value: 'Có dữ liệu không hợp lệ' });
    }
    return groups;
  }

  const fields = { NQ: 'loai_tru_nq', LK: 'loai_tru_lk', TDT: 'tdt_tru' };
  const model = item.mo_hinh_dau_tu;
  const models = model === 'NQ_LK' ? ['NQ', 'LK']
    : fields[model] ? [model] : ['NQ', 'LK', 'TDT'];
  return groupedPoleSummary(models.flatMap(key =>
    parseRows(item[fields[key]], true).map(row => ({ model: key, row }))
  ));
}

function forMap(item, user, showPoleGroups = isPrivilegedMapUser(user)) {
  const result = { ...item };
  delete result.chot_so_luong_tru;
  if (showPoleGroups) {
    result.map_pole_groups = privilegedPoleGroups(item);
  } else {
    delete result.map_pole_groups;
  }
  if (!isPrivilegedMapUser(user)) {
    result.map_pole_summary = mainSummary(item);
    result.nearby_pole_summary = nearbySummary(item);
    delete result.address;
    delete result.mo_hinh_dau_tu;
    delete result.tdt_tru;
    delete result.loai_tru_nq;
    delete result.loai_tru_lk;
  }
  if (!user) {
    delete result.on_workflow_status;
    delete result.on_contract_status;
    delete result.status_started_at;
    delete result.status_started_estimated;
    delete result.map_status_started_at;
    delete result.map_status_started_estimated;
    for (const key of ['owner_name', 'owner_phone', 'gdkv_name', 'gdkv_phone', 'gdkv_chuc_vu', 'phu_trach_name', 'phu_trach_phone', 'ptr_chuc_vu']) {
      delete result[key];
    }
  }
  return result;
}

module.exports = { forMap, canViewMapPoleGroups };
