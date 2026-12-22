const { values, addInFilter } = require('../../../utils/multiValueFilter');
const { addUserRegionFilter } = require('../../proposals/utils/userRegionFilter');
const readiness = require('./chargingStationReadiness');

const multiKeys = ['proposal_status', 'priority', 'lead_link', 'region', 'province', 'model',
  'creator_id', 'proposer_id', 'responsible_id', 'sales_manager_id', 'director_id', 'department',
  'station_status', 'contract_status', 'infra_power_status', 'infra_site_status', 'finance_status',
  'delivery_status', 'installation_status', 'acceptance_status', 'on_status'];
const dateColumns = {
  proposal_created: 'p.created_at', proposal_updated: 'p.updated_at',
  station_created: 'cs.created_at', station_updated: 'cs.updated_at',
  contract_effective: 'cs.contract_effective_date', expected_on: 'p.ngay_du_kien_on', actual_on: 'cs.on_date'
};
const dateKeys = [...Object.keys(dateColumns), 'export_date'];
const enumValues = {
  priority: ['1', '2'], lead_link: ['yes', 'no'], model: ['NQ', 'LK', 'TDT', 'NQ_LK'],
  station_status: ['ONBOARDING', 'DELIVERING', 'INSTALLING', 'ACCEPTANCE', 'CONFIGURING', 'OPERATING', 'CANCELLED'],
  contract_status: ['NOT', 'DOING', 'DONE', 'CANCELLED'],
  infra_power_status: ['NOT', 'DOING', 'DONE'], infra_site_status: ['NOT', 'DOING', 'DONE'],
  finance_status: ['NOT_REQUIRED', 'NOT_RECEIVED', 'DEPOSIT_RECEIVED', 'PAYING', 'PAID', 'REFUND_PENDING', 'REFUNDED'],
  delivery_status: ['RETURN_PENDING', 'DONE', 'PARTIAL', 'SHIPPING', 'FAILED', 'RETURNED', 'NOT'],
  installation_status: ['NOT', 'DOING', 'DONE'], acceptance_status: ['NOT', 'DOING', 'DONE'],
  on_status: ['NOT', 'DOING', 'DONE']
};
const bad = message => Object.assign(new Error(message), { statusCode: 400 });
const validDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1000) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const validate = (query = {}) => {
  const result = {};
  const allowedKeys = new Set([...multiKeys, 'stage', 'tab', 'search', 'page', 'limit',
    ...dateKeys.flatMap(key => [`${key}_from`, `${key}_to`])]);
  for (const key of Object.keys(query)) if (!allowedKeys.has(key)) throw bad(`Bộ lọc ${key} không hợp lệ`);
  const statuses = require('../../proposals/services/proposalLifecycle').ALL_STATUSES;
  for (const key of multiKeys) {
    const raw = query[key];
    if ((Array.isArray(raw) ? raw : [raw]).some(item => item != null && typeof item !== 'string')) throw bad(`Bộ lọc ${key} không hợp lệ`);
    const selected = values(raw);
    if (selected.length > 100 || selected.some(value => value.length > 255)) throw bad(`Bộ lọc ${key} không hợp lệ`);
    const allowed = key === 'proposal_status' ? statuses : enumValues[key];
    if (allowed && selected.some(value => !allowed.includes(value))) throw bad(`Giá trị ${key} không hợp lệ`);
    if (key.endsWith('_id') && selected.some(value => !/^[1-9]\d{0,9}$/.test(value))) throw bad(`Tài khoản ${key} không hợp lệ`);
    result[key] = selected;
  }
  for (const key of dateKeys) {
    for (const bound of ['from', 'to']) {
      const field = `${key}_${bound}`;
      const value = query[field] ?? '';
      if (typeof value !== 'string' || (value && !validDate(value))) throw bad(`Ngày ${field} không hợp lệ`);
      result[field] = value;
    }
    if (result[`${key}_from`] && result[`${key}_to`] && result[`${key}_from`] > result[`${key}_to`]) {
      throw bad(`Khoảng ngày ${key} không hợp lệ`);
    }
  }
  return result;
};

