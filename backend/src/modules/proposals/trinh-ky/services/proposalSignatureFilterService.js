const pool = require('../../../../utils/db');
const { values, addInFilter } = require('../../../../utils/multiValueFilter');
const { regionPattern, userRegionExistsSql, userRegionMissingSql } = require('../../utils/userRegionFilter');

const MISSING = '__missing__';
const TGD_SIGNER_MATCH = `(LOWER(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(su.custom_data,'$.chuc_vu')) USING utf8mb4)) LIKE '%tong giam doc%'
  AND LOWER(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(su.custom_data,'$.chuc_vu')) USING utf8mb4)) NOT LIKE '%pho tong giam doc%'
  AND LOWER(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(su.custom_data,'$.department')) USING utf8mb4)) LIKE '%ban tong giam doc%')`;
const TGD_PENDING_EXISTS = `EXISTS(SELECT 1 FROM proposal_signature_configs s JOIN users su ON su.id=s.user_id WHERE s.proposal_id=p.id AND s.status='PENDING' AND ${TGD_SIGNER_MATCH})
  OR EXISTS(SELECT 1 FROM proposal_initial_signature_configs s JOIN users su ON su.id=s.user_id WHERE s.proposal_id=p.id AND s.status='PENDING' AND ${TGD_SIGNER_MATCH})`;
const SORT_COLUMNS = {
  created_at: 'f.created_at',
  status_changed_at: 'sct.changed_at',
  updated_at: 'f.updated_at',
  signing_completed_at: 'f.signing_completed_at',
  chairman_uploaded_at: 'f.chairman_uploaded_at'
};
const SORT_CRITERIA = Object.keys(SORT_COLUMNS);
const multiKeys = ['sign_status', 'my_status', 'mo_hinh', 'signing_phase', 'proposal_status', 'printed',
  'completion_source', 'region', 'province', 'proposer_id', 'responsible_id', 'sales_manager_id',
  'proposer_department', 'responsible_department', 'sales_department', 'quantity_source', 'committed_pole_type',
  'uu_tien'];
