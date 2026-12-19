const crypto = require('crypto');
const pool = require('../../../utils/db');
const { isGdtt, isGdkv } = require('../../../constants/salesRanks');
const leadAccess = require('./leadAccessService');
const { canManageAllLeads } = require('../../../utils/leadPortal');
const consultation = require('./leadConsultationService');
const { values } = require('../../../utils/multiValueFilter');

const SYSTEM_KEYS = new Set(['id', 'journey_id', 'lead_code', 'stage', 'created_by', 'created_at', 'updated_at']);

const normalizeUserValue = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const raw = (typeof value === 'object') ? (value.id ?? value.user_id ?? value.value) : value;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const lookupProvince = async (province, conn = pool) => {
  if (!province) return null;
  const [lists] = await conn.query(
    "SELECT id FROM data_lists WHERE name IN ('Tỉnh', 'dm_tinh') ORDER BY (name = 'Tỉnh') DESC LIMIT 1"
  );
  if (lists.length === 0) return null;
  const [rows] = await conn.query(
    'SELECT `data` FROM data_list_rows WHERE list_id = ?',
    [lists[0].id]
  );
  for (const r of rows) {
    let d = r.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { continue; } }
    const name = d.ten_tinh || d.tinh || '';
    if (String(name).trim() === String(province).trim()) {
      return { province_code: d.ma_tinh || null, region: d.vung_mien || null };
    }
  }
  return { notFound: true };
};

const checkWard = async (ward, province, conn = pool) => {
  if (!ward) return true;
  const [lists] = await conn.query(
    "SELECT id FROM data_lists WHERE name = 'Danh mục Phường Xã' LIMIT 1"
  );
  if (lists.length === 0) return true;
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS c FROM data_list_rows
      WHERE list_id = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(\`data\`, '$.xa')) = ?
        AND JSON_UNQUOTE(JSON_EXTRACT(\`data\`, '$.tinh')) = ?`,
    [lists[0].id, String(ward).trim(), String(province).trim()]
  );
  return rows[0].c > 0;
};

const parseCustomData = (val) => {
  if (!val) return {};
  if (typeof val === 'object') return val;
  try { return JSON.parse(val); } catch { return {}; }
};

const FILTER_COLUMNS = {
  consultation_status: 'l.consultation_status',
  stage: 'l.stage',
  source: 'l.source',
  province: 'l.province',
  region: 'l.region',
  assigned_user_id: 'l.assigned_user_id',
  assigned_department: 'l.assigned_department',
  customer_classification: 'l.customer_classification',
  sales_outcome: 'l.sales_outcome',
};

const LEAD_STAGE_RANKS = {
  NEW: 0, ASSIGNED: 1, CSKH: 2, QUALIFIED: 3, TVBH: 4,
  PROPOSAL: 5, STATION: 6, ON: 7,
};

const CLASSIFICATION_CODES = {
  'TIEM_NANG': 'TIEM_NANG',
  'Tiềm năng': 'TIEM_NANG',
  'QUAN_TAM': 'QUAN_TAM',
  'Quan tâm': 'QUAN_TAM',
  'THEO_DOI': 'THEO_DOI',
  'Theo dõi thêm': 'THEO_DOI',
  'KHONG_CHAT_LUONG': 'KHONG_CHAT_LUONG',
  'Không chất lượng': 'KHONG_CHAT_LUONG',
};

const normalizeClassification = (value) => {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return CLASSIFICATION_CODES[s] || s;
};

// Phân loại được phép phân chia/giao Lead — nguồn sự thật chung cho
// leadAssignmentService + updateLead (PUT assigned_user_id).
const ASSIGNABLE_CLASSIFICATIONS = ['TIEM_NANG', 'QUAN_TAM'];

const isAssignableClassification = (value) =>
  ASSIGNABLE_CLASSIFICATIONS.includes(normalizeClassification(value));

// Chuẩn hóa giá trị query: Express trả mảng khi key lặp lại (panel + column filter
// cùng field) — lấy giá trị cuối khác rỗng thay vì để mysql escape mảng gây 500.
const normalizeQueryValue = (v) => {
  if (Array.isArray(v)) {
    const last = [...v].reverse().find((x) => x !== undefined && x !== null && String(x).trim() !== '');
    return last === undefined ? '' : last;
  }
  return v;
};

const classificationFilterValues = (value) => {
  const key = String(value).trim().toLowerCase();
  if (['tiềm năng', 'tiem_nang', 'ut1'].includes(key)) return ['Tiềm năng', 'TIEM_NANG', 'ut1'];
  if (['quan tâm', 'quan_tam', 'ut2'].includes(key)) return ['Quan tâm', 'QUAN_TAM', 'ut2'];
  return [value];
};