const field = key => `JSON_UNQUOTE(JSON_EXTRACT(p.custom_data,'$.${key}'))`;
const person = key => `NULLIF(CASE WHEN JSON_TYPE(JSON_EXTRACT(p.custom_data,'$.${key}'))='OBJECT' THEN
  COALESCE(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data,'$.${key}.id')),
    JSON_UNQUOTE(JSON_EXTRACT(p.custom_data,'$.${key}.user_id')),
    JSON_UNQUOTE(JSON_EXTRACT(p.custom_data,'$.${key}.value')))
  ELSE ${field(key)} END,'null')`;
const proposerValue = `COALESCE(NULLIF(${person('nguoi_de_xuat')},''),
  NULLIF(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data,'$.nguoi_de_xuat.label')),''))`;
const proposer = `CASE WHEN ${proposerValue} IS NULL OR TRIM(${proposerValue})=''
  THEN CAST(p.user_id AS CHAR) ELSE ${proposerValue} END`;
const commitments = '(SELECT COUNT(*) FROM charging_station_commitments c WHERE c.charging_station_id=cs.id)';
const committed = '(SELECT COALESCE(SUM(c.quantity),0) FROM charging_station_commitments c WHERE c.charging_station_id=cs.id)';
const sumItems = column => `(SELECT COALESCE(SUM(i.${column}),0) FROM charging_station_commitments c
  JOIN warehouse_export_items i ON i.commitment_id=c.id WHERE c.charging_station_id=cs.id)`;
const reviewed = `(COALESCE(cs.fulfillment_review_required,0)=0
  AND NOT EXISTS(SELECT 1 FROM warehouse_exports we JOIN warehouse_export_items i ON i.export_id=we.id
    WHERE we.charging_station_id=cs.id AND we.destination_type='STATION' AND i.commitment_id IS NULL)
  AND JSON_TYPE(p.chot_so_luong_tru)='ARRAY' AND ${commitments}=JSON_LENGTH(p.chot_so_luong_tru))`;
const overridden = "COALESCE(JSON_EXTRACT(cs.workflow_override,'$.completed')=true,0)";
const deploymentExists = condition => `EXISTS(SELECT 1 FROM charging_station_deployments d
  WHERE d.charging_station_id=cs.id AND d.returned_at IS NULL AND ${condition})`;
const allByCommitment = expression => `NOT EXISTS(SELECT 1 FROM charging_station_commitments c
  WHERE c.charging_station_id=cs.id AND c.quantity > (SELECT COALESCE(SUM(${expression}),0)
    FROM charging_station_deployments d JOIN warehouse_export_items i ON i.id=d.export_item_id
    WHERE d.charging_station_id=cs.id AND d.returned_at IS NULL AND i.commitment_id=c.id))`;
const shipmentExists = condition => `EXISTS(SELECT 1 FROM warehouse_exports we
  WHERE we.charging_station_id=cs.id AND we.destination_type='STATION' AND ${condition})`;
const exportDateConditions = (filters, alias = 'we') => {
  const where = [], params = [];
  if (filters.export_date_from) { where.push(`${alias}.export_date>=?`); params.push(filters.export_date_from); }
  if (filters.export_date_to) {
    where.push(filters.export_date_to === '9999-12-31'
      ? `DATE(${alias}.export_date)<=?` : `${alias}.export_date<DATE_ADD(?,INTERVAL 1 DAY)`);
    params.push(filters.export_date_to);
  }
  return { where, params };
};
const noPortions = `NOT ${deploymentExists('1=1')}`;
const received = sumItems('received_quantity');
const installed = allByCommitment("IF(d.installation_status='DONE',d.quantity,0)");
const accepted = allByCommitment("IF(d.acceptance_status='PASSED',d.quantity,0)");
const operating = allByCommitment('d.on_quantity');
const installationStatus = `(CASE WHEN ${overridden} OR (${reviewed} AND ${commitments}>0 AND ${installed}) THEN 'DONE'
  WHEN ${deploymentExists("d.installation_status<>'NOT'")} THEN 'DOING' ELSE 'NOT' END)`;