const enumValues = {
  sign_status: ['PENDING', 'DOING', 'DONE', 'CEO_SIGNED'],
  my_status: ['my_pending', 'my_signed'],
  mo_hinh: ['NQ', 'LK', 'TDT', 'NQ_LK', MISSING],
  signing_phase: ['NO_CONFIG', 'PENDING', 'DOING', 'DONE', 'CEO_SIGNED'],
  printed: ['yes', 'no', 'unknown'],
  completion_source: ['normal', 'manual', 'unknown'],
  quantity_source: ['committed', 'proposed', 'unknown', 'invalid'],
  uu_tien: ['1', '2']
};
const badInput = (message) => Object.assign(new Error(message), { statusCode: 400 });
const isDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (Number(value.slice(0, 4)) < 1000) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const validate = (query = {}) => {
  const allowed = new Set([...multiKeys, 'tab', 'page', 'limit', 'search', 'sort_by', 'sort_order',
    ...['created', 'signing', 'chairman'].flatMap(key => [`${key}_from`, `${key}_to`, `${key}_missing`]),
    ...['pole', 'nq', 'lk'].flatMap(key => [`${key}_min`, `${key}_max`])]);
  for (const key of Object.keys(query)) {
    if (!allowed.has(key)) throw badInput(`Bộ lọc không hợp lệ: ${key}`);
  }
  if (query.tab !== undefined && !['all', 'pending', 'chairman', 'completed', 'history'].includes(query.tab)) {
    throw badInput('Tab trình ký không hợp lệ');
  }
  for (const key of ['page', 'limit']) {
    if (query[key] !== undefined && (typeof query[key] !== 'string' || !/^[1-9]\d{0,8}$/.test(query[key])
      || (key === 'limit' && Number(query[key]) > 200))) throw badInput(`Phân trang không hợp lệ: ${key}`);
  }
  const result = {};
  for (const key of multiKeys) {
    if (key === 'committed_pole_type' && (Array.isArray(query[key]) ? query[key] : [query[key]])
      .some(value => value != null && typeof value !== 'string')) throw badInput('Loại trụ chốt không hợp lệ');
    const selected = values(query[key]);
    if (selected.length > 100 || selected.some(value => value.length > 255)) throw badInput(`Quá nhiều giá trị: ${key}`);
    if (enumValues[key] && selected.some(value => !enumValues[key].includes(value))) throw badInput(`Giá trị không hợp lệ: ${key}`);
    if (key.endsWith('_id') && selected.some(value => value !== MISSING && !/^[1-9]\d{0,9}$/.test(value))) {
      throw badInput(`Tài khoản không hợp lệ: ${key}`);
    }
    result[key] = selected;
  }
  const statuses = require('../../services/proposalLifecycle').ALL_STATUSES;
  if (result.proposal_status.some(status => !statuses.includes(status))) throw badInput('Trạng thái đề xuất không hợp lệ');
  for (const key of ['created', 'signing', 'chairman']) {
    const from = query[`${key}_from`] || '';
    const to = query[`${key}_to`] || '';
    const missing = query[`${key}_missing`];
    if ((from && (typeof from !== 'string' || !isDate(from)))
      || (to && (typeof to !== 'string' || !isDate(to))) || (from && to && from > to)) {
      throw badInput(`Khoảng ngày không hợp lệ: ${key}`);
    }
    if (missing !== undefined && missing !== '' && missing !== '1') throw badInput(`Bộ lọc thiếu ngày không hợp lệ: ${key}`);
    if (missing === '1' && (from || to)) throw badInput('Không thể lọc thiếu ngày cùng khoảng ngày');
    result[`${key}_from`] = from;
    result[`${key}_to`] = to;
    result[`${key}_missing`] = missing === '1';
  }
  for (const key of ['pole', 'nq', 'lk']) {
    for (const bound of ['min', 'max']) {
      const value = query[`${key}_${bound}`];
      if (value !== undefined && value !== '') {
        if (typeof value !== 'string' || !/^\d{1,9}$/.test(value)) throw badInput(`Số trụ không hợp lệ: ${key}_${bound}`);
        result[`${key}_${bound}`] = Number(value);
      }
    }
    if (result[`${key}_min`] !== undefined && result[`${key}_max`] !== undefined
      && result[`${key}_min`] > result[`${key}_max`]) throw badInput(`Khoảng số trụ không hợp lệ: ${key}`);
  }
  result.sort_by = [...new Set(values(query.sort_by))];
  if (result.sort_by.length > 3) throw badInput('Tối đa 3 tiêu chí sắp xếp');
  if (result.sort_by.some(key => !SORT_CRITERIA.includes(key))) throw badInput('Tiêu chí sắp xếp không hợp lệ');
  if (query.sort_order !== undefined && query.sort_order !== ''
    && !['newest', 'oldest'].includes(query.sort_order)) throw badInput('Thứ tự sắp xếp không hợp lệ');
  result.sort_order = query.sort_order === 'oldest' ? 'oldest'
    : (query.sort_order === 'newest' ? 'newest' : '');
  return result;
};

const unwrap = (expression) => `IF(JSON_TYPE(${expression})='STRING',
  IF(JSON_VALID(JSON_UNQUOTE(${expression})),CAST(JSON_UNQUOTE(${expression}) AS JSON),JSON_OBJECT('invalid',1)),${expression})`;
