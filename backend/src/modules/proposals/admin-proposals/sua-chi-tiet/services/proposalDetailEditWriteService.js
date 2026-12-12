const pool = require('../../../../../utils/db');
const audit = require('./proposalDetailEditAudit');
const snapshot = require('./proposalDetailEditSnapshot');
const dynamicUtils = require('../../../../dynamic-data/services/dynamicUtils');
const commitmentAmounts = require('../../../services/proposalCommitmentAmounts');
const { parseCodeToSeq } = require('../../../../dynamic-data/services/formulaService');

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const USER_FIELDS = new Set(['nguoi_de_xuat', 'nguoi_phu_trach', 'sales_quan_ly', 'nguoi_giao_phu_trach']);
const DYNAMIC_TYPES = new Set([
  'text', 'textarea', 'number', 'email', 'phone', 'url', 'boolean',
  'date', 'datetime', 'select', 'multiselect', 'user', 'table'
]);
const RESERVED_DYNAMIC_KEYS = new Set([
  'id', 'status', 'custom_data', 'chot_so_luong_tru', 'tong_gia_tri_chot',
  'file_bc_dx', 'signed_file_id', 'ban_ve_layout',
  'loai_tru', 'loai_tru_nq', 'loai_tru_nq_cs', 'loai_tru_lk', 'tdt_tru'
]);
const FIELDS = {
  user_id: { userId: true },
  owner_name: { max: 100, required: true },
  owner_phone: { max: 20, required: true },
  address: { max: 255, required: true },
  area: { max: 50 },
  land_type: { configuredSelect: true, max: 100 },
  description: { maxBytes: 65535 },
  latitude: { coordinate: 90 },
  longitude: { coordinate: 180 },
  chot_so_luong_tru: { commitments: true },
  ma_de_xuat: { max: 50, required: true },
  nguoi_de_xuat: { dynamicUser: true },
  nguoi_phu_trach: { dynamicUser: true },
  sales_quan_ly: { dynamicUser: true },
  nguoi_giao_phu_trach: { dynamicUser: true }
};
const BASIC_FIELDS = Object.keys(FIELDS).filter(key => key !== 'chot_so_luong_tru');
const BASIC_DYNAMIC_TYPES = new Set(['text', 'textarea', 'number', 'email', 'phone', 'url', 'boolean', 'date', 'datetime']);

const basicEditableFields = fields => {
  const counts = new Map();
  for (const field of fields) counts.set(field.key, (counts.get(field.key) || 0) + 1);
  return {
    fixed: BASIC_FIELDS,
    dynamic: fields.filter(field => counts.get(field.key) === 1 && field.source_type === 'json'
      && BASIC_DYNAMIC_TYPES.has(field.type) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(field.key)
      && !['__proto__', 'constructor', 'prototype'].includes(field.key)
      && !Object.hasOwn(FIELDS, field.key) && !RESERVED_DYNAMIC_KEYS.has(field.key)).map(field => field.key)
  };
};

const validate = (key, value) => {
  const field = FIELDS[key];
  if (!field) throw fail(`Chưa hỗ trợ sửa trường ${key}`);
  if (field.dynamicUser) {
    if (value === null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'id')
      || !/^[1-9]\d*$/.test(String(value.id)) || !Number.isSafeInteger(Number(value.id))
      || Number(value.id) > 2147483647) {
      throw fail(`${key} không hợp lệ`);
    }
    return { id: Number(value.id) };
  }
  if (field.userId) {
    if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647) {
      throw fail('Người tạo không hợp lệ');
    }
    return Number(value);
  }
  if (field.coordinate) {
    if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === ''
      || !/^-?\d+(?:\.\d{1,8})?$/.test(String(value))
      || !Number.isFinite(Number(value)) || Math.abs(Number(value)) > field.coordinate) {
      throw fail(`${key} không hợp lệ`);
    }
    return value;
  }
  if (value === null && !field.required) return null;
  if (typeof value !== 'string' || (field.required && !value.trim())) throw fail(`${key} không hợp lệ`);
  if ((field.max && Array.from(value).length > field.max)
    || (field.maxBytes && Buffer.byteLength(value, 'utf8') > field.maxBytes)) {
    throw fail(`${key} quá dài`);
  }
  if (key === 'owner_phone' && !/^\d{10,11}$/.test(value)) throw fail('Số điện thoại phải có 10 hoặc 11 chữ số');
  if (key === 'ma_de_xuat' && (value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value))) {
    throw fail('Mã đề xuất không hợp lệ');
  }
  return value;
};