const acceptanceStatus = `(CASE WHEN (${overridden} AND cs.status='OPERATING')
  OR (${reviewed} AND ${commitments}>0 AND ${accepted})
  OR (${reviewed} AND ${commitments}=0 AND ${noPortions} AND cs.status IN ('CONFIGURING','OPERATING')) THEN 'DONE'
  WHEN ${deploymentExists("d.acceptance_status='PASSED'")} THEN 'DOING' ELSE 'NOT' END)`;
const onStatus = `(CASE WHEN (${overridden} AND cs.status='OPERATING')
  OR (${reviewed} AND ${commitments}>0 AND ${operating})
  OR (${reviewed} AND ${commitments}=0 AND ${noPortions} AND cs.status='OPERATING') THEN 'DONE'
  WHEN ${deploymentExists('d.on_quantity>0')} THEN 'DOING' ELSE 'NOT' END)`;
const deliveryStatus = `(CASE
  WHEN ${shipmentExists("we.transport_status='RETURN_PENDING'")} THEN 'RETURN_PENDING'
  WHEN (${overridden} AND cs.status='OPERATING') OR (${reviewed} AND ${committed}>0 AND ${received}>=${committed}) THEN 'DONE'
  WHEN ${received}>0 THEN 'PARTIAL'
  WHEN ${shipmentExists("we.transport_status IN ('PENDING','SHIPPING')")} THEN 'SHIPPING'
  WHEN ${shipmentExists("we.transport_status='FAILED'")} THEN 'FAILED'
  WHEN ${shipmentExists('1=1')} AND NOT ${shipmentExists("we.transport_status<>'RETURNED' OR we.transport_status IS NULL")} THEN 'RETURNED'
  WHEN ${sumItems('quantity')}>${sumItems('returned_quantity')} THEN 'SHIPPING' ELSE 'NOT' END)`;
const invoice = type => `(SELECT COALESCE(SUM(i.amount),0) FROM charging_station_invoices i WHERE i.charging_station_id=cs.id AND i.invoice_type='${type}')`;
const deposit = invoice('DEPOSIT');
const payment = invoice('PAYMENT');
const refund = invoice('REFUND');
const paid = `((COALESCE(p.tong_gia_tri_chot,0)>0 AND ${deposit}+${payment}-${refund}>=p.tong_gia_tri_chot)
  OR (COALESCE(p.tong_gia_tri_chot,0)<=0 AND COALESCE(cs.payment_status,'')='DONE'))`;
const financeStatus = `(CASE WHEN ${readiness.modelSql('p')}='TDT'
  OR (cs.deposit_status='NOT_REQUIRED' AND cs.payment_status='NOT_REQUIRED') THEN 'NOT_REQUIRED'
  WHEN NOT ${paid} AND (${payment}>0 OR ${refund}>0) THEN 'PAYING'
  WHEN NOT ${paid} AND ${deposit}>0 THEN 'DEPOSIT_RECEIVED'
  WHEN NOT ${paid} THEN 'NOT_RECEIVED'
  WHEN ${refund}>0 AND ${deposit}>0 AND ${refund}>=${deposit} THEN 'REFUNDED'
  WHEN cs.deposit_refund_required=1 THEN 'REFUND_PENDING' ELSE 'PAID' END)`;

