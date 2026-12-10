const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const requests = require('../src/modules/proposals/services/proposalRequestService');

test.after(() => pool.end());

const request = {
  id: 1, proposal_id: 7, proposal_status: 'GRADING', status: 'OPEN',
  request_type: 'SUPPLEMENT', owner_id: 10, target_user_id: 10
};
const actor = { id: 2, role: 'SUPER_ADMIN' };

test('a stale completion fails after the recipient or status changes', async t => {
  t.mock.method(requests, 'getRequestById', async () => ({ ...request, grading_supplement_parts: null }));
  let update;
  t.mock.method(pool, 'query', async (sql, params) => {
    update = { sql, params };
    return [{ affectedRows: 0 }];
  });
  await assert.rejects(
    requests.completeRequest(1, { user: actor, resolutionNote: 'Done' }),
    { statusCode: 409 }
  );
  assert.match(update.sql, /status = 'OPEN' AND target_user_id <=> \?/);
  assert.equal(update.params[3], 10);
});

test('a grading supplement checks its recipient again under the row lock', async t => {
  t.mock.method(requests, 'getRequestById', async () => ({ ...request, grading_supplement_parts: {}, grading_supplement_version: 1 }));
  const calls = [];
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => calls.push('begin'),
    query: async sql => {
      if (sql.includes('FROM station_proposals')) return [[{ status: 'GRADING' }]];
      if (sql.includes('FROM proposal_requests')) return [[{ status: 'OPEN', grading_supplement_version: 1, target_user_id: 11 }]];
      assert.fail('completion must not update a task transferred to another user');
    },
    rollback: async () => calls.push('rollback'),
    commit: async () => calls.push('commit'),
    release: () => calls.push('release')
  }));
  await assert.rejects(
    requests.completeRequest(1, { user: actor, resolutionNote: 'Done', expectedVersion: 1 }),
    { statusCode: 409 }
  );
  assert.deepEqual(calls, ['begin', 'rollback', 'release']);
});