const parseCustomData = customData => {
  const data = typeof customData === 'string' ? JSON.parse(customData) : customData;
  if (data === null) return {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Dữ liệu tùy chỉnh của đề xuất không hợp lệ');
  }
  return data;
};

const parseConfig = (value, label) => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`Cấu hình ${label} không hợp lệ`);
  }
};

const isValidDate = text => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match || Number(match[1]) < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
};

const validateDynamic = async (connection, field, value, context) => {
  if (!DYNAMIC_TYPES.has(field.type) || field.source_type !== 'json') {
    throw fail(`Chưa hỗ trợ sửa trường ${field.key}`);
  }
  const empty = value === null || value === ''
    || (['multiselect', 'table'].includes(field.type) && Array.isArray(value) && !value.length);
  if (field.required && (empty || (typeof value === 'string' && !value.trim()))) {
    throw fail(`${field.label} là bắt buộc`);
  }
  if (empty && field.type !== 'table') return value;
  if (field.type === 'table') {
    if (value === null || value === '') return value;
    if (!Array.isArray(value)) throw fail(`${field.label} phải là mảng`);
    const config = parseConfig(field.source_config, field.label);
    if (!config || typeof config !== 'object' || Array.isArray(config) || !Array.isArray(config.columns)) {
      throw new Error(`Cấu hình bảng ${field.label} không hợp lệ`);
    }
    const errors = dynamicUtils.validateField({ ...field, source_config: config }, value);
    if (errors.length) throw fail(errors.join('; '));
    const columns = [];
    for (const column of config.columns) {
      if (!column || typeof column !== 'object' || typeof column.key !== 'string'
        || !column.key || columns.some(item => item.key === column.key)) {
        throw new Error(`Cấu hình bảng ${field.label} không hợp lệ`);
      }
      let referenced = {};
      if (column.field_id) {
        const [definitions] = await connection.query(
          'SELECT * FROM field_definitions WHERE entity = ? AND id = ?', ['station_proposals', column.field_id]
        );
        if (definitions.length !== 1) throw new Error(`Không xác định được trường của cột ${column.label || column.key}`);
        referenced = definitions[0];
      }
      const type = column.column_type || referenced.type || 'text';
      if (type === 'table' || !DYNAMIC_TYPES.has(type)) {
        throw fail(`Chưa hỗ trợ cột ${column.label || column.key}`);
      }
      const source = ['manual', 'datalist', 'inherit'].includes(column.options_source)
        ? column.options_source : column.data_list_id ? 'datalist' : referenced.data_list_id ? 'inherit' : 'manual';
      const dataList = source === 'datalist' ? column : source === 'inherit' ? referenced : {};
      columns.push({
        ...referenced, ...column, type, source_type: 'json',
        label: `${field.label}: ${column.label || column.key}`,
        required: Boolean(column.required),
        options: column.field_id ? referenced.options : column.options,
        data_list_id: dataList.data_list_id || null,
        data_list_column: dataList.data_list_column || null,
        parent_field: column.parent_column || null,
        source_config: null
      });
    }
    for (const column of columns) {
      if (!column.parent_field || !column.data_list_id) continue;
      const parent = columns.find(item => item.key === column.parent_field);
      if (!parent || !parent.data_list_column) {
        throw new Error(`Cấu hình trường cha của ${column.label} không hợp lệ`);
      }
      column.data_parent_column = parent.data_list_column;
    }
    const result = [];
    for (const row of value) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw fail(`${field.label}: dòng không hợp lệ`);
      const next = { ...row };
      for (const column of columns) {
        const cell = Object.hasOwn(row, column.key) ? row[column.key] : null;
        const validated = await validateDynamic(connection, column, cell, { ...context, ...row });
        if (Object.hasOwn(row, column.key)) next[column.key] = validated;
      }
      result.push(next);
    }
    return result;
  }
  if (field.type === 'user') {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'id')
      || !/^[1-9]\d*$/.test(String(value.id)) || !Number.isSafeInteger(Number(value.id))
      || Number(value.id) > 2147483647) throw fail(`${field.label} không hợp lệ`);
    const id = Number(value.id);
    const [users] = await connection.query('SELECT id FROM users WHERE id = ?', [id]);
    if (!users.length) throw fail(`${field.label}: tài khoản không tồn tại`);
    return { id };
  }
  if (field.type === 'date' || field.type === 'datetime') {
    if (typeof value !== 'string') throw fail(`${field.label} không hợp lệ`);
    const match = field.type === 'date' ? [value, value] : /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
    if (!match || !isValidDate(match[1]) || (field.type === 'datetime'
      && (Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4] || 0) > 59))) {
      throw fail(`${field.label} không hợp lệ`);
    }
    return value;
  }
  if (field.type === 'select' || field.type === 'multiselect') {
    const values = field.type === 'select' ? [value] : value;
    if (!Array.isArray(values) || values.some(item =>
      !['string', 'number', 'boolean'].includes(typeof item)
      || (typeof item === 'number' && !Number.isFinite(item)))) throw fail(`${field.label} không hợp lệ`);
    let options;
    if (field.data_list_id) {
      if (!field.data_list_column) throw new Error(`Cấu hình danh mục ${field.label} thiếu cột giá trị`);
      const [rows] = await connection.query('SELECT data FROM data_list_rows WHERE list_id = ?', [field.data_list_id]);
      const parent = field.parent_field ? context[field.parent_field] : null;
      if (field.parent_field && (parent === null || parent === undefined || parent === '')) {
        throw fail(`${field.label}: thiếu giá trị trường cha`);
      }
      options = rows.map(row => {
        const data = parseConfig(row.data, field.label);
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error(`Dữ liệu danh mục ${field.label} không hợp lệ`);
        }
        return data;
      }).filter(data => !field.parent_field || String(data[field.data_parent_column || field.parent_field] ?? '') === String(parent))
        .map(data => data[field.data_list_column]);
    } else {
      const configured = parseConfig(field.options, field.label);
      if (configured !== null && !Array.isArray(configured)) throw new Error(`Cấu hình lựa chọn ${field.label} không hợp lệ`);
      options = (configured || []).map(option => option && typeof option === 'object' ? (option.value ?? option.label) : option);
      if (field.parent_field && field.source_config) {
        const parent = context[field.parent_field];
        if (parent === null || parent === undefined || parent === '') throw fail(`${field.label}: thiếu giá trị trường cha`);
        const mapping = parseConfig(field.source_config, field.label);
        if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error(`Cấu hình lựa chọn ${field.label} không hợp lệ`);
        if (Object.hasOwn(mapping, parent)) {
          if (!Array.isArray(mapping[parent])) throw new Error(`Cấu hình lựa chọn ${field.label} không hợp lệ`);
          options = options.filter(option => mapping[parent].includes(option));
        }
      }
    }
    if (values.some(item => !options.includes(item))) throw fail(`${field.label} không hợp lệ`);
    return value;
  }
  if (!empty) {
    if (field.type === 'number') {
      if ((typeof value !== 'number' && typeof value !== 'string')
        || String(value).trim() === '' || !Number.isFinite(Number(value))) {
        throw fail(`${field.label} phải là số`);
      }
    } else if (field.type !== 'boolean' && typeof value !== 'string') {
      throw fail(`${field.label} không hợp lệ`);
    }
  }
  const errors = dynamicUtils.validateField(field, value);
  if (errors.length) throw fail(errors.join('; '));
  return value;
};