// Điều kiện lọc danh sách Lead dùng chung cho GET list và Excel export.
// Hỗ trợ __empty__ (chưa có giá trị) + khoảng ngày. Không ném lỗi với mảng.
const applyLeadListFilters = (where, params, query, alias = 'l.') => {
  const q = {};
  Object.keys(query || {}).forEach((k) => { q[k] = normalizeQueryValue(query[k]); });
  const EMPTY_FILTER = '__empty__';
  const applyFilter = (key, selected) => {
    const col = `${alias}${FILTER_COLUMNS[key].split('.')[1]}`;
    const choices = values(selected);
    if (!choices.length) return;
    const includeEmpty = choices.includes(EMPTY_FILTER);
    const nonEmpty = choices.filter(value => value !== EMPTY_FILTER);
    const expanded = [...new Set(nonEmpty.flatMap(value =>
      key === 'customer_classification' ? classificationFilterValues(value) : [value]))];
    const clauses = [];
    if (expanded.length) {
      clauses.push(`${col} IN (${expanded.map(() => '?').join(',')})`);
      params.push(...expanded);
    }
    if (includeEmpty) clauses.push(key === 'assigned_user_id' ? `${col} IS NULL` : `(${col} IS NULL OR ${col} = '')`);
    where.push(`(${clauses.join(' OR ')})`);
  };
  Object.keys(FILTER_COLUMNS).forEach((key) => {
    applyFilter(key, q[key]);
    applyFilter(key, query?.[`filter_${key}`]);
  });
  const dateField = q.date_field === 'updated_at' ? `${alias}updated_at` : `${alias}created_at`;
  if (q.date_from && String(q.date_from).trim()) {
    where.push(`${dateField} >= ?`);
    params.push(`${String(q.date_from).slice(0, 10)} 00:00:00`);
  }
  if (q.date_to && String(q.date_to).trim()) {
    where.push(`${dateField} <= ?`);
    params.push(`${String(q.date_to).slice(0, 10)} 23:59:59`);
  }
  return q;
};

// Kiểm tra giá trị thuộc danh mục (datalist) của field — data-driven, không hard-code.
// Field không gắn datalist → bỏ qua (trả true).
const checkFieldOptionValue = async (entity, fieldKey, value, conn = pool) => {
  if (value === undefined || value === null || String(value).trim() === '') return true;
  const [defs] = await conn.query(
    'SELECT data_list_id FROM field_definitions WHERE entity = ? AND `key` = ? LIMIT 1',
    [entity, fieldKey]
  );
  const def = defs[0];
  if (!def || !def.data_list_id) return true;
  const [rows] = await conn.query('SELECT `data` FROM data_list_rows WHERE list_id = ?', [def.data_list_id]);
  const v = String(value).trim();
  for (const r of rows) {
    let d = r.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { continue; } }
    if (String(d.value ?? '') === v || String(d.label ?? '') === v) return true;
  }
  return false;
};

// Tra phòng ban routing theo vùng từ Data List 'MKT Lead Routing' (không hard-code).
const getRoutingDepartment = async (region, conn = pool) => {
  if (!region) return null;
  const [lists] = await conn.query(
    "SELECT id FROM data_lists WHERE name = 'MKT Lead Routing' LIMIT 1"
  );
  if (lists.length === 0) return null;
  const [rows] = await conn.query('SELECT `data` FROM data_list_rows WHERE list_id = ?', [lists[0].id]);
  for (const r of rows) {
    let d = r.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { continue; } }
    if (String(d.vung_mien || '').trim() !== String(region).trim()) continue;
    const active = d.active;
    const on = active === true || active === 1 || active === '1' || String(active).toLowerCase() === 'true';
    if (!on) continue;
    return d.department ? String(d.department).trim() : null;
  }
  return null;
};

// Scope Lead theo contract docs/8/mkt/04 §3 — WHERE clause, khong filter FE.
// Tra ve null (khong gioi han) hoac { sql, params } cho nguoi dung hien tai.
const buildScope = async (user) => {
  return leadAccess.buildScope(user);
};

