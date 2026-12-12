const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'detail-edit-read-test-only';
process.env.AUTH_SESSION_ENABLED = 'false';
process.env.AUTH_EMAIL_OTP_ENABLED = 'false';

const pool = require('../src/utils/db');
const service = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditReadService');
const writer = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditWriteService');
const inventory = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditInventory');

test.after(() => pool.end());

test('detail-edit read is disabled by default and restricted to SUPER_ADMIN', async t => {
  const roles = ['SUPER_ADMIN', 'ADMIN', 'SALES', 'CTV', 'NPP', 'MKT'];
  let detailReads = 0;
  t.mock.method(pool, 'query', async (sql, params) => {
    assert.match(sql, /FROM users/);
    return [[{ id: params[0], role: roles[params[0] - 1], status: 'ACTIVE', token_version: 0 }]];
  });
  const statements = [];
  t.mock.method(pool, 'getConnection', async () => ({
    query: async (sql, params) => {
      statements.push(sql);
      detailReads++;
      if (sql.includes('information_schema.COLUMNS')) return [[{ name: 'id', column_type: 'int', nullable: 'NO', extra: 'auto_increment' }]];
      if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [[]];
      if (sql.includes('FROM station_proposals')) return [[{ id: params[0], custom_data: { ma_de_xuat: 'TEST' } }]];
      if (sql.includes('FROM field_definitions')) return [[{ id: 1, key: 'ma_de_xuat' }]];
      return [[]];
    },
    commit: async () => statements.push('COMMIT'),
    rollback: async () => statements.push('ROLLBACK'),
    release: () => statements.push('RELEASE')
  }));
  const app = express();
  app.use(express.json());
  app.use('/api/admin/proposals', require('../src/modules/proposals/routes/adminProposals'));
  let writes = 0;
  t.mock.method(writer, 'update', async (id, body, actor, options) => {
    writes++;
    assert.equal(id, '7');
    assert.equal(actor.role, 'SUPER_ADMIN');
    assert.deepEqual(options, { basicOnly: true });
    assert.deepEqual(body, { changes: { description: 'Mới' } });
    return { id: 7, changes: { description: { old: 'Cũ', new: 'Mới' } } };
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const originalFlag = process.env.PROPOSAL_DETAIL_EDIT_ENABLED;
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/admin/proposals/7/detail-edit`;
    const headers = id => ({ Authorization: `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}` });
    delete process.env.PROPOSAL_DETAIL_EDIT_ENABLED;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: headers(1) })).status, 503);
    const request = id => ({ method: 'PATCH', headers: { ...headers(id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ changes: { description: 'Mới' } }) });
    assert.equal((await fetch(url, request(1))).status, 503);
    assert.equal(writes, 0);
    assert.equal(detailReads, 0);

    process.env.PROPOSAL_DETAIL_EDIT_ENABLED = 'true';
    for (let id = 2; id <= roles.length; id++) {
      assert.equal((await fetch(url, { headers: headers(id) })).status, 403);
      assert.equal((await fetch(url, request(id))).status, 403);
    }
    assert.equal(detailReads, 0);
    const response = await fetch(url, { headers: headers(1) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(body.data.proposal, { id: 7, custom_data: { ma_de_xuat: 'TEST' } });
    assert.deepEqual(body.data.fields, [{ id: 1, key: 'ma_de_xuat' }]);
    assert.equal(body.data.can_save, true);
    assert.equal(body.data.related.charging_station, null);
    assert.equal(body.data.schema.columns[0].primary_id, true);
    assert.ok(statements.includes('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY'));
    assert.deepEqual(statements.slice(-2), ['COMMIT', 'RELEASE']);
    const saved = await fetch(url, request(1));
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('cache-control'), 'no-store');
    assert.equal((await saved.json()).data.changes.description.new, 'Mới');
    assert.equal(writes, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (originalFlag === undefined) delete process.env.PROPOSAL_DETAIL_EDIT_ENABLED;
    else process.env.PROPOSAL_DETAIL_EDIT_ENABLED = originalFlag;
  }
});

test('read validates IDs and surfaces missing proposals and database errors', async t => {
  let calls = 0;
  let releases = 0;
  let rollbacks = 0;
  let failProposal = false;
  t.mock.method(pool, 'getConnection', async () => ({
    query: async sql => {
      calls++;
      if (sql.includes('information_schema.COLUMNS')) return [[{ name: 'id', extra: '' }]];
      if (sql.includes('FROM station_proposals') && failProposal) throw new Error('database unavailable');
      return [[]];
    },
    commit: async () => assert.fail('must not commit'),
    rollback: async () => { rollbacks++; },
    release: () => { releases++; }
  }));
  for (const id of ['0', '-1', '1.5', '7 OR 1=1', '2147483648']) {
    await assert.rejects(service.read(id), error => error.statusCode === 400);
  }
  assert.equal(calls, 0);
  await assert.rejects(service.read('7'), error => error.statusCode === 404);
  failProposal = true;
  await assert.rejects(service.read('7'), /database unavailable/);
  assert.equal(rollbacks, 2);
  assert.equal(releases, 2);
});

test('inventory identifies generated and unknown columns without allowing silent omission', async () => {
  const db = { query: async sql => sql.includes('information_schema.COLUMNS') ? [[
    { name: 'id', extra: 'auto_increment' },
    { name: 'ma_de_xuat_gen', extra: 'STORED GENERATED' },
    { name: 'new_column', extra: '' }
  ]] : [[]] };
  const schema = await inventory.load(db);
  assert.equal(schema.columns[0].primary_id, true);
  assert.equal(schema.columns[1].generated, true);
  assert.deepEqual(schema.unclassified_columns, ['new_column']);
  assert.deepEqual(inventory.inspectDynamicData('{"active":1,"legacy":0}', [{ key: 'active', source_type: 'json' }]),
    { valid_object: true, unconfigured_keys: ['legacy'] });
  assert.equal(inventory.inspectDynamicData('[]', []).valid_object, false);
  assert.throws(() => inventory.inspectDynamicData('{bad', []), SyntaxError);
});
