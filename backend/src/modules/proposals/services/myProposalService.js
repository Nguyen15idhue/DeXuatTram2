const pool = require('../../../utils/db');
const dynamicUtils = require('../../dynamic-data/services/dynamicUtils');
const dynamicEngineService = require('../../dynamic-data/services/dynamicEngineService');
const dataListService = require('../../dynamic-data/services/dataListService');
const addressEnrichment = require('../../maps/services/addressEnrichment');
const notificationService = require('../../notifications/services/notificationService');
const { buildColumnFilterWhere } = require('../../../utils/dynamicFilter');

const MY_PROPOSAL_FIXED_COLUMNS = ['owner_name', 'owner_phone', 'latitude', 'longitude', 'address', 'area', 'land_type', 'description', 'status', 'tracking_code', 'note', 'ngay_du_kien_on'];

exports.getUserProposals = async (userId, status, search, page, limit, columnFilters, extra = {}) => {
  const offset = (page - 1) * limit;
  let where = ['p.user_id = ?'];
  let params = [userId];

  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }

  if (extra.uuTien) {
    where.push("JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.loai_uu_tien')) = ?");
    params.push(String(extra.uuTien));
  }
  const dateField = extra.dateField === 'updated_at' ? 'p.updated_at' : 'p.created_at';
  if (extra.dateFrom) { where.push(`${dateField} >= ?`); params.push(`${String(extra.dateFrom).slice(0, 10)} 00:00:00`); }
  if (extra.dateTo) { where.push(`${dateField} <= ?`); params.push(`${String(extra.dateTo).slice(0, 10)} 23:59:59`); }

  if (search) {
    const like = `%${search}%`;
    const ors = ['p.owner_name LIKE ?', 'p.address LIKE ?', 'p.tracking_code LIKE ?', 'p.ma_de_xuat_gen LIKE ?'];
    const orsParams = [like, like, like, like];
    const digits = String(search).replace(/[^0-9]/g, '');
    if (/^[0-9]{4,}$/.test(digits)) {
      ors.push('p.owner_phone LIKE ?');
      orsParams.push(`%${digits}%`);
    }
    where.push('(' + ors.join(' OR ') + ')');
    params.push(...orsParams);
  }

  if (columnFilters) {
    const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
    const { clauses, params: filterParams } = buildColumnFilterWhere({
      filters: columnFilters,
      fieldDefs,
      fixedColumns: MY_PROPOSAL_FIXED_COLUMNS,
      alias: 'p'
    });
    where.push(...clauses);
    params.push(...filterParams);
  }

  const whereClause = 'WHERE ' + where.join(' AND ');

  const [countResult] = await pool.query(`SELECT COUNT(*) as total FROM station_proposals p ${whereClause}`, params);
  const total = countResult[0].total;

  const [proposals] = await pool.query(
    `SELECT p.id, p.latitude, p.longitude, p.owner_name, p.owner_phone,
            p.address, p.area, p.land_type, p.description, p.status,
            p.reject_reason, p.custom_data, p.created_at, p.supplement_deadline_at, p.transition_deadline_at, p.info_completed_at,
            p.pending_station_code, p.note, p.chot_so_luong_tru, p.tong_gia_tri_chot,
            EXISTS (
              SELECT 1 FROM proposal_requests r
               WHERE r.proposal_id = p.id AND r.status = 'OPEN'
                 AND r.request_type IN ('SUPPLEMENT','UPDATE_INFO','LAYOUT_SUPPLEMENT','REVISE_BCDX')
                 AND r.target_user_id = p.user_id
            ) AS owner_update_request_open,
            DATE_FORMAT(p.ngay_du_kien_on, '%Y-%m-%d') AS ngay_du_kien_on
    FROM station_proposals p
    ${whereClause}
    ORDER BY p.created_at DESC
    LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const merged = proposals.map(p => dynamicUtils.mergeData(p, fieldDefs));
  const enriched = await dynamicUtils.enrichUserFieldsMany(merged, fieldDefs);

  return {
    proposals: enriched,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
};

exports.getProposalById = async (id) => {
  const [proposals] = await pool.query(
    `SELECT p.*,
            u.role AS owner_role,
            EXISTS (
              SELECT 1 FROM proposal_requests r
               WHERE r.proposal_id = p.id AND r.status = 'OPEN'
                 AND r.request_type IN ('SUPPLEMENT','UPDATE_INFO','LAYOUT_SUPPLEMENT','REVISE_BCDX')
                 AND r.target_user_id = p.user_id
            ) AS owner_update_request_open
       FROM station_proposals p
       LEFT JOIN users u ON u.id = p.user_id
      WHERE p.id = ?`,
    [id]
  );
  if (proposals.length === 0) return null;

  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const merged = dynamicUtils.mergeData(proposals[0], fieldDefs);
  return dynamicUtils.enrichUserFields(merged, fieldDefs);
};

exports.getProposalByIdAndUser = async (id, userId) => {
  const [existing] = await pool.query(
    'SELECT id, status FROM station_proposals WHERE id = ? AND user_id = ?',
    [id, userId]
  );
  return existing.length > 0 ? existing[0] : null;
};

const OWNER_EDITABLE_STATUSES = ['PENDING', 'REJECTED', 'REVIEWING', 'PRINCIPLE_APPROVED', 'GRADING', 'GDTTKD_EVALUATING', 'INFOR_WAITING', 'PROPOSAL_REPORT_UPDATING', 'PROPOSAL_REPORT_RE_CREATING'];

const assertOwnerEditable = async (proposalId, status, actorRole) => {
  if (actorRole === 'SUPER_ADMIN') return;
  if (OWNER_EDITABLE_STATUSES.includes(status)) return;
  if (await require('./proposalRequestService').hasOpenOwnerUpdateRequest(proposalId)) return;
  const proposalLifecycle = require('./proposalLifecycle');
  const step = proposalLifecycle.STATUS_STEP_LABELS[status];
  const where = step ? `Đề xuất đang ở khâu ${step}` : `Đề xuất đang ở trạng thái ${status}`;
  throw Object.assign(
    new Error(`${where}, bạn chưa thể chỉnh sửa. Chỉ được cập nhật khi phòng ban phụ trách yêu cầu bổ sung thông tin.`),
    { statusCode: 403 }
  );
};

const notifyBackOfficeOfOwnerUpdate = async (id, ownerId, actorId, customData) => {
  const notificationService = require('../../notifications/services/notificationService');
  const stepRecipients = require('./proposalStepRecipients');
  const ids = await stepRecipients.resolveStepRecipients('PROPOSAL_REPORT_REVIEWING', { id, user_id: ownerId, custom_data: customData });
  const code = notificationService.proposalCode(customData, id);
  const actorName = (await notificationService.getUserName(actorId)) || 'Người cập nhật';
  const message = notificationService.statusMessage({ code, actorName, status: 'PROPOSAL_REPORT_REVIEWING', actionLabel: 'Người cập nhật' });
  for (const uid of ids) {
    if (Number(uid) === Number(actorId)) continue;
    try {
      await notificationService.create({
        userId: uid,
        type: 'PROPOSAL_UPDATED',
        title: 'Người đề xuất đã cập nhật thông tin đề xuất',
        message,
        entityType: 'station_proposals',
        entityId: id,
        createdBy: actorId
      });
    } catch { /* silent */ }
  }
};

exports.updateProposal = async (id, userId, data, opts = {}) => {
  const detailEditConcurrency = require('./proposalDetailEditConcurrency');
  const guardDetailEdit = detailEditConcurrency.enabled();
  const actorId = Number(opts.actorId) || Number(userId);
  const [st] = await pool.query('SELECT status FROM station_proposals WHERE id = ? AND user_id = ?', [id, userId]);
  if (st.length === 0) {
    throw Object.assign(new Error('Không tìm thấy đề xuất'), { statusCode: 404 });
  }
  let requestScopedUpdate = false;
  if (opts.deferRequestCompletion && opts.requestId && opts.requestType) {
    const proposalRequestService = require('./proposalRequestService');
    const request = await proposalRequestService.getRequestById(opts.requestId);
    requestScopedUpdate = !!request
      && Number(request.proposal_id) === Number(id)
      && Number(request.owner_id) === Number(userId)
      && request.request_type === opts.requestType
      && request.status === 'OPEN'
      && await proposalRequestService.canUpdateProposalForRequest(
        { id: actorId, role: opts.actorRole },
        request
      );
  }
  if (!requestScopedUpdate) await assertOwnerEditable(id, st[0].status, opts.actorRole);
  const fieldDefs = await dynamicUtils.getFieldDefinitionsByEntity('station_proposals');
  const { fixedData, dynamicData } = dynamicUtils.splitData('station_proposals', data, fieldDefs);
  await addressEnrichment.enrichDynamicData({ dynamicData, fixedData }).catch(() => {});
  if (dynamicData.province !== undefined && dynamicData.province !== null && String(dynamicData.province).trim() !== '') {
    await dataListService.applyDiaGioi(dynamicData);
  }

  const postKeys = new Set(fieldDefs.filter(f => {
    if (f.type !== 'formula' || !f.formula_config) return false;
    try {
      const fc = typeof f.formula_config === 'string' ? JSON.parse(f.formula_config) : f.formula_config;
      return fc.compute_mode === 'post';
    } catch { return false; }
  }).map(f => f.key));
  Object.keys(dynamicData).forEach(k => { if (postKeys.has(k)) delete dynamicData[k]; });
  const [existing] = await pool.query(`SELECT latitude, longitude, custom_data, status, reviewed_by, owner_name, owner_phone, address, area, land_type, description, note, chot_so_luong_tru${detailEditConcurrency.versionColumn(guardDetailEdit)} FROM station_proposals WHERE id = ? AND user_id = ?`, [id, userId]);
  if (!existing.length || existing[0].status !== st[0].status) {
    throw Object.assign(new Error('Trạng thái đề xuất vừa thay đổi; hãy tải lại trước khi lưu'), { statusCode: 409 });
  }
  const current = existing.length > 0 && existing[0].custom_data
    ? (typeof existing[0].custom_data === 'string' ? JSON.parse(existing[0].custom_data) : existing[0].custom_data)
    : {};
  await dynamicUtils.applyAutoUserFields(dynamicData, fieldDefs, userId, null, current);
  await dynamicUtils.resolveTablePrices({ ...fixedData, ...dynamicData }, dynamicData, fieldDefs).catch(() => {});
  const mergedDynamic = { ...current, ...dynamicData };

  const wasRejected = existing.length > 0 && existing[0].status === 'REJECTED';
  const wasWaitingInfo = existing.length > 0 && existing[0].status === 'INFOR_WAITING';
  const nextStatus = wasRejected
    ? 'PENDING'
    : (wasWaitingInfo ? 'DESIGNING' : (existing.length > 0 ? existing[0].status : 'PENDING'));
  const reviewerId = existing.length > 0 ? existing[0].reviewed_by : null;

  let resetDeadlines = null;
  if (wasRejected) {
    resetDeadlines = await require('./proposalLifecycle').getDeadlineDates('PENDING');
  }

  const prevRow = existing.length > 0 ? existing[0] : {};
  const nextLat = fixedData.latitude !== undefined ? fixedData.latitude : prevRow.latitude;
  const nextLng = fixedData.longitude !== undefined ? fixedData.longitude : prevRow.longitude;
  const nextNote = fixedData.note !== undefined ? fixedData.note : prevRow.note;
  const submittedPoleRows = fixedData.chot_so_luong_tru;
  const nextPole = submittedPoleRows === undefined
    || (Array.isArray(submittedPoleRows) && submittedPoleRows.length === 0)
    ? prevRow.chot_so_luong_tru
    : submittedPoleRows;
  const CODE_DRIVERS = ['mo_hinh_dau_tu', 'ma_tinh', 'province'];
  const driversChanged = CODE_DRIVERS.some(k => dynamicData[k] !== undefined && String(dynamicData[k] ?? '') !== String(current[k] ?? ''));
  const codeValid = typeof current.ma_de_xuat === 'string' && /^[A-Z0-9_]+_\d{4}$/.test(current.ma_de_xuat);
  const exclude = (driversChanged || !codeValid) ? [] : ['ma_de_xuat'];
  const postResults = await dynamicEngineService.computePostFormulas('station_proposals', id, mergedDynamic, userId, null, { excludeKeys: exclude });
  const finalDynamic = { ...mergedDynamic, ...postResults };
  const connection = await pool.getConnection();
  let customData;
  try {
    await connection.beginTransaction();
    await detailEditConcurrency.assertUnchanged(connection, id, existing[0].detail_edit_version, guardDetailEdit);
    await require('../../../services/fileService').renameProposalFiles({
      dynamicData: finalDynamic, fieldDefs,
      maDeXuat: finalDynamic.ma_de_xuat || current.ma_de_xuat || `DX${id}`, connection
    });
    customData = Object.keys(finalDynamic).length ? JSON.stringify(finalDynamic) : null;
    const [updateResult] = await connection.query(
      `UPDATE station_proposals
     SET latitude = ?, longitude = ?, owner_name = ?, owner_phone = ?, address = ?, area = ?, land_type = ?, description = ?, note = ?, chot_so_luong_tru = ?, custom_data = ?, status = ?, updated_at = NOW()
     , tracking_code = COALESCE(?, tracking_code)
     ${resetDeadlines ? ', supplement_deadline_at = ?, transition_deadline_at = ?, countdown_calendar_id = ?, info_completed_at = NULL' : ''}
     WHERE id = ? AND user_id = ? AND status = ?`,
      resetDeadlines
        ? [nextLat, nextLng, fixedData.owner_name, fixedData.owner_phone, fixedData.address || '', fixedData.area || '', fixedData.land_type || '', fixedData.description || '', nextNote ?? null, dynamicUtils.toJsonParam(nextPole), customData, nextStatus, postResults.ma_de_xuat || null, resetDeadlines.supplement, resetDeadlines.transition, resetDeadlines.calendarId, id, userId, prevRow.status]
        : [nextLat, nextLng, fixedData.owner_name, fixedData.owner_phone, fixedData.address || '', fixedData.area || '', fixedData.land_type || '', fixedData.description || '', nextNote ?? null, dynamicUtils.toJsonParam(nextPole), customData, nextStatus, postResults.ma_de_xuat || null, id, userId, prevRow.status]
    );
    if (updateResult.affectedRows !== 1) {
      throw Object.assign(new Error('Trạng thái đề xuất vừa thay đổi; hãy tải lại trước khi lưu'), { statusCode: 409 });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  if (wasRejected && reviewerId) {
    const code = notificationService.proposalCode(customData, id);
    const actorName = await notificationService.getUserName(actorId);
    await notificationService.create({
      userId: reviewerId,
      type: 'RESUBMITTED',
      title: notificationService.statusTitle('RESUBMITTED'),
      message: notificationService.statusMessage({ code, actorName, status: 'RESUBMITTED' }),
      entityType: 'station_proposals',
      entityId: id,
      createdBy: actorId
    });
  }

  if (existing.length > 0 && ['PROPOSAL_REPORT_UPDATING', 'PROPOSAL_REPORT_RE_CREATING'].includes(existing[0].status)) {
    try {
      await notifyBackOfficeOfOwnerUpdate(id, userId, actorId, mergedDynamic);
    } catch { /* silent: khong chan luu vi thong bao */ }
  }

  try {
    const proposalLifecycle = require('./proposalLifecycle');
    const oldFlat = { ...(existing[0] || {}), ...current };
    const newFlat = {
      ...(existing[0] || {}),
      latitude: nextLat !== undefined ? nextLat : existing[0].latitude,
      longitude: nextLng !== undefined ? nextLng : existing[0].longitude,
      owner_name: fixedData.owner_name !== undefined ? fixedData.owner_name : existing[0].owner_name,
      owner_phone: fixedData.owner_phone !== undefined ? fixedData.owner_phone : existing[0].owner_phone,
      address: fixedData.address !== undefined ? fixedData.address : existing[0].address,
      area: fixedData.area !== undefined ? fixedData.area : existing[0].area,
      land_type: fixedData.land_type !== undefined ? fixedData.land_type : existing[0].land_type,
      description: fixedData.description !== undefined ? fixedData.description : existing[0].description,
      note: nextNote,
      chot_so_luong_tru: nextPole,
      ...mergedDynamic
    };
    const diff = proposalLifecycle.buildDiff(oldFlat, newFlat, fieldDefs);
    if (Object.keys(diff).length > 0) {
      await proposalLifecycle.logActivity({
        proposalId: id, action: 'updated', changedFields: diff,
        fromStatus: existing[0].status, toStatus: nextStatus,
        actorId, actorRole: opts.actorRole || null,
        source: 'user', manualOverride: false, ip: opts.ip || null
      });
      const journeySyncService = require('../../leads/services/journeySyncService');
      await journeySyncService.onProposalUpdated(id, {
        changedFields: diff, actorId, actorRole: opts.actorRole || null,
        source: 'user', ip: opts.ip || null
      });
    }
    if (wasRejected) {
      await proposalLifecycle.logActivity({
        proposalId: id, action: 'status_change',
        fromStatus: 'REJECTED', toStatus: 'PENDING',
        actorId, actorRole: opts.actorRole || null,
        source: 'user', manualOverride: false, ip: opts.ip || null
      });
    }
    if (wasWaitingInfo) {
      if (!opts.deferRequestCompletion) {
        await require('./proposalRequestService').closeRequests(id, ['LAYOUT_SUPPLEMENT'], { resolvedBy: actorId });
      }
      await proposalLifecycle.logActivity({
        proposalId: id, action: 'status_change',
        fromStatus: 'INFOR_WAITING', toStatus: 'DESIGNING',
        actorId, actorRole: opts.actorRole || null,
        source: 'user', manualOverride: false, ip: opts.ip || null
      });
      await require('./proposalDesignService').notifyInfoSupplemented({ proposalId: id, actorId });
    }
  } catch { /* silent: khong chan luu vi log */ }

  let infoCompleted = null;
  if (!opts.deferRequestCompletion) {
    try {
      const proposalLifecycle = require('./proposalLifecycle');
      infoCompleted = await proposalLifecycle.maybeAutoConfirmInfo(id, {
        actorId, actorRole: opts.actorRole || null, purpose: 'view', ip: opts.ip || null, entryFlow: true
      });
    } catch { infoCompleted = null; }
  }

  return { infoCompleted };
};

exports.deleteProposal = async (id, userId) => {
  const [st] = await pool.query('SELECT status FROM station_proposals WHERE id = ? AND user_id = ?', [id, userId]);
  if (st.length === 0) return;
  if (!['PENDING', 'REJECTED'].includes(st[0].status)) {
    throw Object.assign(new Error('Chỉ được xóa đề xuất đang ở trạng thái đang đề xuất hoặc bị từ chối'), { statusCode: 403 });
  }
  await pool.query('DELETE FROM station_proposals WHERE id = ? AND user_id = ?', [id, userId]);
};