exports.getLeads = async (query, user) => {
  const { condition } = await require('./leadTabsService').getTabFilter(normalizeQueryValue(query.tab), user);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10));
  const search = String(normalizeQueryValue(query.search) || '').trim();

  const where = [condition.sql];
  const params = [...condition.params];

  if (search) {
    where.push('(l.full_name LIKE ? OR l.phone LIKE ? OR l.lead_code LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }

  applyLeadListFilters(where, params, query, 'l.');

  const scope = await buildScope(user);
  if (scope) {
    where.push(scope.sql);
    params.push(...scope.params);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM leads l ${whereSql}`,
    params
  );

  const [rows] = await pool.query(
    `SELECT l.*, j.journey_code
       FROM leads l
       JOIN business_journeys j ON j.id = l.journey_id
       ${whereSql}
      ORDER BY l.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit]
  );

  let enriched = rows;
  try {
    const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
    const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('leads');
    enriched = await dynamicUtils.enrichUserFieldsMany(rows, fieldDefs);
  } catch { /* silent */ }

  const resolvePermissions = await leadAccess.permissionResolver(user);
  return {
    leads: await Promise.all(enriched.map(async (lead, index) => ({
      ...lead,
      permissions: resolvePermissions(rows[index]),
      consultation_timing: await consultation.getTiming(lead)
    }))),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
};

const canAccessLead = async (lead, user) => {
  if (!lead) return false;
  return (await leadAccess.permissions(lead, user)).can_view;
};

const getLeadRow = async (id, conn = pool) => {
  const [rows] = await conn.query(
    `SELECT l.*, j.journey_code, j.current_stage AS journey_stage
       FROM leads l
       JOIN business_journeys j ON j.id = l.journey_id
      WHERE l.id = ?
      LIMIT 1`,
    [id]
  );
  return rows[0] || null;
};

exports.createLead = async (data, user, opts = {}) => {
  if (!canManageAllLeads(user)) throw Object.assign(new Error('Không có quyền tạo khách hàng'), { statusCode: 403 });
  if (data.sales_outcome === 'SUCCESS') {
    throw Object.assign(new Error('Khách hàng chưa có đề xuất. Vui lòng lưu và tạo đề xuất.'), { statusCode: 409 });
  }
  const fullName = String(data.full_name || '').trim();
  const phone = String(data.phone || '').trim();
  if (!fullName) {
    const err = new Error('Họ tên là bắt buộc');
    err.statusCode = 400;
    throw err;
  }
  if (!/^\d{10}$/.test(phone)) {
    const err = new Error('Số điện thoại phải có đúng 10 chữ số');
    err.statusCode = 400;
    throw err;
  }
  const province = String(data.province || '').trim();
  if (!province) {
    const err = new Error('Tỉnh/Thành phố là bắt buộc');
    err.statusCode = 400;
    throw err;
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const geo = await lookupProvince(province, conn);
    if (!geo || geo.notFound) {
      const err = new Error(`Tỉnh/Thành phố "${province}" không thuộc danh mục`);
      err.statusCode = 400;
      throw err;
    }
    if (data.ward && !(await checkWard(data.ward, province, conn))) {
      const err = new Error(`Phường/Xã "${data.ward}" không thuộc "${province}"`);
      err.statusCode = 400;
      throw err;
    }
    const optionLabels = { customer_type: 'Đối tượng khách hàng', source: 'Nguồn Lead', customer_classification: 'Phân loại khách hàng' };
    for (const k of Object.keys(optionLabels)) {
      if (data[k] !== undefined && data[k] !== null && String(data[k]).trim() !== '') {
        if (!(await checkFieldOptionValue('leads', k, String(data[k]).trim(), conn))) {
          const err = new Error(`${optionLabels[k]} "${String(data[k]).trim()}" không thuộc danh mục`);
          err.statusCode = 400;
          throw err;
        }
      }
    }

    const journeyCode = crypto.randomUUID();
    const [jres] = await conn.query(
      "INSERT INTO business_journeys (journey_code, current_stage, status, started_at) VALUES (?, 'NEW', 'ACTIVE', NOW())",
      [journeyCode]
    );
    const journeyId = jres.insertId;

    const customData = {};
    ['cskh_history', 'cskh_note', 'tvbh_history', 'tvbh_note'].forEach((k) => {
      if (data[k] !== undefined) customData[k] = data[k];
    });

    const [lres] = await conn.query(
      `INSERT INTO leads (journey_id, full_name, phone, email, address, province, ward,
        province_code, region, customer_type, source, note, stage,
        customer_classification, sales_outcome, custom_data, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, NULL, ?, ?)`,
      [
        journeyId, fullName, phone,
        data.email ? String(data.email).trim() : null,
        data.address ? String(data.address).trim() : null,
        province,
        data.ward ? String(data.ward).trim() : null,
        geo.province_code, geo.region,
        data.customer_type ? String(data.customer_type).trim() : null,
        data.source ? String(data.source).trim() : null,
        data.note ? String(data.note).trim() : null,
        data.customer_classification ? String(data.customer_classification).trim() : null,
        JSON.stringify(customData),
        user.id,
      ]
    );
    const leadId = lres.insertId;
    const leadCode = `LD-${String(leadId).padStart(6, '0')}`;
    await conn.query("UPDATE leads SET lead_code = ?, consultation_status = 'WAITING_ALLOCATION' WHERE id = ?", [leadCode, leadId]);

    const journeyActivityService = require('./journeyActivityService');
    await journeyActivityService.log({
      journey_id: journeyId,
      entity_type: 'lead',
      entity_id: leadId,
      action: 'lead_created',
      stage_after: 'NEW',
      actor_id: user.id,
      actor_role: user.role,
      source: opts.source || 'admin',
      ip: opts.ip || null,
    }, conn);

    await conn.commit();
    return await getLeadRow(leadId);
  } catch (err) {
    try { await conn.rollback(); } catch { /* silent */ }
    throw err;
  } finally {
    conn.release();
  }
};

const notifyLeadUpdate = async (lead, updated, user) => {
  try {
    const crmLeadId = lead.external_crm_id || null;
    if (crmLeadId && updated) {
      const crmOutboundService = require('../../crm/services/crmOutboundService');
      const crmStatusMapping = require('../../../integrations/crm/crmStatusMapping');
      if (lead.stage !== updated.stage) {
        const crmStatus = crmStatusMapping.mapTmtStageToCrm(updated.stage);
        if (crmStatus) {
          await crmOutboundService.enqueue({
            eventId: `eg_${lead.id}_stage_${Date.now()}`,
            eventType: 'lead.result',
            leadId: lead.id,
            crmLeadId,
            payload: { leadId: crmLeadId, status: crmStatus, note: `Trạng thái: ${updated.stage}`, staff: user.full_name || '', ref: `EG-${lead.id}` }
          });
        }
      }
      if (lead.customer_classification !== updated.customer_classification && normalizeClassification(updated.customer_classification) === 'KHONG_CHAT_LUONG') {
        await crmOutboundService.enqueue({
          eventId: `eg_${lead.id}_badquality_${Date.now()}`,
          eventType: 'lead.result',
          leadId: lead.id,
          crmLeadId,
          payload: { leadId: crmLeadId, status: 'bad_quality', reason: 'Không chất lượng', note: 'Phân loại: Không chất lượng', staff: user.full_name || '', ref: `EG-${lead.id}` }
        });
      }
    }
  } catch (error) {
    console.error(`[CRM] notify lead update failed: leadId=${lead.id}`, error);
  }
};

exports.updateLead = async (id, data, user, opts = {}) => {
  let lead = await getLeadRow(id);
  if (!lead) {
    const err = new Error('Không tìm thấy Lead');
    err.statusCode = 404;
    throw err;
  }
  if (!(await canAccessLead(lead, user))) {
    const err = new Error('Không có quyền sửa Lead này');
    err.statusCode = 403;
    throw err;
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [locked] = await conn.query('SELECT id FROM leads WHERE id = ? FOR UPDATE', [id]);
    if (!locked.length) throw Object.assign(new Error('Không tìm thấy khách hàng'), { statusCode: 404 });
    lead = await getLeadRow(id, conn);
    const updated = await applyLeadUpdate(conn, lead, data, user, opts);
    await conn.commit();
    await notifyLeadUpdate(lead, updated, user);
    return updated;
  } catch (err) {
    try { await conn.rollback(); } catch { /* silent */ }
    throw err;
  } finally {
    conn.release();
  }
};

const applyLeadUpdate = async (conn, lead, data, user, opts = {}) => {
  const id = lead.id;

  const patch = {};
  await consultation.assertUpdateAllowed(lead, data, user, conn);
  const nextOutcome = data.sales_outcome === undefined ? lead.sales_outcome : data.sales_outcome;
  if (!opts.creatingProposal && user?.role !== 'SUPER_ADMIN'
      && nextOutcome === 'SUCCESS' && lead.sales_outcome !== 'SUCCESS') {
    await require('./leadProposalRequirement').assertSatisfied(lead, 'SUCCESS', conn);
  }
  // assigned_department KHÔNG nhận trực tiếp từ PUT (đi qua /assign hoặc tự resolve
  // nội bộ khi đổi người) — tránh ghi phòng ban bừa / NULL gây 500 ở history.
  const updatable = ['full_name', 'phone', 'email', 'address', 'province', 'ward',
    'customer_type', 'source', 'note', 'customer_classification', 'sales_outcome',
    'cskh_note', 'tvbh_note', 'cskh_history', 'tvbh_history',
    'assigned_user_id'];
  updatable.forEach((k) => {
    if (data[k] !== undefined) patch[k] = data[k];
  });

  if (patch.full_name !== undefined && !String(patch.full_name).trim()) {
    const err = new Error('Họ tên là bắt buộc');
    err.statusCode = 400;
    throw err;
  }
  if (patch.phone !== undefined) {
    const digits = String(patch.phone).replace(/[^\d]/g, '');
    if (!/^\d{10}$/.test(digits)) {
      const err = new Error('Số điện thoại phải có đúng 10 chữ số');
      err.statusCode = 400;
      throw err;
    }
    patch.phone = digits;
  }
  if (patch.assigned_user_id !== undefined) {
    const n = normalizeUserValue(patch.assigned_user_id);
    if (patch.assigned_user_id !== null && patch.assigned_user_id !== '' && n === null) {
      const err = new Error('Người phụ trách không hợp lệ');
      err.statusCode = 400;
      throw err;
    }
    const effClassForAssign = patch.customer_classification !== undefined
      ? patch.customer_classification : lead.customer_classification;
    const changedAssignee = Number(n || 0) !== Number(lead.assigned_user_id || 0);
    if (n && changedAssignee && !isAssignableClassification(effClassForAssign)) {
      const err = new Error('Chỉ Lead có Phân loại khách hàng là Tiềm năng hoặc Quan tâm mới được phân về phòng ban');
      err.statusCode = 400;
      throw err;
    }
    patch.assigned_user_id = n;
    if (changedAssignee) patch.assigned_at = n ? new Date() : null;
    if (changedAssignee && n) {
      // Đổi người qua PUT cũng phải đúng luật như /assign: GĐKV đang hoạt động,
      // phòng ban resolve theo lead → GĐKV → routing (không bao giờ để NULL).
      const [trows] = await conn.query(
        'SELECT id, role, status, custom_data FROM users WHERE id = ? LIMIT 1', [n]
      );
      const target = trows[0];
      const tcd = parseCustomData(target && target.custom_data);
      const targetIsGdtt = target && isGdtt(tcd.chuc_vu, tcd.department || '');
      const targetIsGdkv = target && isGdkv(tcd.chuc_vu, tcd.department || '');
      if (!target || target.status !== 'ACTIVE' || !leadAccess.context(target).isBusiness || (!targetIsGdkv && !targetIsGdtt)) {
        const err = new Error('Chỉ giao Lead cho GĐTTKD/GĐKV đang hoạt động');
        err.statusCode = 400;
        throw err;
      }
      if (targetIsGdtt) {
        const err = new Error('Phân bổ thủ công chỉ được giao cho GĐKV');
        err.statusCode = 403;
        throw err;
      }
      let dept;
      if (targetIsGdtt) {
        // Giao GĐTTKD (chỉ ADMIN/SUPER): phòng ban theo GĐTTKD được chọn.
        dept = tcd.department || null;
        if (!dept) {
          const err = new Error('Không xác định được phòng ban của GĐTTKD');
          err.statusCode = 400;
          throw err;
        }
      } else {
        dept = lead.assigned_department || null;
        if (dept && tcd.department && String(tcd.department) !== String(dept)) {
          const err = new Error(`GĐKV phải thuộc "${dept}" (đổi phòng ban phải dùng Phân chia Leads)`);
          err.statusCode = 400;
          throw err;
        }
        if (!dept) dept = tcd.department || null;
        if (!dept && lead.region) dept = await getRoutingDepartment(lead.region, conn);
        if (!dept) {
          const err = new Error('Lead chưa có phòng ban (thiếu routing theo vùng)');
          err.statusCode = 400;
          throw err;
        }
      }
      patch.assigned_department = dept;
    }
    if (changedAssignee && !n) patch.assigned_department = lead.assigned_department || null;
  }

  const province = patch.province !== undefined ? String(patch.province).trim() : lead.province;
  if (patch.province !== undefined && !province) {
    const err = new Error('Tỉnh/Thành phố là bắt buộc');
    err.statusCode = 400;
    throw err;
  }
  if (patch.province !== undefined || patch.ward !== undefined) {
    const ward = patch.ward !== undefined ? patch.ward : lead.ward;
    const geo = await lookupProvince(province, conn);
    if (!geo || geo.notFound) {
      const err = new Error(`Tỉnh/Thành phố "${province}" không thuộc danh mục`);
      err.statusCode = 400;
      throw err;
    }
    if (ward && !(await checkWard(ward, province, conn))) {
      const err = new Error(`Phường/Xã "${ward}" không thuộc "${province}"`);
      err.statusCode = 400;
      throw err;
    }
    patch.province_code = geo.province_code;
    patch.region = geo.region;
  }

  const optionLabels = { customer_type: 'Đối tượng khách hàng', source: 'Nguồn Lead', customer_classification: 'Phân loại khách hàng' };
  for (const k of Object.keys(optionLabels)) {
    if (patch[k] !== undefined && patch[k] !== null && String(patch[k]).trim() !== '') {
      if (!(await checkFieldOptionValue('leads', k, String(patch[k]).trim(), conn))) {
        const err = new Error(`${optionLabels[k]} "${String(patch[k]).trim()}" không thuộc danh mục`);
        err.statusCode = 400;
        throw err;
      }
    }
  }

  // Suy giai đoạn Lead từ dữ liệu (chỉ nâng, không hạ, không đụng UNQUALIFIED/LOST):
  // được giao → ASSIGNED; có dòng CSKH → CSKH; phân loại Tiềm năng → QUALIFIED;
  // TVBH SUCCESS → TVBH.
  {
    const effOutcome = patch.sales_outcome !== undefined ? patch.sales_outcome : lead.sales_outcome;
    const effClass = patch.customer_classification !== undefined ? patch.customer_classification : lead.customer_classification;
    const effAssignee = patch.assigned_user_id !== undefined ? patch.assigned_user_id : lead.assigned_user_id;
    const leadCd = parseCustomData(lead.custom_data);
    const effCskh = patch.cskh_history !== undefined ? patch.cskh_history : leadCd.cskh_history;
    let candidate = null;
    if (effAssignee) candidate = 'ASSIGNED';
    if (Array.isArray(effCskh) && effCskh.length > 0) candidate = 'CSKH';
    if (normalizeClassification(effClass) === 'TIEM_NANG') candidate = 'QUALIFIED';
    if (effOutcome === 'SUCCESS') candidate = 'TVBH';
    const cur = lead.stage || 'NEW';
    if (candidate && (LEAD_STAGE_RANKS[candidate] ?? 0) > (LEAD_STAGE_RANKS[cur] ?? 0)
      && cur !== 'UNQUALIFIED' && cur !== 'LOST') {
      patch.stage = candidate;
    }
  }

  const fixedCols = ['full_name', 'phone', 'email', 'address', 'province', 'ward',
    'province_code', 'region', 'customer_type', 'source', 'note',
    'customer_classification', 'sales_outcome', 'stage',
    'assigned_user_id', 'assigned_department', 'assigned_at'];
  const sets = [];
  const params = [];
  fixedCols.forEach((c) => {
    if (patch[c] !== undefined) {
      sets.push(`\`${c}\` = ?`);
      params.push(typeof patch[c] === 'string' ? patch[c].trim() || null : patch[c]);
    }
  });

  const jsonKeys = ['cskh_history', 'cskh_note', 'tvbh_history', 'tvbh_note'];
  const hasJson = jsonKeys.some((k) => patch[k] !== undefined);
  let customData = {};
  if (hasJson) {
    const [rows] = await conn.query('SELECT custom_data FROM leads WHERE id = ?', [id]);
    customData = parseCustomData(rows[0] && rows[0].custom_data);
    jsonKeys.forEach((k) => { if (patch[k] !== undefined) customData[k] = patch[k]; });
    sets.push('`custom_data` = ?');
    params.push(JSON.stringify(customData));
  }

  if (sets.length > 0) {
    params.push(id);
    await conn.query(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`, params);
  }
  await consultation.afterUpdate(conn, lead, patch);

  const journeyActivityService = require('./journeyActivityService');
  const after = await getLeadRow(id, conn);
  const changed = {};
  ['full_name', 'phone', 'email', 'address', 'province', 'ward', 'customer_type',
    'source', 'note', 'customer_classification', 'sales_outcome', 'consultation_status'].forEach((k) => {
    if ((patch[k] !== undefined || k === 'consultation_status') && String(after[k] ?? '') !== String(lead[k] ?? '')) {
      changed[k] = { from: lead[k] ?? null, to: after[k] ?? null };
    }
  });

  const beforeCd = parseCustomData(lead.custom_data);
  const afterCd = parseCustomData(after.custom_data);
  const careKeys = ['cskh_history', 'tvbh_history'];
  const addedCare = careKeys.find((key) => (afterCd[key] || []).length > (beforeCd[key] || []).length);
  if (lead.external_crm_id && (addedCare || lead.sales_outcome !== after.sales_outcome)) {
    const history = afterCd[addedCare || 'tvbh_history'] || [];
    const latest = history[history.length - 1] || {};
    const mapping = require('../../../integrations/crm/crmStatusMapping');
    await require('../../crm/services/crmOutboundService').enqueue({
      eventId: `eg_${lead.id}_care_${require('crypto').randomUUID()}`,
      eventType: 'lead.care', leadId: lead.id, crmLeadId: lead.external_crm_id, conn,
      payload: {
        leadId: lead.external_crm_id,
        channel: mapping.mapCareValue('channel', latest.channel),
        contact: mapping.mapCareValue('contact', latest.contact || latest.tinh_trang),
        classify: mapping.mapCareValue('classify', latest.classify || after.customer_classification),
        saleResult: mapping.mapCareValue('saleResult', latest.saleResult || after.sales_outcome),
        reason: latest.reason || latest.ly_do || (after.sales_outcome === 'FAILED' ? latest.ghi_chu || afterCd.tvbh_note || '' : ''),
        note: latest.note || latest.ghi_chu || '',
        staff: user.full_name || '', ref: `EG-${lead.id}`
      }
    });
  }
  ['cskh_history', 'cskh_note', 'tvbh_history', 'tvbh_note'].forEach((k) => {
    const b = beforeCd[k] ?? null;
    const a = afterCd[k] ?? null;
    if (JSON.stringify(b) !== JSON.stringify(a)) {
      changed[k] = { from: b, to: a };
    }
  });

  const assigneeChanged = patch.assigned_user_id !== undefined &&
    Number(patch.assigned_user_id || 0) !== Number(lead.assigned_user_id || 0);
  if (assigneeChanged) {
    await conn.query(
      'UPDATE lead_assignments SET ended_at = NOW() WHERE lead_id = ? AND ended_at IS NULL',
      [id]
    );
    if (after.assigned_user_id) {
      const actorRank = leadAccess.assignmentRank(await leadAccess.getContext(user, conn));
      await conn.query(
        `INSERT INTO lead_assignments
           (lead_id, assignee_user_id, assigned_department, assignment_type, assigned_by, assigned_by_rank, assignee_rank)
         VALUES (?, ?, ?, 'manual', ?, ?, 'GDKV')`,
        [id, after.assigned_user_id, after.assigned_department, user.id, actorRank]
      );
    }
    await journeyActivityService.log({
      journey_id: lead.journey_id,
      entity_type: 'lead',
      entity_id: id,
      action: 'assigned',
      stage_before: lead.stage,
      stage_after: after.stage,
      actor_id: user.id,
      actor_role: user.role,
      source: opts.source || 'admin',
      ip: opts.ip || null,
    }, conn);
  }

  if (String(lead.customer_classification || '') !== String(after.customer_classification || '')) {
    await journeyActivityService.log({
      journey_id: lead.journey_id,
      entity_type: 'lead',
      entity_id: id,
      action: 'classification_changed',
      changed_fields: { customer_classification: { from: lead.customer_classification, to: after.customer_classification } },
      actor_id: user.id,
      actor_role: user.role,
      source: opts.source || 'admin',
      ip: opts.ip || null,
    }, conn);
  }

  if (Object.keys(changed).length > 0) {
    const stageChanged = String(lead.stage || '') !== String(after.stage || '');
    await journeyActivityService.log({
      journey_id: lead.journey_id,
      entity_type: 'lead',
      entity_id: id,
      action: stageChanged ? 'stage_changed' : 'lead_updated',
      stage_before: stageChanged ? lead.stage : undefined,
      stage_after: stageChanged ? after.stage : undefined,
      changed_fields: changed,
      actor_id: user.id,
      actor_role: user.role,
      source: opts.source || 'admin',
      ip: opts.ip || null,
    }, conn);
  }
  const journeySyncService = require('./journeySyncService');
  await journeySyncService.recomputeStage(lead.journey_id, conn);
  return after;
};

exports.deleteLead = async (id, user) => {
  if (!canManageAllLeads(user)) throw Object.assign(new Error('Không có quyền xóa khách hàng'), { statusCode: 403 });
  const lead = await getLeadRow(id);
  if (!lead) {
    const err = new Error('Không tìm thấy Lead');
    err.statusCode = 404;
    throw err;
  }
  if (!(await canAccessLead(lead, user))) {
    const err = new Error('Không có quyền xóa Lead này');
    err.statusCode = 403;
    throw err;
  }
  const [[{ c }]] = await pool.query(
    'SELECT COUNT(*) AS c FROM station_proposals WHERE journey_id = ?',
    [lead.journey_id]
  );
  if (c > 0) {
    const err = new Error(`Lead đã có ${c} đề xuất liên kết, không thể xóa`);
    err.statusCode = 409;
    throw err;
  }
  await pool.query('DELETE FROM business_journeys WHERE id = ?', [lead.journey_id]);
  return { id: Number(id) };
};

exports.bulkDeleteLeads = async (ids, user) => {
  if (!canManageAllLeads(user)) throw Object.assign(new Error('Không có quyền xóa khách hàng'), { statusCode: 403 });
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (list.length === 0) {
    const err = new Error('Danh sách id không hợp lệ');
    err.statusCode = 400;
    throw err;
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const results = [];
    for (const lid of list) {
      const [rows] = await conn.query(
        `SELECT l.*, j.journey_code FROM leads l
           JOIN business_journeys j ON j.id = l.journey_id
          WHERE l.id = ? LIMIT 1`,
        [lid]
      );
      const lead = rows[0];
      if (!lead) {
        const err = new Error(`Lead #${lid} không tồn tại`);
        err.statusCode = 404;
        throw err;
      }
      if (!(await canAccessLead(lead, user))) {
        const err = new Error(`Không có quyền xóa Lead #${lid}`);
        err.statusCode = 403;
        throw err;
      }
      const [[{ c }]] = await conn.query(
        'SELECT COUNT(*) AS c FROM station_proposals WHERE journey_id = ?',
        [lead.journey_id]
      );
      if (c > 0) {
        const err = new Error(`Lead #${lid} đã có ${c} đề xuất liên kết, không thể xóa`);
        err.statusCode = 409;
        throw err;
      }
      await conn.query('DELETE FROM business_journeys WHERE id = ?', [lead.journey_id]);
      results.push({ id: lid });
    }
    await conn.commit();
    return results;
  } catch (err) {
    try { await conn.rollback(); } catch { /* silent */ }
    throw err;
  } finally {
    conn.release();
  }
};

