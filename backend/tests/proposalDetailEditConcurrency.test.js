const test = require('node:test');
const assert = require('node:assert/strict');
const concurrency = require('../src/modules/proposals/services/proposalDetailEditConcurrency');

test('disabled guard does not touch the database', async () => {
  assert.equal(concurrency.versionColumn(false), '');
  await concurrency.assertUnchanged({ query: () => { throw new Error('unexpected query'); } }, 1, undefined, false);
});

test('guard rejects a privileged change made after the proposal was read', async () => {
  const queries = [];
  const connection = { query: async (sql, params) => {
    queries.push([sql, params]);
    return sql.includes('station_proposals') ? [[{ id: 1 }]] : [[{ id: '9007199254740994' }]];
  } };
  await assert.rejects(concurrency.assertUnchanged(connection, 1, '9007199254740993', true), { statusCode: 409 });
  assert.match(queries[0][0], /FOR UPDATE/);
  assert.match(queries[1][0], /FOR UPDATE/);
  assert.deepEqual(queries.map(([, params]) => params), [[1], [1]]);
});

test('guard accepts matching or empty audit history and fails closed on missing version', async () => {
  const connection = { query: async sql => sql.includes('station_proposals') ? [[{ id: 1 }]] : [[]] };
  await concurrency.assertUnchanged(connection, 1, '0', true);
  await assert.rejects(concurrency.assertUnchanged(connection, 1, undefined, true), /phiên bản/);
});