const append = (where, params, filters) => {
  const columns = {
    proposal_status: 'p.status', priority: field('loai_uu_tien'),
    province: field('province'), model: field('mo_hinh_dau_tu'), creator_id: 'p.user_id',
    proposer_id: proposer, responsible_id: person('nguoi_phu_trach'), sales_manager_id: person('sales_quan_ly'),
    director_id: person('nguoi_giao_phu_trach'),
    department: "(SELECT JSON_UNQUOTE(JSON_EXTRACT(u.custom_data,'$.department')) FROM users u WHERE u.id=p.user_id)",
    station_status: 'cs.status', contract_status: 'cs.contract_status', infra_power_status: 'cs.infra_power_status',
    infra_site_status: 'cs.infra_site_status', finance_status: financeStatus, delivery_status: deliveryStatus,
    installation_status: installationStatus, acceptance_status: acceptanceStatus, on_status: onStatus
  };
  for (const [key, column] of Object.entries(columns)) addInFilter(where, params, column, filters[key]);
  addUserRegionFilter(where, params, filters.region, { alias: 'p' });
  if (filters.lead_link.length === 1) where.push(filters.lead_link[0] === 'yes' ? 'p.journey_id IS NOT NULL' : 'p.journey_id IS NULL');
  for (const [key, column] of Object.entries(dateColumns)) {
    if (filters[`${key}_from`]) { where.push(`${column}>=?`); params.push(filters[`${key}_from`]); }
    if (filters[`${key}_to`]) {
      where.push(filters[`${key}_to`] === '9999-12-31' ? `DATE(${column})<=?` : `${column}<DATE_ADD(?,INTERVAL 1 DAY)`);
      params.push(filters[`${key}_to`]);
    }
  }
  const exportDate = exportDateConditions(filters);
  if (exportDate.where.length) {
    where.push(shipmentExists(exportDate.where.join(' AND ')));
    params.push(...exportDate.params);
  }
};

const options = async user => {
  const dynamic = require('../../dynamic-data/services/dynamicUtils');
  const [users, provinces, fields, userFields] = await Promise.all([
    require('../../identity/accounts/adminUser.service').getUserOptions({ role: user.role, userId: user.id }),
    require('../../dynamic-data/services/dataListService').getProvinceRows(),
    dynamic.getFieldDefinitionsByEntity('station_proposals'),
    dynamic.getFieldDefinitionsByEntity('users')
  ]);
  const configured = (definitions, key) => {
    const raw = definitions.find(item => item.key === key)?.options;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed) || !parsed.length || parsed.some(item => item?.value == null)) {
      throw new Error(`Danh mục ${key} không hợp lệ hoặc chưa được cấu hình`);
    }
    return parsed.map(item => ({ value: String(item.value), label: item.label || String(item.value) }));
  };
  if (!provinces.length || provinces.some(row => !row.ten_tinh)) throw new Error('Danh mục tỉnh/thành chưa đầy đủ');
  const unique = items => [...new Map(items.filter(item => item.value && item.value !== 'null')
    .map(item => [String(item.value), { ...item, value: String(item.value) }])).values()]
    .sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  const people = unique(users.map(row => ({ value: row.id, label: row.full_name || `User #${row.id}` })));
  const modelLabels = new Map(configured(fields, 'mo_hinh_dau_tu').map(item => [item.value, item.label]));
  const statusLabels = new Map(configured(fields, 'status').map(item => [item.value, item.label]));
  return {
    people,
    departments: unique([...configured(userFields, 'department'), ...users.map(row => ({ value: row.department, label: row.department }))]),
    provinces: unique(provinces.map(row => ({ value: row.ten_tinh, label: row.ten_tinh }))),
    regions: unique([...provinces.map(row => ({ value: row.vung_mien, label: row.vung_mien })), ...configured(fields, 'vung_mien')]),
    models: enumValues.model.map(value => ({ value, label: modelLabels.get(value) || value })),
    proposalStatuses: require('../../proposals/services/proposalLifecycle').ALL_STATUSES.map(value => ({
      value, label: statusLabels.get(value) || value
    }))
  };
};

module.exports = {
  validate, append, exportDateConditions, options, multiKeys, dateColumns, person, proposer,
  summarySql: { deliveryStatus, installationStatus, acceptanceStatus, onStatus }
};
