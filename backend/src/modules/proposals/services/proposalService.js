const pool = require('../../../utils/db');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const dynamicEngineService = require('../../dynamic-data/services/dynamicEngineService');
const dataListService = require('../../dynamic-data/services/dataListService');
const addressEnrichment = require('../../maps/services/addressEnrichment');
const proximityService = require('../../maps/services/proximityService');
const fileService = require('../../../services/fileService');

exports.getAllProposals = async (includeCommitted = false, includeOnDetails = false) => {
  const [proposals] = await pool.query(
    `SELECT p.id, p.latitude, p.longitude, p.address, p.status, p.owner_name, p.owner_phone,
            p.created_at, p.approved_at, p.user_id, u.parent_id AS owner_parent_id,
            u.role AS owner_role, u.full_name AS user_name, u.phone AS user_phone,
            gdkv.full_name AS gdkv_name, gdkv.phone AS gdkv_phone, JSON_UNQUOTE(JSON_EXTRACT(gdkv.custom_data, '$.chuc_vu')) AS gdkv_chuc_vu,
            ptr.full_name AS phu_trach_name, ptr.phone AS phu_trach_phone, JSON_UNQUOTE(JSON_EXTRACT(ptr.custom_data, '$.chuc_vu')) AS ptr_chuc_vu,
            CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nguoi_phu_trach.id')) AS UNSIGNED) AS nguoi_phu_trach_id,
            CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED) AS sales_quan_ly_id,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.mo_hinh_dau_tu')) AS mo_hinh_dau_tu,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.loai_uu_tien')) AS loai_uu_tien,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.ma_de_xuat')) AS ma_de_xuat,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.loai_tru')) AS loai_tru,
            JSON_EXTRACT(p.custom_data, '$.tdt_tru') AS tdt_tru,
            JSON_EXTRACT(p.custom_data, '$.loai_tru_nq') AS loai_tru_nq,
            JSON_EXTRACT(p.custom_data, '$.loai_tru_lk') AS loai_tru_lk,
            ${includeCommitted ? 'p.chot_so_luong_tru,' : ''}
            COALESCE(cs.contract_signed_date, cs.contract_effective_date) AS contract_date
            ${includeOnDetails ? ', cs.status AS on_workflow_status, cs.contract_status AS on_contract_status' : ''}
      FROM station_proposals p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN users gdkv ON gdkv.id = CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED)
       LEFT JOIN users ptr ON ptr.id = CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nguoi_phu_trach.id')) AS UNSIGNED)
       LEFT JOIN charging_stations cs ON cs.proposal_id = p.id
       WHERE NOT (p.status IN ('CONTRACT_SIGNED', 'DEPLOYING', 'ACTIVE') AND p.station_id IS NOT NULL)
       ORDER BY p.created_at DESC
       LIMIT 20000`
  );
  return includeOnDetails ? require('../../charging-stations/services/mapWorkflowStatusTimeService').attachMapStatusTimes(proposals) : proposals;
};

exports.getProposalById = async (id, includeCommitted = false, includeOnDetails = false) => {
  const [proposals] = await pool.query(
    `SELECT p.id, p.latitude, p.longitude, p.address, p.status, p.owner_name, p.owner_phone,
            p.created_at, p.approved_at, p.user_id, u.parent_id AS owner_parent_id,
            u.role AS owner_role, u.full_name AS user_name, u.phone AS user_phone,
            gdkv.full_name AS gdkv_name, gdkv.phone AS gdkv_phone, JSON_UNQUOTE(JSON_EXTRACT(gdkv.custom_data, '$.chuc_vu')) AS gdkv_chuc_vu,
            ptr.full_name AS phu_trach_name, ptr.phone AS phu_trach_phone, JSON_UNQUOTE(JSON_EXTRACT(ptr.custom_data, '$.chuc_vu')) AS ptr_chuc_vu,
            CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nguoi_phu_trach.id')) AS UNSIGNED) AS nguoi_phu_trach_id,
            CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED) AS sales_quan_ly_id,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.mo_hinh_dau_tu')) AS mo_hinh_dau_tu,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.loai_uu_tien')) AS loai_uu_tien,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.ma_de_xuat')) AS ma_de_xuat,
            JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.loai_tru')) AS loai_tru,
            JSON_EXTRACT(p.custom_data, '$.tdt_tru') AS tdt_tru,
            JSON_EXTRACT(p.custom_data, '$.loai_tru_nq') AS loai_tru_nq,
            JSON_EXTRACT(p.custom_data, '$.loai_tru_lk') AS loai_tru_lk,
            ${includeCommitted ? 'p.chot_so_luong_tru,' : ''}
            COALESCE(cs.contract_signed_date, cs.contract_effective_date) AS contract_date
            ${includeOnDetails ? ', cs.status AS on_workflow_status, cs.contract_status AS on_contract_status' : ''}
      FROM station_proposals p
      LEFT JOIN users u ON p.user_id = u.id
      LEFT JOIN users gdkv ON gdkv.id = CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.sales_quan_ly.id')) AS UNSIGNED)
      LEFT JOIN users ptr ON ptr.id = CAST(JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.nguoi_phu_trach.id')) AS UNSIGNED)
      LEFT JOIN charging_stations cs ON cs.proposal_id = p.id
      WHERE p.id = ?`,
    [id]
  );
  if (proposals.length === 0) return null;
  if (!includeOnDetails) return proposals[0];
  const [proposal] = await require('../../charging-stations/services/mapWorkflowStatusTimeService').attachMapStatusTimes(proposals);
  return proposal;
};

