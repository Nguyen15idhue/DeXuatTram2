const crypto = require('crypto');
const pool = require('../../../utils/db');
const { selectPolicy, calculate } = require('./refundCalculation');

const error = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const normalizedCost = value => {
  const text = String(value ?? '');
  const match = /^(\d{1,14})(?:\.(\d{1,4}))?$/.exec(text);
  if (!match) throw error('Chi phí phiên sạc không hợp lệ');
  return `${BigInt(match[1])}.${(match[2] || '').padEnd(4, '0')}`;
};
const normalize = data => {
  const transactionId = String(data?.transactionId ?? '').trim();
  const userId = String(data?.userId ?? '').trim();
  const modelId = String(data?.modelId ?? '');
  const endedAt = data?.endedAt;
  if (!transactionId || transactionId.length > 128 || !userId || userId.length > 128 ||
    !/^[1-9]\d{0,14}$/.test(modelId) || typeof endedAt !== 'string' ||
    !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/.test(endedAt)) throw error('Dữ liệu phiên sạc không hợp lệ');
  const timestamp = new Date(`${endedAt.replace(' ', 'T')}+07:00`);
  if (!Number.isFinite(timestamp.getTime()) || endedAt.slice(0, 10) < '1970-01-01') throw error('Thời điểm kết thúc không hợp lệ');
  const reconstructed = new Date(timestamp.getTime() + 7 * 3600000).toISOString().replace('T', ' ').replace('Z', '');
  if (reconstructed !== endedAt) throw error('Thời điểm kết thúc không hợp lệ');
  return { transactionId, userId, modelId, endedAt, totalCost: normalizedCost(data.totalCost) };
};

const recordSession = async input => {
  const data = normalize(input);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(`INSERT INTO refund_sessions (cms_transaction_id, cms_user_id, model_id, ended_at, total_cost, status)
      VALUES (?, ?, ?, ?, ?, 'PROCESSING') ON DUPLICATE KEY UPDATE cms_transaction_id=cms_transaction_id`,
    [data.transactionId, data.userId, data.modelId, data.endedAt, data.totalCost]);
    const [[session]] = await conn.query(`SELECT id, cms_user_id, model_id, total_cost, status,
      DATE_FORMAT(ended_at, '%Y-%m-%d %H:%i:%s.%f') AS ended_at
      FROM refund_sessions WHERE cms_transaction_id=? FOR UPDATE`, [data.transactionId]);
    if (String(session.cms_user_id) !== data.userId || String(session.model_id) !== data.modelId ||
      normalizedCost(session.total_cost) !== data.totalCost || session.ended_at.slice(0, -3) !== data.endedAt) {
      throw error('Mã phiên CMS đã tồn tại với dữ liệu khác; cần đối soát', 409);
    }
    if (session.status !== 'PROCESSING') {
      await conn.commit();
      return { id: session.id, status: session.status, duplicate: true };
    }
    const [[clock]] = await conn.query("SELECT DATE_FORMAT(CURRENT_TIMESTAMP(3), '%Y-%m-%d %H:%i:%s.%f') AS now");
    if (data.endedAt > clock.now.slice(0, -3)) throw error('Thời điểm kết thúc phiên nằm trong tương lai');
    const [policies] = await conn.query(`SELECT p.id, p.rate, p.max_amount, p.version,
      DATE_FORMAT(p.starts_at, '%Y-%m-%d %H:%i:%s.%f') AS starts_at,
      DATE_FORMAT(p.ends_at, '%Y-%m-%d %H:%i:%s.%f') AS ends_at,
      pm.brand_name, pm.model_name FROM refund_policies p
      JOIN refund_policy_models pm ON pm.policy_id=p.id
      WHERE pm.model_id=? AND p.starts_at <= ? AND p.ends_at > ? FOR UPDATE`, [data.modelId, data.endedAt, data.endedAt]);
    const policy = selectPolicy(policies);
    if (!policy) {
      await conn.query("UPDATE refund_sessions SET status='NOT_ELIGIBLE' WHERE id=?", [session.id]);
      await conn.commit();
      return { id: session.id, status: 'NOT_ELIGIBLE', duplicate: false };
    }
    const amount = calculate(data.totalCost, policy);
    const snapshot = { ...policy, model_id: data.modelId, total_cost: data.totalCost, ended_at: data.endedAt, refund_amount: amount };
    await conn.query("UPDATE refund_sessions SET status='ELIGIBLE', policy_id=?, policy_snapshot=?, refund_amount=? WHERE id=?",
      [policy.id, JSON.stringify(snapshot), amount, session.id]);
    const key = crypto.createHash('sha256').update(`cms-refund:${data.transactionId}`).digest('hex');
    await conn.query("INSERT INTO refund_outbox (session_id, idempotency_key, status) VALUES (?, ?, 'BLOCKED')", [session.id, key]);
    await conn.commit();
    return { id: session.id, status: 'ELIGIBLE', duplicate: false };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally { conn.release(); }
};

// TODO: Chốt xác thực, chuẩn thời gian/modelId, thời điểm bật và payload webhook CMS trước khi gọi recordSession.
// TODO: Chốt idempotency, gửi hoàn tiền và callback CMS trước khi xử lý hoặc mở khóa refund_outbox.
module.exports = { normalize, recordSession };