const field = (key) => `JSON_EXTRACT(p.custom_data,'$.${key}')`;
const personId = (key, fallback = 'NULL') => {
  const raw = field(key);
  const parsed = unwrap(raw);
  const nestedId = `JSON_EXTRACT(${parsed},'$.id')`;
  const id = `COALESCE(JSON_UNQUOTE(${nestedId}),JSON_UNQUOTE(${raw}))`;
  return `(CASE WHEN ${raw} IS NULL OR JSON_TYPE(${raw})='NULL' OR JSON_UNQUOTE(${raw})=''
    OR (JSON_TYPE(${parsed})='OBJECT' AND (${nestedId} IS NULL OR JSON_TYPE(${nestedId})='NULL' OR JSON_UNQUOTE(${nestedId})=''))
    THEN ${fallback} WHEN ${id} REGEXP '^[1-9][0-9]{0,9}$' THEN CAST(${id} AS UNSIGNED) ELSE NULL END)`;
};
const asArray = (expression, allowObject = true) => {
  const parsed = unwrap(expression);
  return `(CASE WHEN ${expression} IS NULL OR JSON_TYPE(${expression})='NULL' OR JSON_UNQUOTE(${expression})=''
    THEN JSON_ARRAY() WHEN JSON_TYPE(${parsed})='ARRAY' THEN ${parsed}
    ${allowObject ? `WHEN JSON_TYPE(JSON_EXTRACT(${parsed},'$.rows'))='ARRAY' THEN JSON_EXTRACT(${parsed},'$.rows')
    WHEN JSON_TYPE(JSON_EXTRACT(${parsed},'$.data'))='ARRAY' THEN JSON_EXTRACT(${parsed},'$.data')
    WHEN JSON_EXTRACT(${parsed},'$.so_luong') IS NOT NULL THEN JSON_ARRAY(${parsed})` : ''}
    ELSE JSON_ARRAY(JSON_OBJECT('so_luong','invalid')) END)`;
};

const historySql = `(p.status='SIGNATURE_PENDING' OR EXISTS(SELECT 1 FROM proposal_signature_rounds h WHERE h.proposal_id=p.id)
  OR EXISTS(SELECT 1 FROM proposal_signature_configs h WHERE h.proposal_id=p.id)
  OR EXISTS(SELECT 1 FROM proposal_initial_signature_configs h WHERE h.proposal_id=p.id)
  OR p.signature_completed_at IS NOT NULL OR p.signed_file_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM proposal_activity_logs h WHERE h.proposal_id=p.id AND
    (h.to_status='SIGNATURE_PENDING' OR h.action IN ('signature_configured','signature_manually_completed','signed_file_uploaded'))))`;

const tabScope = (scope, tab, sql) => {
  const params = [];
  const where = [];
  if (tab === 'history') {
    where.push(historySql);
    if (!scope.isManager) {
      where.push(`(EXISTS(SELECT 1 FROM proposal_signature_configs h WHERE h.proposal_id=p.id AND h.user_id=?)
        OR EXISTS(SELECT 1 FROM proposal_initial_signature_configs h WHERE h.proposal_id=p.id AND h.user_id=?)
        ${scope.isFinance ? ' OR p.signed_file_id IS NOT NULL' : ''})`);
      params.push(scope.userId, scope.userId);
    }
  } else {
    where.push(tab === 'all' || tab === 'completed'
      ? "(p.status='SIGNATURE_PENDING' OR (p.status='APPROVED' AND p.signed_file_id IS NOT NULL))"
      : "p.status='SIGNATURE_PENDING'");
    if (tab === 'all' && !scope.isManager) {
      const ancestorIds = [...new Set((scope.signingAncestorIds || []).map(Number)
        .filter(id => Number.isSafeInteger(id) && id > 0))];
      const ancestorClause = ancestorIds.length
        ? ` OR (${[
          personId('nguoi_phu_trach'),
          personId('sales_quan_ly'),
          personId('nguoi_de_xuat', 'p.user_id')
        ].map(expression => `${expression} IN (${ancestorIds.map(() => '?').join(',')})`).join(' OR ')})`
        : '';
      where.push(`(${sql.MY_CONFIG_SQL}>0${scope.isFinance ? ` OR ${sql.CHAIRMAN_VISIBLE_SQL}` : ''}${ancestorClause})`);
      params.push(scope.userId, scope.userId);
      if (ancestorClause) params.push(...ancestorIds, ...ancestorIds, ...ancestorIds);
    } else if (tab === 'pending') {
      where.push(`(${sql.MY_PENDING_CONFIG_SQL}>0${scope.canHandleChairman ? ` OR ${sql.CHAIRMAN_PENDING_SQL}` : ''}${scope.isTgd ? ` OR ${TGD_PENDING_EXISTS}` : ''})`);
      params.push(scope.userId, scope.userId);
    } else if (tab === 'chairman') {
      if (scope.canHandleChairman && scope.role !== 'SUPER_ADMIN' && !scope.isBackOffice) where.push('1=0');
      else if (scope.role !== 'SUPER_ADMIN' && !scope.isBackOffice) {
        where.push(`${sql.MY_CONFIG_SQL}>0`);
        params.push(scope.userId, scope.userId);
      }
      where.push(sql.CHAIRMAN_PENDING_SQL);
    } else if (tab === 'completed') {
      where.push(`(${sql.MY_COMPLETED_SQL}${scope.canHandleChairman ? ` OR ${sql.CHAIRMAN_COMPLETED_SQL}` : ''})`);
      params.push(scope.userId, scope.userId, scope.userId, scope.userId);
    }
  }
  return { where: where.join(' AND '), params };
};