exports.getProposalFullById = async (id) => {
  const [proposals] = await pool.query(
    `SELECT p.*, u.full_name as user_name
     FROM station_proposals p
     LEFT JOIN users u ON p.user_id = u.id
     WHERE p.id = ?`,
    [id]
  );
  if (proposals.length === 0) return null;
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const merged = dynamicUtils.mergeData(proposals[0], fieldDefs);
  return dynamicUtils.enrichUserFields(merged, fieldDefs);
};

const resolveInitialStatus = async (formId) => {
  return 'PENDING';
};

exports.createProposal = async (userId, data, opts = {}) => {
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const { fixedData, dynamicData } = dynamicUtils.splitData('station_proposals', data, fieldDefs);
  fixedData.owner_phone = validateProposalPhone(fixedData.owner_phone);
  await addressEnrichment.enrichDynamicData({ dynamicData, fixedData }).catch(() => {});
  await dataListService.applyDiaGioi(dynamicData);
  await dynamicUtils.applyAutoUserFields(dynamicData, fieldDefs, userId);
  await dynamicUtils.resolveTablePrices({ ...fixedData, ...dynamicData }, dynamicData, fieldDefs).catch(() => {});

  const customDataObj = { ...dynamicData };
  const customData = Object.keys(customDataObj).length > 0 ? JSON.stringify(customDataObj) : null;

  let initialStatus = opts.initialStatus || await resolveInitialStatus(opts.formId);
  const provinceForZone = String(fixedData.province ?? dynamicData.province ?? '').trim();
  const radiusForZone = proximityService.getMinProposalDistanceM(provinceForZone);
  if (!opts.skipNearbyCheck) {
    const nearbyForZone = await proximityService.checkNearby(Number(fixedData.latitude), Number(fixedData.longitude), radiusForZone);
    if (nearbyForZone.is_duplicate) {
      const zoneErr = new Error(`Vị trí này nằm trong vùng không thể tạo đề xuất (cách ${nearbyForZone.nearest.distance_m}m < ${radiusForZone}m). Vui lòng chọn vị trí khác.`);
      zoneErr.statusCode = 400;
      throw zoneErr;
    }
  }
  const conn = opts.connection || await pool.getConnection();
  let recordId;
  let postResults = {};
  try {
    if (!opts.connection) await conn.beginTransaction();
    const deadlines = await require('./proposalLifecycle').getDeadlineDates(initialStatus, conn);

    const [result] = await conn.query(
      `INSERT INTO station_proposals (status, user_id, tracking_code, latitude, longitude, owner_name, owner_phone, address, area, land_type, description, custom_data, note, chot_so_luong_tru, supplement_deadline_at, transition_deadline_at, countdown_calendar_id)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [initialStatus, userId, fixedData.latitude, fixedData.longitude, fixedData.owner_name || '', fixedData.owner_phone || '', fixedData.address || '', fixedData.area || '', fixedData.land_type || '', fixedData.description || '', customData, fixedData.note ?? null, dynamicUtils.toJsonParam(fixedData.chot_so_luong_tru), deadlines.supplement, deadlines.transition, deadlines.calendarId]
    );

    recordId = result.insertId;

    postResults = await dynamicEngineService.computePostFormulas('station_proposals', recordId, dynamicData, userId, null, { connection: conn });
    const updatedDynamic = { ...customDataObj, ...postResults };
    const trackingCode = postResults.ma_de_xuat || null;
    try {
      await fileService.renameProposalFiles({
        dynamicData: updatedDynamic,
        fieldDefs,
        maDeXuat: postResults.ma_de_xuat || customDataObj.ma_de_xuat || `DX${recordId}`,
        connection: conn
      });
    } catch { /* silent: khong chan tao de xuat vi rename */ }
    await conn.query('UPDATE station_proposals SET custom_data = ?, tracking_code = ? WHERE id = ?', [JSON.stringify(updatedDynamic), trackingCode, recordId]);

    if (!opts.connection) await conn.commit();
  } catch (err) {
    if (!opts.connection) {
      try { await conn.rollback(); } catch { /* silent */ }
    }
    throw err;
  } finally {
    if (!opts.connection) conn.release();
  }

  if (opts.connection) return { id: recordId, initialStatus, postResults };
  return exports.finishProposalCreation(recordId, userId, initialStatus, postResults, opts);
};

exports.finishProposalCreation = async (recordId, userId, initialStatus, postResults = {}, opts = {}) => {
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const [proposal] = await pool.query(
    `SELECT p.*, u.full_name as user_name
     FROM station_proposals p
     LEFT JOIN users u ON p.user_id = u.id
     WHERE p.id = ?`,
    [recordId]
  );

  const finalData = dynamicUtils.mergeData(proposal[0], fieldDefs);
  if (Object.keys(postResults).length > 0) {
    Object.assign(finalData, postResults);
  }
  try {
    const proposalLifecycle = require('./proposalLifecycle');
    await proposalLifecycle.logActivity({
      proposalId: recordId, action: 'created',
      fromStatus: null, toStatus: initialStatus,
      actorId: userId || null, actorRole: opts.actorRole || null,
      source: 'user', manualOverride: false, ip: opts.ip || null
    });
  } catch { /* silent: khong chan tao de xuat vi log */ }

  try {
    const notificationService = require('../../notifications/services/notificationService');
    const [ownerRows] = await pool.query('SELECT parent_id FROM users WHERE id = ? LIMIT 1', [userId]);
    const parentId = ownerRows.length > 0 ? ownerRows[0].parent_id : null;
    if (parentId) {
      const code = notificationService.proposalCode(finalData.custom_data, recordId);
      const actorName = await notificationService.getUserName(userId);
      await notificationService.create({
        userId: parentId,
        type: initialStatus,
        title: 'Đề xuất mới được tạo',
        message: notificationService.statusMessage({ code, actorName, status: initialStatus, actionLabel: 'Người tạo' }),
        entityType: 'station_proposals',
        entityId: recordId,
        createdBy: userId
      });
    }
  } catch { /* silent */ }

  if (initialStatus === 'GRADING') {
    try {
      const gradingService = require('./proposalGradingService');
      await gradingService.syncNoteForProposal(recordId);
    } catch { /* silent: khong chan tao de xuat vi thong bao/ghi chu */ }
  }

  try {
    const proposalLifecycle = require('./proposalLifecycle');
    finalData.autoInfoCompleted = await proposalLifecycle.maybeAutoConfirmInfo(recordId, {
      actorId: opts.actorId || userId, actorRole: opts.actorRole || null,
      purpose: 'create', formId: null, ip: opts.ip || null, entryFlow: opts.entryFlow === true
    });
  } catch { finalData.autoInfoCompleted = null; }

  const [currentRows] = await pool.query('SELECT status FROM station_proposals WHERE id = ?', [recordId]);
  if (currentRows.length > 0) finalData.status = currentRows[0].status;
  if (finalData.status !== 'GRADING' || finalData.autoInfoCompleted?.movedTo !== 'GRADING') {
    try {
      await require('./proposalLifecycle').notifyStepReceivers(recordId, finalData.status, {
        actorId: opts.actorId || userId,
        includeOwner: true
      });
    } catch (error) {
      console.error(`[ProposalNotifications] Failed to notify initial task for proposal ${recordId}:`, error);
    }
  }

  return finalData;
};

const normalizePhone = (phone) => String(phone || '').replace(/[^\d]/g, '');

const validateProposalPhone = (phone) => {
  const digits = normalizePhone(phone);
  if (!/^\d{10,11}$/.test(digits)) {
    const err = new Error('Số điện thoại liên hệ phải có 10 hoặc 11 chữ số');
    err.statusCode = 400;
    throw err;
  }
  return digits;
};

const verifyCaptcha = async (token, ip) => {
  if (process.env.CAPTCHA_ENABLED === 'false') return true;
  const secret = process.env.TURNSTILE_SECRET_KEY || '';
  if (!token || !secret) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, remoteip: ip || undefined })
    });
    const data = await res.json();
    return data.success === true;
  } catch {
    return false;
  }
};

const maskPhone = (phone) => {
  const digits = normalizePhone(phone);
  if (digits.length < 6) return '***';
  return digits.slice(0, 2) + '***' + digits.slice(-4);
};

exports.createGuestProposal = async (data, ip) => {
  if (data && data.website) {
    const err = new Error('Dữ liệu không hợp lệ');
    err.statusCode = 400;
    throw err;
  }

  const captchaOk = await verifyCaptcha(data ? data.captcha_token : null, ip);
  if (!captchaOk) {
    const err = new Error('Xác thực captcha thất bại');
    err.statusCode = 400;
    throw err;
  }

  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const { fixedData, dynamicData } = dynamicUtils.splitData('station_proposals', data, fieldDefs);

  const phone = validateProposalPhone(fixedData.owner_phone);

  if (fixedData.description && String(fixedData.description).length > 2000) {
    const err = new Error('Mô tả tối đa 2000 ký tự');
    err.statusCode = 400;
    throw err;
  }

  const lat = Number(fixedData.latitude);
  const lng = Number(fixedData.longitude);
  if (isNaN(lat) || lat < -90 || lat > 90 || isNaN(lng) || lng < -180 || lng > 180) {
    const err = new Error('Tọa độ không hợp lệ');
    err.statusCode = 400;
    throw err;
  }
  const warnings = [];

  if (phone) {
    const [samePhone] = await pool.query(
      "SELECT id, latitude, longitude FROM station_proposals WHERE owner_phone = ? AND status NOT IN ('REJECTED', 'CANCELLED')",
      [phone]
    );
    for (const row of samePhone) {
      const d = proximityService.haversineM(lat, lng, Number(row.latitude), Number(row.longitude));
      if (d < 1000) {
        warnings.push('Số điện thoại này đã gửi đề xuất gần vị trí này (trong 1000m)');
        break;
      }
    }
  }

  await addressEnrichment.enrichDynamicData({ dynamicData, fixedData }).catch(() => {});
  await dataListService.applyDiaGioi(dynamicData);
  const zoneRadiusM = proximityService.getMinProposalDistanceM(String(fixedData.province ?? dynamicData.province ?? '').trim());
  const zoneNearby = await proximityService.checkNearby(lat, lng, zoneRadiusM);
  if (zoneNearby.is_duplicate) {
    const n = zoneNearby.nearest;
    const zoneErr = new Error(`Vị trí này nằm trong vùng không thể tạo đề xuất (cách ${n.distance_m}m < ${zoneRadiusM}m). Vui lòng chọn vị trí khác.`);
    zoneErr.statusCode = 400;
    throw zoneErr;
  }
  await dynamicUtils.resolveTablePrices({ ...fixedData, ...dynamicData }, dynamicData, fieldDefs).catch(() => {});

  const fileKeys = fieldDefs.filter(f => f.type === 'file' && f.source_type === 'json').map(f => f.key);
  const fileIds = [];
  fileKeys.forEach(k => {
    const v = dynamicData[k];
    const arr = Array.isArray(v) ? v : (v ? [v] : []);
    arr.forEach(f => { if (f && f.id) fileIds.push(f.id); });
  });
  if (fileIds.length > 5) {
    const err = new Error('Tối đa 5 file cho mỗi đề xuất');
    err.statusCode = 400;
    throw err;
  }
  if (fileIds.length > 0) {
    const [files] = await pool.query(
      `SELECT id, uploaded_by, submitter_ip FROM files WHERE id IN (${fileIds.map(() => '?').join(',')}) AND status = 'active'`,
      fileIds
    );
    if (files.length !== fileIds.length) {
      const err = new Error('File đính kèm không hợp lệ');
      err.statusCode = 400;
      throw err;
    }
    for (const f of files) {
      if (f.uploaded_by !== null || (f.submitter_ip && ip && f.submitter_ip !== ip)) {
        const err = new Error('File đính kèm không hợp lệ');
        err.statusCode = 400;
        throw err;
      }
    }
    const [used] = await pool.query('SELECT custom_data FROM station_proposals');
    const usedIds = new Set();
    used.forEach(r => {
      try {
        const cd = typeof r.custom_data === 'string' ? JSON.parse(r.custom_data) : (r.custom_data || {});
        fileKeys.forEach(k => {
          const v = cd[k];
          const arr = Array.isArray(v) ? v : (v ? [v] : []);
          arr.forEach(f => { if (f && f.id) usedIds.add(f.id); });
        });
      } catch { /* silent */ }
    });
    const [usedStations] = await pool.query('SELECT custom_data FROM stations');
    usedStations.forEach(r => {
      try {
        const cd = typeof r.custom_data === 'string' ? JSON.parse(r.custom_data) : (r.custom_data || {});
        Object.values(cd).forEach(v => {
          const arr = Array.isArray(v) ? v : (v ? [v] : []);
          arr.forEach(f => { if (f && f.id) usedIds.add(f.id); });
        });
      } catch { /* silent */ }
    });
    if (fileIds.some(id => usedIds.has(id))) {
      const err = new Error('File đính kèm không hợp lệ');
      err.statusCode = 400;
      throw err;
    }
  }

  const customData = Object.keys(dynamicData).length > 0 ? JSON.stringify(dynamicData) : null;

  const conn = await pool.getConnection();
  let recordId;
  let postResults = {};
  try {
    await conn.beginTransaction();
    const deadlines = await require('./proposalLifecycle').getDeadlineDates('PENDING', conn);

    const [result] = await conn.query(
      `INSERT INTO station_proposals (status, user_id, latitude, longitude, owner_name, owner_phone, address, area, land_type, description, custom_data, submission_source, tracking_code, submitter_ip, supplement_deadline_at, transition_deadline_at, countdown_calendar_id)
       VALUES ('PENDING', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'guest', NULL, ?, ?, ?, ?)`,
      [fixedData.latitude, fixedData.longitude, fixedData.owner_name || '', phone || '', fixedData.address || '', fixedData.area || '', fixedData.land_type || '', fixedData.description || '', customData, ip || null, deadlines.supplement, deadlines.transition, deadlines.calendarId]
    );

    recordId = result.insertId;

    postResults = await dynamicEngineService.computePostFormulas('station_proposals', recordId, dynamicData, null, null, { connection: conn });
    const updatedDynamic = { ...dynamicData, ...postResults };
    const trackingCode = postResults.ma_de_xuat || null;
    try {
      await fileService.renameProposalFiles({
        dynamicData: updatedDynamic,
        fieldDefs,
        maDeXuat: postResults.ma_de_xuat || dynamicData.ma_de_xuat || `DX${recordId}`,
        connection: conn
      });
    } catch { /* silent: khong chan tao de xuat vi rename */ }
    await conn.query('UPDATE station_proposals SET custom_data = ?, tracking_code = ? WHERE id = ?', [JSON.stringify(updatedDynamic), trackingCode, recordId]);

    await conn.commit();
  } catch (err) {
    try { await conn.rollback(); } catch { /* silent */ }
    throw err;
  } finally {
    conn.release();
  }

  const [proposal] = await pool.query('SELECT * FROM station_proposals WHERE id = ?', [recordId]);
  const finalData = dynamicUtils.mergeData(proposal[0], fieldDefs);
  Object.assign(finalData, postResults);
  try {
    const proposalLifecycle = require('./proposalLifecycle');
    await proposalLifecycle.logActivity({
      proposalId: recordId, action: 'created',
      fromStatus: null, toStatus: 'PENDING',
      actorId: null, actorRole: null,
      source: 'user', manualOverride: false, ip: ip || null
    });
  } catch { /* silent: khong chan tao de xuat vi log */ }
  try {
    const proposalLifecycle = require('./proposalLifecycle');
    finalData.autoInfoCompleted = await proposalLifecycle.maybeAutoConfirmInfo(recordId, {
      actorId: null, purpose: 'create', ip: ip || null
    });
  } catch { finalData.autoInfoCompleted = null; }
  const [currentRows] = await pool.query('SELECT status FROM station_proposals WHERE id = ?', [recordId]);
  if (currentRows.length > 0) finalData.status = currentRows[0].status;
  return { proposal: finalData, warnings };
};

exports.trackByCode = async (code) => {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return null;
  const [rows] = await pool.query('SELECT * FROM station_proposals WHERE tracking_code = ?', [clean]);
  if (rows.length === 0) return null;

  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const merged = dynamicUtils.mergeData(rows[0], fieldDefs);
  merged.owner_phone = maskPhone(merged.owner_phone);
  delete merged.submitter_ip;
  return merged;
};
