const pool = require('../../../utils/db');
const cms = require('../../../services/cmsApiService');
const { normalizeText, parseCustomData } = require('../../proposals/services/proposalGradingService');

const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const permissions = (role, department) => {
  const d = normalizeText(department);
  const canWrite = role === 'SUPER_ADMIN' || (role === 'ADMIN' &&
    (d.replace(/\s+/g, '').includes('backoffice') || /^(phong )?cong nghe va quy hoach$/.test(d)));
  return { canWrite, canRead: canWrite || role === 'ADMIN' || (role === 'SALES' && d === 'ban tong giam doc') };
};
const getPermissions = async user => {
  const [rows] = await pool.query('SELECT custom_data FROM users WHERE id = ? AND status = ?', [user.id, 'ACTIVE']);
  if (!rows.length) return { canRead: false, canWrite: false };
  return permissions(user.role, parseCustomData(rows[0].custom_data).department);
};
const validDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value && value >= '1970-01-01' && value <= '9998-12-30';
};
const validate = input => {
  const { start_date: start, end_date: end, model_ids: ids } = input || {};
  const rate = String(input?.rate ?? '').trim();
  const cap = input?.max_amount == null || input.max_amount === '' ? null : String(input.max_amount).trim();
  if (!validDate(start) || !validDate(end) || end < start) throw error('Khoảng ngày không hợp lệ');
  if (!/^(?:\d{1,2}|100)(?:\.\d{1,4})?$/.test(rate) || Number(rate) > 100) throw error('Tỷ lệ phải từ 0 đến 100, tối đa 4 chữ số thập phân');
  if (cap !== null && (!/^\d{1,18}$/.test(cap))) throw error('Mức hoàn tối đa phải là số nguyên không âm, tối đa 18 chữ số');
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => !/^[1-9]\d{0,14}$/.test(String(id))) || new Set(ids.map(String)).size !== ids.length) {
    throw error('Chọn ít nhất một dòng xe hợp lệ, không trùng');
  }
  return { start, end, rate, cap, ids: ids.map(String) };
};

const transaction = async fn => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally { conn.release(); }
};
const modelsFor = async (conn, id) => {
  const [rows] = await conn.query(`SELECT m.model_id, p.model_name, p.brand_name, m.is_active
    FROM refund_policy_models p JOIN refund_vehicle_models m ON m.model_id=p.model_id
    WHERE p.policy_id=? ORDER BY m.brand_name, m.model_name, m.model_id`, [id]);
  return rows;
};
const audit = (conn, id, action, actor, snapshot) => conn.query(
  'INSERT INTO refund_policy_audit (policy_id, action, actor_id, snapshot) VALUES (?, ?, ?, ?)',
  [id, action, actor, JSON.stringify(snapshot)]
);
const assertModels = async (conn, ids, allowedOld = []) => {
  const [rows] = await conn.query('SELECT model_id, is_active FROM refund_vehicle_models WHERE model_id IN (?) FOR UPDATE', [ids]);
  const old = new Set(allowedOld.map(String));
  if (rows.length !== ids.length || rows.some(r => !r.is_active && !old.has(String(r.model_id)))) {
    throw error('Dòng xe không tồn tại hoặc không còn hoạt động; hãy tải lại danh mục');
  }
};
const addModels = (conn, id, ids) => conn.query(`INSERT INTO refund_policy_models (policy_id, model_id, brand_name, model_name)
  SELECT ?, model_id, brand_name, model_name FROM refund_vehicle_models WHERE model_id IN (?)`, [id, ids]);
const policySelect = `SELECT p.*, DATE_FORMAT(p.starts_at, '%Y-%m-%d') AS start_date,
  DATE_FORMAT(p.starts_at, '%d/%m/%Y %H:%i:%s') AS start_display,
  DATE_FORMAT(p.ends_at, '%d/%m/%Y %H:%i:%s') AS end_exclusive_display,
  DATE_FORMAT(DATE_SUB(p.ends_at, INTERVAL 1 MICROSECOND), '%Y-%m-%d') AS end_date,
  CASE WHEN p.starts_at > CURRENT_TIMESTAMP(3) THEN 'future'
    WHEN p.ends_at <= CURRENT_TIMESTAMP(3) THEN 'past' ELSE 'current' END AS policy_status
  FROM refund_policies p`;