const projection = (scope, tab, sql) => {
  const access = tabScope(scope, tab, sql);
  const query = `WITH base AS (
    SELECT p.*,p.ma_de_xuat_gen AS ma_de_xuat,u.full_name AS user_name,
      sr.id AS signature_round_id,sr.version AS signature_round_version,sr.back_office_note,sr.chairman_printed,
      sr.signing_completed_at,sr.chairman_uploaded_at,sr.completion_source,
      ${personId('nguoi_de_xuat', 'p.user_id')} AS proposer_id,
      ${personId('nguoi_phu_trach')} AS responsible_id,${personId('sales_quan_ly')} AS sales_manager_id,
      NULLIF(JSON_UNQUOTE(${field('mo_hinh_dau_tu')}),'null') AS model,
      NULLIF(JSON_UNQUOTE(${field('province')}),'null') AS province,
      NULLIF(JSON_UNQUOTE(${field('vung_mien')}),'null') AS vung_mien,
      ${sql.PRIMARY_SIGNER_TOTAL_SQL} AS primary_signer_total,
      ${sql.SIGNER_TOTAL_SQL} AS signer_total,${sql.SIGNER_SIGNED_SQL} AS signer_signed,
      (SELECT COUNT(DISTINCT CONCAT(IF(s.document_id IS NULL,CONCAT('f',s.file_id),CONCAT('d',s.document_id)),':',s.user_id))
        FROM proposal_signature_configs s WHERE s.proposal_id=p.id AND s.status<>'CANCELLED') AS signer_distinct_total,
      ${sql.MY_CONFIG_SQL} AS my_config_count,${sql.MY_PENDING_CONFIG_SQL} AS my_pending_count,${sql.MY_SIGNED_SQL} AS my_signed_count,
      ${asArray('p.chot_so_luong_tru', false)} AS committed_rows,
      ${asArray(field('loai_tru_nq'))} AS nq_rows,${asArray(field('loai_tru_lk'))} AS lk_rows,
      ${asArray(field('tdt_tru'))} AS tdt_rows,
      JSON_UNQUOTE(${field('so_luong_tru')}) AS legacy_quantity
    FROM station_proposals p LEFT JOIN users u ON u.id=p.user_id
    LEFT JOIN proposal_signature_rounds sr ON sr.id=(SELECT id FROM proposal_signature_rounds
      WHERE proposal_id=p.id ORDER BY created_at DESC,id DESC LIMIT 1)
    WHERE ${access.where}
  ), people AS (
    SELECT b.*,proposer.full_name AS proposer_name,responsible.full_name AS responsible_name,sales.full_name AS sales_manager_name,
      NULLIF(JSON_UNQUOTE(JSON_EXTRACT(proposer.custom_data,'$.department')),'null') AS proposer_department,
      NULLIF(JSON_UNQUOTE(JSON_EXTRACT(responsible.custom_data,'$.department')),'null') AS responsible_department,
      NULLIF(JSON_UNQUOTE(JSON_EXTRACT(sales.custom_data,'$.department')),'null') AS sales_department,
      CASE WHEN signed_file_id IS NOT NULL THEN 'CEO_SIGNED'
        WHEN signature_completed_at IS NOT NULL OR signing_completed_at IS NOT NULL THEN 'DONE'
        WHEN signer_total=0 THEN 'NO_CONFIG' WHEN signer_signed=0 THEN 'PENDING'
        WHEN signer_signed<signer_total THEN 'DOING' ELSE 'DONE' END AS signing_phase,
      IF(JSON_LENGTH(committed_rows)>0,'committed','proposed') AS pole_source
    FROM base b LEFT JOIN users proposer ON proposer.id=b.proposer_id
    LEFT JOIN users responsible ON responsible.id=b.responsible_id LEFT JOIN users sales ON sales.id=b.sales_manager_id
  ), pole_rows AS (
    SELECT b.id,JSON_UNQUOTE(JSON_EXTRACT(j.item,'$.mo_hinh')) AS pole_model,j.item FROM people b
      JOIN JSON_TABLE(CAST(b.committed_rows AS JSON),'$[*]' COLUMNS(item JSON PATH '$')) j ON b.pole_source='committed'
    UNION ALL
    SELECT b.id,'NQ',j.item FROM people b JOIN JSON_TABLE(CAST(b.nq_rows AS JSON),'$[*]' COLUMNS(item JSON PATH '$')) j
      ON b.pole_source='proposed' AND (b.model IN ('NQ','NQ_LK') OR b.model IS NULL OR b.model='')
    UNION ALL
    SELECT b.id,'LK',j.item FROM people b JOIN JSON_TABLE(CAST(b.lk_rows AS JSON),'$[*]' COLUMNS(item JSON PATH '$')) j
      ON b.pole_source='proposed' AND (b.model IN ('LK','NQ_LK') OR b.model IS NULL OR b.model='')
    UNION ALL
    SELECT b.id,'TDT',j.item FROM people b JOIN JSON_TABLE(CAST(b.tdt_rows AS JSON),'$[*]' COLUMNS(item JSON PATH '$')) j
      ON b.pole_source='proposed' AND (b.model='TDT' OR b.model IS NULL OR b.model='')
  ), quantities AS (
    SELECT id,pole_model,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(item,'$.so_luong.value')),
      JSON_UNQUOTE(JSON_EXTRACT(item,'$.so_luong'))) AS quantity FROM pole_rows
  ), totals AS (
    SELECT id,COUNT(*) AS row_count,
      SUM(NOT (COALESCE(quantity,'') REGEXP '^[1-9][0-9]{0,8}$')) AS invalid_count,
      SUM(IF(quantity REGEXP '^[1-9][0-9]{0,8}$',CAST(quantity AS UNSIGNED),0)) AS pole_total,
      SUM(IF(pole_model='NQ' AND quantity REGEXP '^[1-9][0-9]{0,8}$',CAST(quantity AS UNSIGNED),0)) AS pole_nq,
      SUM(IF(pole_model='LK' AND quantity REGEXP '^[1-9][0-9]{0,8}$',CAST(quantity AS UNSIGNED),0)) AS pole_lk,
      SUM(IF(pole_model='TDT' AND quantity REGEXP '^[1-9][0-9]{0,8}$',CAST(quantity AS UNSIGNED),0)) AS pole_tdt
    FROM quantities GROUP BY id
  ), dataset AS (
    SELECT b.*,
      CASE WHEN t.invalid_count>0 THEN 'invalid' WHEN t.row_count>0 THEN b.pole_source
        WHEN b.legacy_quantity REGEXP '^[1-9][0-9]{0,8}$' THEN 'proposed' ELSE 'unknown' END AS quantity_source,
      CASE WHEN t.invalid_count>0 THEN NULL WHEN t.row_count>0 THEN t.pole_total
        WHEN b.legacy_quantity REGEXP '^[1-9][0-9]{0,8}$' THEN CAST(b.legacy_quantity AS UNSIGNED) ELSE NULL END AS pole_total,
      CASE WHEN t.invalid_count>0 THEN NULL WHEN t.row_count>0 THEN t.pole_nq
        WHEN b.legacy_quantity REGEXP '^[1-9][0-9]{0,8}$' THEN IF(b.model='NQ',CAST(b.legacy_quantity AS UNSIGNED),0) ELSE NULL END AS pole_nq,
      CASE WHEN t.invalid_count>0 THEN NULL WHEN t.row_count>0 THEN t.pole_lk
        WHEN b.legacy_quantity REGEXP '^[1-9][0-9]{0,8}$' THEN IF(b.model='LK',CAST(b.legacy_quantity AS UNSIGNED),0) ELSE NULL END AS pole_lk,
      CASE WHEN t.invalid_count>0 THEN NULL WHEN t.row_count>0 THEN t.pole_tdt
        WHEN b.legacy_quantity REGEXP '^[1-9][0-9]{0,8}$' THEN IF(b.model='TDT',CAST(b.legacy_quantity AS UNSIGNED),0) ELSE NULL END AS pole_tdt
    FROM people b LEFT JOIN totals t ON t.id=b.id
  )`;
  return { query, params: [scope.userId, scope.userId, scope.userId, scope.userId, scope.userId, scope.userId, ...access.params] };
};