const normalizeCommitments = value => {
  if (value === null) return { rows: null, total: null };
  if (!Array.isArray(value) || value.length > 50) throw fail('Bảng trụ chốt không hợp lệ');
  if (!value.length) return { rows: [], total: null };
  const keys = new Set();
  const rows = value.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw fail(`Dòng ${index + 1} không hợp lệ`);
    const model = typeof row.mo_hinh === 'string' ? row.mo_hinh.trim().toUpperCase() : '';
    const pole = typeof row.loai_tru === 'string' ? row.loai_tru.trim() : '';
    if (!['NQ', 'LK', 'TDT'].includes(model) || !pole) {
      throw fail(`Dòng ${index + 1}: mô hình hoặc loại trụ không hợp lệ`);
    }
    for (const key of ['gia_niem_yet', 'gia_uu_dai']) {
      if (row[key] != null && row[key] !== '' && commitmentAmounts.centsOf(row[key]) === null) {
        throw fail(`Dòng ${index + 1}: ${key} không hợp lệ`);
      }
    }
    const source = row.source_key ?? row.id ?? `line:${index + 1}`;
    if ((typeof source !== 'string' && typeof source !== 'number')
      || !String(source).trim() || String(source).length > 100 || keys.has(String(source))) {
      throw fail(`Dòng ${index + 1}: mã dòng không hợp lệ hoặc bị trùng`);
    }
    keys.add(String(source));
    return { ...row, mo_hinh: model, loai_tru: pole };
  });
  return commitmentAmounts.calculate(rows);
};