exports.getLeadDetail = async (id, user = null) => {
  const row = await getLeadRow(id);
  if (!row) return null;
  const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('leads');
  const merged = dynamicUtils.mergeData(row, fieldDefs);
  let out = merged;
  try { out = await dynamicUtils.enrichUserFields(merged, fieldDefs); } catch { out = merged; }
  if (user) {
    try {
      const sectionPermService = require('../../../services/sectionPermService');
      out = await sectionPermService.stripLeadView(out, user);
    } catch { /* silent */ }
  }
  out.consultation_timing = await consultation.getTiming(row);
  if (user) out.permissions = await leadAccess.permissions(row, user);
  out.has_proposal = await require('./leadProposalRequirement').hasProposal(row, pool);
  out.edit_version = require('./leadProposalRequirement').editVersion(row);
  return out;
};

exports.getJourneyProposals = async (journeyId) => {
  const [rows] = await pool.query(
    `SELECT p.id, p.status, p.station_id, p.created_at,
        JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.ma_de_xuat')) AS ma_de_xuat,
        s.id AS station_id_resolved, s.name AS station_name, s.status AS station_status,
        JSON_UNQUOTE(JSON_EXTRACT(s.custom_data, '$.ma_tram')) AS station_code
       FROM station_proposals p
       LEFT JOIN stations s ON s.id = p.station_id
      WHERE p.journey_id = ?
      ORDER BY p.created_at ASC, p.id ASC`,
    [journeyId]
  );
  return rows;
};

exports.getLeadById = getLeadRow;
exports.applyLeadUpdate = applyLeadUpdate;
exports.notifyLeadUpdate = notifyLeadUpdate;
exports.canAccessLead = canAccessLead;
exports.buildScope = buildScope;
exports.lookupProvince = lookupProvince;
exports.checkWard = checkWard;
exports.normalizeClassification = normalizeClassification;
exports.isAssignableClassification = isAssignableClassification;
exports.ASSIGNABLE_CLASSIFICATIONS = ASSIGNABLE_CLASSIFICATIONS;
exports.normalizeQueryValue = normalizeQueryValue;
exports.applyLeadListFilters = applyLeadListFilters;
exports.checkFieldOptionValue = checkFieldOptionValue;
exports.getRoutingDepartment = getRoutingDepartment;
exports.LEAD_STAGE_RANKS = LEAD_STAGE_RANKS;