const filterClause = (filters, scope, search) => {
  const where = [];
  const params = [];
  const columns = {
    mo_hinh: 'model', signing_phase: 'signing_phase', proposal_status: 'status',
    province: 'province', proposer_id: 'proposer_id', responsible_id: 'responsible_id',
    sales_manager_id: 'sales_manager_id', proposer_department: 'proposer_department',
    responsible_department: 'responsible_department', sales_department: 'sales_department', quantity_source: 'quantity_source',
    uu_tien: "JSON_UNQUOTE(JSON_EXTRACT(custom_data,'$.loai_uu_tien'))"
  };
  for (const [key, column] of Object.entries(columns)) {
    const selected = filters[key] || [];
    const actual = selected.filter(value => value !== MISSING);
    const conditions = [];
    if (actual.length) {
      const comparison = key === 'province'
        ? "TRIM(REGEXP_REPLACE(TRIM(province),'^(thành phố|tp[.]?|tỉnh)[[:space:]]*','',1,0,'i')) COLLATE utf8mb4_unicode_ci"
        : column;
      conditions.push(`${comparison} IN (${actual.map(() => '?').join(',')})`);
      params.push(...(key === 'province' ? actual.map(require('../../../dynamic-data/services/dataListService').normalizeAdminName) : actual));
    }
    if (selected.includes(MISSING)) conditions.push(`(${column} IS NULL OR ${column}='')`);
    if (conditions.length) where.push(`(${conditions.join(' OR ')})`);
  }
  // Lọc miền theo USER tạo/phụ trách (semantics OR); "__missing__" = không ai có miền
  const selectedRegions = values(filters.region || []);
  const regionConditions = [];
  const regionPatterns = [...new Set(selectedRegions.filter(value => value !== MISSING)
    .map(regionPattern).filter(Boolean))];
  if (regionPatterns.length) {
    regionConditions.push(userRegionExistsSql('proposer_id', 'responsible_id', regionPatterns));
    params.push(...regionPatterns);
  }
  if (selectedRegions.includes(MISSING)) regionConditions.push(userRegionMissingSql('proposer_id', 'responsible_id'));
  if (regionConditions.length) where.push(`(${regionConditions.join(' OR ')})`);
  addInFilter(where, params, "IF(signing_phase='NO_CONFIG','PENDING',signing_phase)", filters.sign_status);
  addInFilter(where, params, "CASE WHEN chairman_printed=1 THEN 'yes' WHEN chairman_printed=0 THEN 'no' ELSE 'unknown' END", filters.printed);
  addInFilter(where, params, "COALESCE(completion_source,'unknown')", filters.completion_source);
  const my = [];
  if (filters.my_status.includes('my_pending')) my.push('my_pending_count>0');
  if (filters.my_status.includes('my_signed')) my.push('(my_config_count>0 AND my_pending_count=0)');
  if (my.length) where.push(`(${my.join(' OR ')})`);
  if (filters.committed_pole_type?.length) {
    const poleType = "COALESCE(JSON_EXTRACT(cp.item,'$.loai_tru.value'),JSON_EXTRACT(cp.item,'$.loai_tru'))";
    where.push(`(pole_source='committed' AND EXISTS (SELECT 1 FROM pole_rows cp
      WHERE cp.id=dataset.id AND JSON_TYPE(${poleType})='STRING'
        AND TRIM(JSON_UNQUOTE(${poleType})) IN (${filters.committed_pole_type.map(() => '?').join(',')})))`);
    params.push(...filters.committed_pole_type);
  }
  for (const [key, column] of Object.entries({ created: 'created_at', signing: 'signing_completed_at', chairman: 'chairman_uploaded_at' })) {
    if (filters[`${key}_missing`]) where.push(`${column} IS NULL`);
    if (filters[`${key}_from`]) { where.push(`${column}>=?`); params.push(`${filters[`${key}_from`]} 00:00:00`); }
    if (filters[`${key}_to`]) { where.push(`${column}<DATE_ADD(?,INTERVAL 1 DAY)`); params.push(filters[`${key}_to`]); }
  }
  for (const [key, column] of Object.entries({ pole: 'pole_total', nq: 'pole_nq', lk: 'pole_lk' })) {
    if (filters[`${key}_min`] !== undefined) { where.push(`${column}>=?`); params.push(filters[`${key}_min`]); }
    if (filters[`${key}_max`] !== undefined) { where.push(`${column}<=?`); params.push(filters[`${key}_max`]); }
  }
  if (search) {
    if (typeof search !== 'string' || search.length > 255) throw badInput('Từ khóa tìm kiếm không hợp lệ');
    where.push('(ma_de_xuat LIKE ? OR owner_name LIKE ? OR owner_phone LIKE ? OR address LIKE ? OR user_name LIKE ? OR proposer_name LIKE ? OR responsible_name LIKE ? OR sales_manager_name LIKE ?)');
    params.push(...Array(8).fill(`%${search.trim()}%`));
  }
  return { query: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
};

const list = async ({ scope, tab, sql, filters, page, limit, search }) => {
  const base = projection(scope, tab, sql);
  const conditions = filterClause(filters, scope, search);
  const prefix = `${base.query}, filtered AS (SELECT * FROM dataset ${conditions.query})`;
  const params = [...base.params, ...conditions.params];
  const [[aggregate]] = await pool.query(`${prefix} SELECT COUNT(*) AS total,
    COALESCE(SUM(pole_total),0) AS pole_total,COALESCE(SUM(pole_nq),0) AS pole_nq,
    COALESCE(SUM(pole_lk),0) AS pole_lk,COALESCE(SUM(pole_tdt),0) AS pole_tdt,
    COALESCE(SUM(COALESCE(pole_total,0)-COALESCE(pole_nq,0)-COALESCE(pole_lk,0)-COALESCE(pole_tdt,0)),0) AS pole_other,
    COALESCE(SUM(quantity_source='proposed'),0) AS fallback_count,
    COALESCE(SUM(quantity_source='invalid'),0) AS invalid_quantity_count,
    COALESCE(SUM(quantity_source='unknown'),0) AS unknown_quantity_count,
    COALESCE(SUM(signing_completed_at IS NULL OR chairman_uploaded_at IS NULL),0) AS unknown_date_count
    FROM filtered`, params);
  const sortCriteria = (Array.isArray(filters.sort_by) ? filters.sort_by : []).filter(key => SORT_COLUMNS[key]);
  const needsStatusTime = sortCriteria.includes('status_changed_at');
  const direction = filters.sort_order === 'oldest' ? 'ASC' : 'DESC';
  const tabDirection = ['all', 'history'].includes(tab) ? 'DESC' : 'ASC';
  let orderSql = `ORDER BY f.updated_at ${tabDirection},f.id ${tabDirection}`;
  if (sortCriteria.length) {
    const parts = [];
    for (const key of sortCriteria) {
      const column = SORT_COLUMNS[key];
      parts.push(`(${column} IS NULL)`, `${column} ${direction}`);
    }
    parts.push(`f.updated_at ${tabDirection}`, `f.id ${tabDirection}`);
    orderSql = `ORDER BY ${parts.join(',')}`;
  }
  const [rows] = await pool.query(`${prefix} SELECT f.* FROM ${needsStatusTime
      ? 'filtered f LEFT JOIN proposal_status_change_times sct ON sct.proposal_id=f.id'
      : 'filtered f'} ${orderSql}
    LIMIT ? OFFSET ?`, [...params, limit, (page - 1) * limit]);
  return { rows, summary: Object.fromEntries(Object.entries(aggregate).map(([key, value]) => [key, Number(value)])) };
};

const options = async ({ scope }) => {
  const dynamic = require('../../../dynamic-data/services/dynamicUtils');
  const [[users], provinces, fields, userFields, poleList] = await Promise.all([
    pool.query(`SELECT id,full_name,JSON_UNQUOTE(JSON_EXTRACT(custom_data,'$.department')) AS department
      FROM users ${scope.role === 'SUPER_ADMIN' ? '' : "WHERE role<>'SUPER_ADMIN'"} ORDER BY full_name,id`),
    require('../../../dynamic-data/services/dataListService').getProvinceRows(),
    dynamic.getFieldDefinitionsByEntity('station_proposals'),
    dynamic.getFieldDefinitionsByEntity('users'),
    require('../../../dynamic-data/services/dataListService').getById(18)
  ]);
  const configured = (definitions, key) => {
    const raw = definitions.find(item => item.key === key)?.options;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw ?? [];
    if (!Array.isArray(parsed)) throw new Error(`Invalid filter option configuration: ${key}`);
    return parsed.map(item => ({ value: String(item.value), label: item.label || String(item.value) }));
  };
  if (!provinces.length || provinces.some(row => !row.ten_tinh)) {
    throw new Error('Danh mục tỉnh/thành phố chưa có hoặc có dòng thiếu tên tỉnh');
  }
  if (!poleList || !Array.isArray(poleList.rows)) throw new Error('Không tải được danh mục loại trụ chốt');
  const poleTypes = poleList.rows.map(row => {
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    if (typeof data?.ten !== 'string' || !data.ten.trim()) throw new Error('Danh mục loại trụ có dòng thiếu tên');
    return { value: data.ten.trim(), label: data.ten.trim() };
  });
  const unique = items => [...new Map(items.filter(item => item.value && item.value !== 'null')
    .map(item => [item.value, item])).values()].sort((a, b) => a.label.localeCompare(b.label, 'vi'));
  const departments = unique([...users.map(user => ({ value: user.department, label: user.department })),
    ...configured(userFields, 'department')]);
  const people = users.map(user => ({ value: String(user.id), label: user.full_name || `User #${user.id}` }));
  const modelLabels = new Map(configured(fields, 'mo_hinh_dau_tu').map(item => [item.value, item.label]));
  const statusLabels = new Map(configured(fields, 'status').map(item => [item.value, item.label]));
  return {
    proposers: people, responsibles: people, salesManagers: people,
    proposerDepartments: departments, responsibleDepartments: departments, salesDepartments: departments,
    committedPoleTypes: unique(poleTypes),
    provinces: unique(provinces.map(row => ({ value: row.ten_tinh, label: row.ten_tinh }))),
    regions: unique([...provinces.map(row => ({ value: row.vung_mien, label: row.vung_mien })),
      ...configured(fields, 'vung_mien')]),
    models: enumValues.mo_hinh.filter(value => value !== MISSING).map(value => ({ value, label: modelLabels.get(value) || value })),
    proposalStatuses: require('../../services/proposalLifecycle').ALL_STATUSES.map(value => ({ value, label: statusLabels.get(value) || value }))
  };
};

module.exports = { validate, list, options, tabScope, projection, filterClause, historySql };