const commitmentStructure = rows => {
  if (!Array.isArray(rows)) return rows;
  return rows.map(({ gia_chot, gia_niem_yet, gia_uu_dai, thanh_tien, ...rest }) => rest);
};

const update = async (id, body, actor, options = {}) => {
  const proposalId = Number(id);
  if (!/^\d+$/.test(String(id)) || !Number.isSafeInteger(proposalId) || proposalId < 1 || proposalId > 2147483647) {
    throw fail('Mã đề xuất không hợp lệ');
  }
  if (!actor || actor.role !== 'SUPER_ADMIN' || !Number.isSafeInteger(actor.id) || actor.id < 1
    || !Number.isSafeInteger(actor.tokenVersion) || actor.tokenVersion < 0) {
    throw fail('Không có quyền sửa chi tiết', 403);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !['changes', 'dynamic_changes', 'reason'].includes(key))
    || (body.changes != null && (typeof body.changes !== 'object' || Array.isArray(body.changes)))
    || (body.dynamic_changes != null && (typeof body.dynamic_changes !== 'object' || Array.isArray(body.dynamic_changes)))) {
    throw fail('Dữ liệu sửa chi tiết không hợp lệ');
  }
  const entries = Object.entries(body.changes || {});
  const dynamicEntries = Object.entries(body.dynamic_changes || {});
  if (!entries.length && !dynamicEntries.length) throw fail('Không có thay đổi');
  if (options.basicOnly && entries.some(([key]) => !BASIC_FIELDS.includes(key))) {
    throw fail('Trường này chưa được hỗ trợ trong trang sửa chi tiết');
  }
  for (const [key] of entries) if (!Object.hasOwn(FIELDS, key)) throw fail(`Chưa hỗ trợ sửa trường ${key}`);
  for (const [key] of dynamicEntries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key === '__proto__'
      || key === 'constructor' || key === 'prototype'
      || Object.hasOwn(FIELDS, key) || RESERVED_DYNAMIC_KEYS.has(key)) {
      throw fail(`Chưa hỗ trợ sửa trường ${key}`);
    }
  }
  if (body.reason != null && typeof body.reason !== 'string') throw fail('Lý do không hợp lệ');
  if (body.reason?.trim().length > 5000) throw fail('Lý do không được vượt quá 5000 ký tự');

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.query('SELECT id, role, status, token_version FROM users WHERE id = ? FOR UPDATE', [actor.id]);
    if (!users.length || users[0].role !== 'SUPER_ADMIN' || users[0].status !== 'ACTIVE'
      || Number(users[0].token_version || 0) !== actor.tokenVersion) {
      throw fail('Tài khoản không còn quyền sửa chi tiết', 403);
    }
    const [rows] = await connection.query('SELECT * FROM station_proposals WHERE id = ? FOR UPDATE', [proposalId]);
    if (!rows.length) throw fail('Không tìm thấy đề xuất', 404);
    const current = rows[0];
    const specialDynamicEntries = entries.filter(([key]) => key === 'ma_de_xuat' || USER_FIELDS.has(key));
    const customData = specialDynamicEntries.length || dynamicEntries.length ? parseCustomData(current.custom_data) : null;
    const patch = {};
    const changes = {};
    for (const [key, value] of entries) {
      const old = key === 'ma_de_xuat' || USER_FIELDS.has(key) ? (customData[key] ?? null) : current[key];
      if (FIELDS[key].commitments) {
        const oldRows = typeof old === 'string' ? JSON.parse(old) : (old ?? null);
        const next = normalizeCommitments(value);
        if (snapshot.token(oldRows) === snapshot.token(next.rows)
          && (current.tong_gia_tri_chot == null ? next.total === null
            : commitmentAmounts.centsOf(current.tong_gia_tri_chot) === commitmentAmounts.centsOf(next.total))) continue;
        const [stations] = await connection.query(
          'SELECT id FROM charging_stations WHERE proposal_id = ? ORDER BY id FOR UPDATE', [proposalId]
        );
        if (stations.length > 1) throw new Error('Có nhiều hồ sơ ON trạm cho cùng đề xuất');
        if (stations.length && snapshot.token(commitmentStructure(oldRows)) !== snapshot.token(commitmentStructure(next.rows))) {
          throw fail('Trụ chốt đã liên kết ON trạm; chưa thể đổi số lượng hoặc loại trụ khi chưa hỗ trợ đối soát', 409);
        }
        patch.chot_so_luong_tru = next.rows === null ? null : JSON.stringify(next.rows);
        patch.tong_gia_tri_chot = next.total;
        changes.chot_so_luong_tru = { old: oldRows, new: next.rows };
        changes.tong_gia_tri_chot = { old: current.tong_gia_tri_chot ?? null, new: next.total };
        continue;
      }
      if (key !== 'user_id' && !USER_FIELDS.has(key) && old === value) continue;
      let next;
      if (FIELDS[key].configuredSelect) {
        const [definitions] = await connection.query(
          'SELECT * FROM field_definitions WHERE entity = ? AND `key` = ? FOR UPDATE',
          ['station_proposals', key]
        );
        if (definitions.length !== 1 || definitions[0].source_type !== 'fixed'
          || definitions[0].type !== 'select') throw fail(`Không xác định được cấu hình trường ${key}`);
        if (value !== null && (typeof value !== 'string' || Array.from(value).length > FIELDS[key].max)) {
          throw fail(`${definitions[0].label} không hợp lệ`);
        }
        next = await validateDynamic(connection, { ...definitions[0], source_type: 'json' }, value, {
          ...current, ...parseCustomData(current.custom_data), ...body.changes, ...body.dynamic_changes
        });
      } else {
        next = validate(key, value);
      }
      if (key === 'user_id' && old !== null && Number(old) === next) continue;
      if (FIELDS[key].coordinate && old !== null && Number(old) === Number(next)) continue;
      if (USER_FIELDS.has(key) && snapshot.token(old) === snapshot.token(next)) continue;
      patch[key] = next;
      changes[key] = { old, new: next };
    }
    const dynamicPatch = {};
    if (dynamicEntries.length) {
      const placeholders = dynamicEntries.map(() => '?').join(', ');
      const [definitions] = await connection.query(
        `SELECT * FROM field_definitions WHERE entity = ? AND \`key\` IN (${placeholders}) FOR UPDATE`,
        ['station_proposals', ...dynamicEntries.map(([key]) => key)]
      );
      if (options.basicOnly) {
        const editable = basicEditableFields(definitions).dynamic;
        if (dynamicEntries.some(([key]) => !editable.includes(key))) {
          throw fail('Trường này chưa được hỗ trợ trong trang sửa chi tiết');
        }
      }
      for (const [key, value] of dynamicEntries) {
        const matching = definitions.filter(field => field.key === key);
        if (matching.length !== 1) throw fail(`Không xác định được cấu hình trường ${key}`);
        const old = Object.hasOwn(customData, key) ? customData[key] : null;
        let unchanged;
        try {
          unchanged = snapshot.token(old) === snapshot.token(value);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          throw fail(`${matching[0].label} không hợp lệ`);
        }
        if (unchanged) continue;
        const next = await validateDynamic(connection, matching[0], value, {
          ...current, ...customData, ...body.changes, ...body.dynamic_changes
        });
        dynamicPatch[key] = next;
        changes[`custom_data.${key}`] = { old, new: next };
      }
    }
    const keys = Object.keys(patch);
    const dynamicKeys = Object.keys(dynamicPatch);
    if (!keys.length && !dynamicKeys.length) throw fail('Không có thay đổi');
    for (const key of USER_FIELDS) {
      if (!patch[key]) continue;
      const [targetUsers] = await connection.query('SELECT id FROM users WHERE id = ?', [patch[key].id]);
      if (!targetUsers.length) throw fail(`${key}: tài khoản không tồn tại`);
    }
    let ownerRequests = [];
    if (Object.hasOwn(patch, 'user_id')) {
      const [targetUsers] = await connection.query('SELECT id FROM users WHERE id = ?', [patch.user_id]);
      if (!targetUsers.length) throw fail('Người tạo không tồn tại');
      [ownerRequests] = await connection.query(
        `SELECT id, target_user_id FROM proposal_requests
         WHERE proposal_id = ? AND status = 'OPEN' AND target_user_id <=> ?
           AND request_type IN ('UPDATE_INFO', 'SUPPLEMENT', 'LAYOUT_SUPPLEMENT', 'REVISE_BCDX')
           AND target_department IS NULL
           AND (target_title = 'Người đề xuất'
             OR (? IS NOT NULL AND target_title IS NULL AND request_type IN ('UPDATE_INFO', 'SUPPLEMENT', 'LAYOUT_SUPPLEMENT')))
         ORDER BY id FOR UPDATE`,
        [proposalId, current.user_id, current.user_id]
      );
    }
    try {
      const fixedKeys = keys.filter(key => key !== 'ma_de_xuat' && !USER_FIELDS.has(key));
      const jsonKeys = keys.filter(key => key === 'ma_de_xuat' || USER_FIELDS.has(key));
      const assignments = fixedKeys.map(key => `\`${key}\` = ?`);
      const params = fixedKeys.map(key => patch[key]);
      if (jsonKeys.length || dynamicKeys.length) {
        const jsonAssignments = [
          ...jsonKeys.map(key => `'$.${key}', ${USER_FIELDS.has(key) ? 'CAST(? AS JSON)' : '?'}`),
          ...dynamicKeys.map(() => '?, CAST(? AS JSON)')
        ];
        assignments.push(`custom_data = JSON_SET(CASE WHEN custom_data IS NULL OR JSON_TYPE(custom_data) = 'NULL' THEN JSON_OBJECT() ELSE custom_data END, ${
          jsonAssignments.join(', ')
        })`);
        params.push(...jsonKeys.map(key => USER_FIELDS.has(key) ? JSON.stringify(patch[key]) : patch[key]));
        for (const key of dynamicKeys) params.push(`$.${key}`, JSON.stringify(dynamicPatch[key]));
      }
      await connection.query(
        `UPDATE station_proposals SET ${assignments.join(', ')} WHERE id = ?`,
        [...params, proposalId]
      );
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY' && String(error.message).includes('uq_proposals_ma_de_xuat')) {
        throw fail('Mã đề xuất đã tồn tại', 409);
      }
      throw error;
    }
    if (ownerRequests.length) {
      const ids = ownerRequests.map(request => request.id);
      await connection.query(
        `UPDATE proposal_requests SET target_user_id = ? WHERE id IN (${ids.map(() => '?').join(', ')})`,
        [patch.user_id, ...ids]
      );
      changes.owner_tasks = {
        old: ownerRequests.map(request => ({ id: request.id, target_user_id: request.target_user_id })),
        new: ownerRequests.map(request => ({ id: request.id, target_user_id: patch.user_id }))
      };
    }
    if (Object.hasOwn(patch, 'ma_de_xuat')) {
      const sequence = parseCodeToSeq(patch.ma_de_xuat);
      if (sequence) {
        await connection.query(
          `INSERT INTO proposal_sequences (prefix, last_number) VALUES (?, ?)
           ON DUPLICATE KEY UPDATE last_number = GREATEST(last_number, VALUES(last_number))`,
          [sequence.prefix, sequence.num]
        );
      }
    }
    await audit.record(connection, { proposalId, actor, reason: body.reason, changes });
    await connection.commit();
    return { id: proposalId, changes };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

module.exports = { update, basicEditableFields };
