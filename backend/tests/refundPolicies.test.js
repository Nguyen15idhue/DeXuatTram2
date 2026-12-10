const test = require('node:test');
const assert = require('node:assert/strict');
const { permissions, validate } = require('../src/modules/refunds/services/refundPolicyService');
const { selectPolicy, calculate } = require('../src/modules/refunds/services/refundCalculation');
const { createClient } = require('../src/services/cmsApiService');
const pool = require('../src/utils/db');
const sessions = require('../src/modules/refunds/services/refundSessionService');

test('phân quyền hoàn tiền theo vai trò và phòng ban', () => {
  for (const [role, dept, read, write] of [
    ['SUPER_ADMIN', '', true, true],
    ['ADMIN', 'Back Office', true, true],
    ['ADMIN', 'Phòng Công nghệ và Quy hoạch', true, true],
    ['ADMIN', 'Khác', true, false],
    ['SALES', 'Ban Tổng Giám đốc', true, false],
    ['SALES', 'Back Office', false, false],
    ['MKT', 'Ban Tổng Giám đốc', false, false],
  ]) assert.deepEqual(permissions(role, dept), { canRead: read, canWrite: write });
});

test('chỉ nhận ngày, dòng xe và tỷ lệ hợp lệ', () => {
  const good = { start_date: '2027-01-01', end_date: '2027-01-31', model_ids: ['10'], rate: '100.0000', max_amount: '0' };
  assert.equal(validate(good).cap, '0');
  for (const bad of [
    { rate: '100.0001' }, { rate: '-1' }, { rate: '1.00001' },
    { end_date: '2027-02-30' }, { start_date: '2027-02-01' },
    { model_ids: ['10', '10'] }, { model_ids: [] }, { max_amount: '-1' },
  ]) assert.throws(() => validate({ ...good, ...bad }));
});

test('ưu tiên tỷ lệ, giới hạn và chính sách tạo trước; làm tròn chính xác trước giới hạn', () => {
  const policies = [
    { id: 1, rate: '10', max_amount: '50' },
    { id: 2, rate: '10', max_amount: null },
    { id: 3, rate: '10', max_amount: null },
    { id: 4, rate: '9.9999', max_amount: null },
  ];
  assert.equal(selectPolicy(policies).id, 2);
  assert.equal(calculate('105.00', policies[1]), '11');
  assert.equal(calculate('104.99', policies[1]), '10');
  assert.equal(calculate('999999999999999.0000', { rate: '100', max_amount: '123456789012345678' }), '999999999999999');
  assert.equal(calculate('1234.99', { rate: '100', max_amount: '20' }), '20');
  assert.throws(() => calculate('10', { rate: '101', max_amount: null }));
});

test('danh mục hãng CMS phân trang khi response không có page và limit, từ chối trang trùng', async () => {
  const originalFetch = global.fetch;
  const oldKey = process.env.CMS_API_KEY;
  process.env.CMS_API_KEY = 'test-key';
  try {
    let duplicate = false;
    global.fetch = async url => {
      const page = Number(url.searchParams.get('page'));
      return { ok: true, json: async () => ({ result: 'success', total: 2,
        brands: [{ brandId: duplicate ? 1 : page + 1, name: `Brand ${page}`, models: [] }] }) };
    };
    assert.equal((await createClient().getBrands()).length, 2);
    duplicate = true;
    await assert.rejects(createClient().getBrands(), /trùng/);
  } finally {
    global.fetch = originalFetch;
    if (oldKey === undefined) delete process.env.CMS_API_KEY;
    else process.env.CMS_API_KEY = oldKey;
  }
});

