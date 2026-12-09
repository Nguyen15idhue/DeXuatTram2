const fail = message => Object.assign(new Error(message), { statusCode: 400 });
const snapshot = require('./proposalDetailEditSnapshot');
const validId = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const record = async (connection, { proposalId, actor, reason, changes }) => {
  if (!connection || typeof connection.query !== 'function') throw new TypeError('Cần kết nối giao dịch để ghi nhật ký');
  if (!validId(proposalId) || !validId(actor?.id) || actor.role !== 'SUPER_ADMIN') {
    throw fail('Thông tin đề xuất hoặc người thực hiện không hợp lệ');
  }
  if (reason != null && typeof reason !== 'string') throw fail('Lý do không hợp lệ');
  const cleanReason = reason?.trim() || null;
  if (cleanReason && cleanReason.length > 5000) throw fail('Lý do không được vượt quá 5000 ký tự');
  if (!isRecord(changes) || !Object.keys(changes).length) throw fail('Không có thay đổi để ghi nhật ký');
  for (const change of Object.values(changes)) {
    if (!isRecord(change)
      || !Object.hasOwn(change, 'old') || change.old === undefined
      || !Object.hasOwn(change, 'new') || change.new === undefined) {
      throw fail('Dữ liệu thay đổi để ghi nhật ký không hợp lệ');
    }
  }
  try {
    snapshot.token(changes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw fail('Dữ liệu thay đổi để ghi nhật ký không hợp lệ');
  }
  const serialized = JSON.stringify(changes, (key, value) => {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol'
      || typeof value === 'bigint' || (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0)))) {
      throw fail('Dữ liệu thay đổi để ghi nhật ký không hợp lệ');
    }
    return value;
  });
  const [result] = await connection.query(
    `INSERT INTO proposal_detail_edit_audits (proposal_id, actor_id, actor_role, reason, changes)
     VALUES (?, ?, ?, ?, ?)`,
    [proposalId, actor.id, actor.role, cleanReason, serialized]
  );
  return result.insertId;
};

module.exports = { record };