const list = async () => {
  const [rows] = await pool.query(`${policySelect} ORDER BY p.starts_at DESC, p.id DESC`);
  if (!rows.length) return rows;
  const [models] = await pool.query(`SELECT pm.policy_id, m.model_id, pm.model_name, pm.brand_name, m.is_active
    FROM refund_policy_models pm JOIN refund_vehicle_models m ON m.model_id=pm.model_id
    WHERE pm.policy_id IN (?) ORDER BY m.brand_name, m.model_name, m.model_id`, [rows.map(r => r.id)]);
  const byId = new Map(rows.map(r => [String(r.id), { ...r, models: [] }]));
  for (const model of models) byId.get(String(model.policy_id)).models.push(model);
  return [...byId.values()];
};
const getModels = async () => {
  const [rows] = await pool.query('SELECT model_id, model_name, brand_id, brand_name, is_active FROM refund_vehicle_models ORDER BY brand_name, model_name, model_id');
  return rows;
};
const syncModels = async () => {
  const brands = await cms.createClient().getBrands();
  const models = [];
  const seen = new Set();
  for (const brand of brands) {
    if (typeof brand.name !== 'string' || !brand.name.trim() || brand.name.length > 255 || !Array.isArray(brand.models)) throw error('CMS trả hãng hoặc danh sách dòng xe không hợp lệ', 502);
    for (const model of brand.models) {
      const id = Number(model?.modelId);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id) || Number(model.brandId) !== brand.brandId
        || typeof model.name !== 'string' || !model.name.trim() || model.name.length > 255) throw error('CMS trả dòng xe thiếu, trùng hoặc sai hãng', 502);
      seen.add(id);
      models.push([id, brand.brandId, brand.name.trim(), model.name.trim()]);
    }
  }
  if (!models.length) throw error('CMS không trả dòng xe; danh mục cũ được giữ nguyên', 502);
  await transaction(async conn => {
    await conn.query('UPDATE refund_vehicle_models SET is_active=0');
    for (const model of models) await conn.query(`INSERT INTO refund_vehicle_models (model_id, brand_id, brand_name, model_name, is_active)
      VALUES (?, ?, ?, ?, 1) ON DUPLICATE KEY UPDATE brand_id=VALUES(brand_id), brand_name=VALUES(brand_name), model_name=VALUES(model_name), is_active=1`, model);
  });
  return { count: models.length };
};
const create = async (input, actor) => {
  const data = validate(input);
  return transaction(async conn => {
    const [[clock]] = await conn.query("SELECT DATE_FORMAT(CURRENT_DATE(), '%Y-%m-%d') AS today");
    if (data.start < clock.today) throw error('Không thể tạo chính sách hồi tố');
    await assertModels(conn, data.ids);
    const [result] = await conn.query(`INSERT INTO refund_policies (starts_at, ends_at, rate, max_amount, created_by, updated_by)
      SELECT IF(? = CURRENT_DATE(), CURRENT_TIMESTAMP(3), CAST(? AS DATETIME)), DATE_ADD(CAST(? AS DATETIME), INTERVAL 1 DAY), ?, ?, ?, ?
      WHERE ? >= CURRENT_DATE()`, [data.start, data.start, data.end, data.rate, data.cap, actor, actor, data.start]);
    if (!result.affectedRows) throw error('Ngày bắt đầu đã qua; hãy tải lại', 409);
    await addModels(conn, result.insertId, data.ids);
    await audit(conn, result.insertId, 'CREATE', actor, data);
    return result.insertId;
  });
};
const mutate = async (id, input, actor, remove = false) => transaction(async conn => {
  const [rows] = await conn.query(`${policySelect} WHERE p.id=? FOR UPDATE`, [id]);
  if (!rows.length) throw error('Không tìm thấy chính sách', 404);
  const old = rows[0];
  if (!Number.isSafeInteger(Number(input?.version)) || Number(input.version) !== old.version) throw error('Chính sách đã thay đổi; hãy tải lại', 409);
  if (old.policy_status === 'past') throw error('Không thể thay đổi chính sách đã kết thúc', 409);
  if (remove && old.policy_status !== 'future') throw error('Chỉ xóa được chính sách dự kiến', 409);
  const oldModels = await modelsFor(conn, id);
  if (remove) {
    await audit(conn, id, 'DELETE', actor, { policy: old, models: oldModels });
    await conn.query('DELETE FROM refund_policy_models WHERE policy_id=?', [id]);
    const [deleted] = await conn.query('DELETE FROM refund_policies WHERE id=? AND starts_at > CURRENT_TIMESTAMP(3)', [id]);
    if (!deleted.affectedRows) throw error('Chính sách đã bắt đầu; hãy tải lại', 409);
    return null;
  }
  const data = validate(input);
  const [[clock]] = await conn.query("SELECT DATE_FORMAT(CURRENT_DATE(), '%Y-%m-%d') AS today");
  if (old.policy_status === 'future' && data.start < clock.today) throw error('Không thể tạo chính sách hồi tố');
  if (old.policy_status === 'current' && (input.confirm_active_update !== true || data.start !== old.start_date || data.end !== old.end_date)) {
    throw error('Cần xác nhận sửa chính sách đang triển khai và giữ nguyên khoảng ngày', 409);
  }
  await assertModels(conn, data.ids, oldModels.map(m => m.model_id));
  await audit(conn, id, 'UPDATE_BEFORE', actor, { policy: old, models: oldModels });
  if (old.policy_status === 'current') {
    const [updated] = await conn.query(`UPDATE refund_policies SET ends_at=CURRENT_TIMESTAMP(3), version=version+1, updated_by=?
      WHERE id=? AND starts_at <= CURRENT_TIMESTAMP(3) AND ends_at > CURRENT_TIMESTAMP(3)`, [actor, id]);
    if (!updated.affectedRows) throw error('Chính sách đã kết thúc; hãy tải lại', 409);
    const [created] = await conn.query(`INSERT INTO refund_policies (starts_at, ends_at, rate, max_amount, previous_id, created_by, updated_by)
      SELECT ends_at, DATE_ADD(CAST(? AS DATETIME), INTERVAL 1 DAY), ?, ?, id, ?, ? FROM refund_policies WHERE id=?`,
    [data.end, data.rate, data.cap, actor, actor, id]);
    await addModels(conn, created.insertId, data.ids);
    await audit(conn, created.insertId, 'CREATE_VERSION', actor, data);
    return created.insertId;
  }
  const [updated] = await conn.query(`UPDATE refund_policies SET starts_at=IF(? = CURRENT_DATE(), CURRENT_TIMESTAMP(3), CAST(? AS DATETIME)),
    ends_at=DATE_ADD(CAST(? AS DATETIME), INTERVAL 1 DAY), rate=?, max_amount=?, updated_by=?, version=version+1
    WHERE id=? AND starts_at > CURRENT_TIMESTAMP(3) AND ? >= CURRENT_DATE()`,
  [data.start, data.start, data.end, data.rate, data.cap, actor, id, data.start]);
  if (!updated.affectedRows) throw error('Chính sách hoặc ngày bắt đầu đã thay đổi; hãy tải lại', 409);
  await conn.query('DELETE FROM refund_policy_models WHERE policy_id=?', [id]);
  await addModels(conn, id, data.ids);
  await audit(conn, id, 'UPDATE', actor, data);
  return id;
});

// TODO: Chốt hợp đồng CMS (xác thực, modelId, webhook, callback và idempotency) trước khi bật nhận/gửi hoàn tiền.
module.exports = { permissions, getPermissions, validate, list, getModels, syncModels, create, mutate };