test('sửa chính sách đang chạy yêu cầu xác nhận và rollback khi vừa hết hạn', async () => {
  const service = require('../src/modules/refunds/services/refundPolicyService');
  const original = pool.getConnection;
  const queries = [];
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {}, commit: async () => {},
    rollback: async () => { rolledBack = true; }, release: () => {},
    query: async (sql) => {
      queries.push(sql);
      if (sql.includes('FROM refund_policies p') && sql.includes('FOR UPDATE')) return [[{ id: 1, version: 1, policy_status: 'current', start_date: '2027-01-01', end_date: '2027-01-31' }]];
      if (sql.includes('FROM refund_policy_models p')) return [[{ model_id: 1, is_active: 1 }]];
      if (sql.includes('CURRENT_DATE()')) return [[{ today: '2027-01-10' }]];
      if (sql.includes('FROM refund_vehicle_models WHERE')) return [[{ model_id: 1, is_active: 1 }]];
      if (sql.includes('UPDATE refund_policies SET ends_at')) return [{ affectedRows: 0 }];
      return [{ affectedRows: 1 }];
    },
  };
  pool.getConnection = async () => connection;
  const input = { version: 1, start_date: '2027-01-01', end_date: '2027-01-31', model_ids: [1], rate: '10' };
  try {
    await assert.rejects(service.mutate(1, input, 5), /xác nhận/);
    assert.equal(rolledBack, true);
    rolledBack = false;
    await assert.rejects(service.mutate(1, { ...input, confirm_active_update: true }, 5), /đã kết thúc/);
    assert.equal(rolledBack, true);
    assert.ok(queries.some(sql => sql.includes('ends_at > CURRENT_TIMESTAMP(3)')));
    assert.ok(!queries.some(sql => sql.includes('CREATE_VERSION')));
  } finally { pool.getConnection = original; }
});

test('API kiểm tra quyền từ phòng ban trong DB trước khi ghi', async () => {
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const oldSecret = process.env.JWT_SECRET;
  const originalQuery = pool.query;
  process.env.JWT_SECRET = 'refund-test-secret';
  let role = 'ADMIN', department = 'Khác';
  pool.query = async sql => {
    if (sql.includes('token_version')) return [[{ id: 1, email: 'test', role, status: 'ACTIVE', token_version: 0 }]];
    if (sql.includes('custom_data FROM users')) return [[{ custom_data: { department } }]];
    if (sql.includes('FROM refund_policies p')) return [[]];
    throw new Error(`Unexpected query: ${sql}`);
  };
  const app = express();
  app.use(express.json(), require('../src/modules/refunds/routes/refundPolicies'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${jwt.sign({ id: 1 }, process.env.JWT_SECRET)}`, 'content-type': 'application/json' };
  try {
    assert.equal((await fetch(base, { headers })).status, 200);
    assert.equal((await fetch(base, { method: 'POST', headers, body: '{}' })).status, 403);
    role = 'SALES'; department = 'Back Office';
    assert.equal((await fetch(base, { headers })).status, 403);
    department = 'Ban Tổng Giám đốc';
    assert.equal((await fetch(base, { headers })).status, 200);
    assert.equal((await fetch(base, { method: 'POST', headers, body: '{}' })).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
    pool.query = originalQuery;
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  }
});

test('phiên nội bộ lưu snapshot, outbox bị khóa và từ chối phiên trùng khác dữ liệu', async () => {
  const original = pool.getConnection;
  const queries = [];
  let different = false, committed = false, rolledBack = false;
  const connection = {
    beginTransaction: async () => {}, commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; }, release: () => {},
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM refund_sessions WHERE')) return [[{ id: 7, cms_user_id: different ? 'other' : 'user-1', model_id: 1, total_cost: '105.0000', ended_at: '2027-01-01 10:00:00.000000', status: 'PROCESSING' }]];
      if (sql.includes('AS now')) return [[{ now: '2027-01-01 11:00:00.000000' }]];
      if (sql.includes('FROM refund_policies p')) return [[{ id: 4, rate: '10.0000', max_amount: null, brand_name: 'Brand', model_name: 'Model', version: 1 }]];
      return [{ affectedRows: 1 }];
    },
  };
  pool.getConnection = async () => connection;
  const session = { transactionId: 'tx-1', userId: 'user-1', modelId: 1, totalCost: '105', endedAt: '2027-01-01 10:00:00.000' };
  try {
    assert.deepEqual(await sessions.recordSession(session), { id: 7, status: 'ELIGIBLE', duplicate: false });
    const update = queries.find(q => q.sql.includes("SET status='ELIGIBLE'"));
    assert.equal(update.params[2], '11');
    assert.equal(JSON.parse(update.params[1]).total_cost, '105.0000');
    assert.ok(queries.some(q => q.sql.includes("'BLOCKED'")));
    assert.ok(queries.some(q => q.sql.includes('p.ends_at > ? FOR UPDATE')));
    assert.equal(committed, true);
    different = true;
    await assert.rejects(sessions.recordSession(session), /đối soát/);
    assert.equal(rolledBack, true);
    assert.throws(() => sessions.normalize({ ...session, endedAt: '2027-02-30 10:00:00.000' }));
  } finally { pool.getConnection = original; }
});
