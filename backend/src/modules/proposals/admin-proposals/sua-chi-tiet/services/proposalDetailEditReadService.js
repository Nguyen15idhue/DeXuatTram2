const pool = require('../../../../../utils/db');
const inventory = require('./proposalDetailEditInventory');
const snapshot = require('./proposalDetailEditReadSnapshot');
const { basicEditableFields } = require('./proposalDetailEditWriteService');

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

const read = async value => {
  const text = String(value ?? '');
  if (!/^\d+$/.test(text)) throw fail('Mã đề xuất không hợp lệ');
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw fail('Mã đề xuất không hợp lệ');

  const connection = await pool.getConnection();
  let started = false;
  try {
    const schema = await inventory.load(connection);
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    started = true;
    const result = await snapshot.load(connection, id);
    schema.dynamic_data = inventory.inspectDynamicData(result.proposal.custom_data, result.fields);
    await connection.commit();
    started = false;
    return { ...result, schema, can_save: true, editable: basicEditableFields(result.fields) };
  } catch (error) {
    if (started) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

module.exports = { read };
