const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const proposalRequests = require('../src/modules/proposals/services/proposalRequestService');

test.after(() => pool.end());

test('proposal_id filters request listing by an exact bound proposal ID', async t => {
  const approval = require('../src/modules/proposals/services/proposalEntryApproval');
  const access = require('../src/modules/proposals/services/proposalAccessService');
  const calls = [];

  t.mock.method(approval, 'loadUsers', async () => []);
  t.mock.method(approval, 'approvableOwnerIds', () => []);
  t.mock.method(access, 'buildOwnerScopeSql', async () => ({ sql: '1 = 1', params: [] }));
  t.mock.method(pool, 'query', async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('SELECT id, role, status, parent_id, custom_data FROM users')) {
      return [[{
        id: 1,
        role: 'SUPER_ADMIN',
        status: 'ACTIVE',
        parent_id: null,
        custom_data: '{}'
      }]];
    }
    if (sql.includes('SELECT COUNT(*) AS total')) return [[{ total: 0 }]];
    if (sql.includes('SELECT r.id, r.proposal_id')) return [[]];
    assert.fail(`Unexpected query: ${sql}`);
  });

  await proposalRequests.listRequests({
    proposalId: '27',
    type: 'SUPPLEMENT,UPDATE_INFO',
    scope: { role: 'SUPER_ADMIN', userId: 1 }
  });

  const listingQueries = calls.filter(call =>
    call.sql.includes('SELECT COUNT(*) AS total') || call.sql.includes('SELECT r.id, r.proposal_id')
  );
  assert.equal(listingQueries.length, 2);
  for (const query of listingQueries) {
    assert.match(query.sql, /r\.proposal_id = \?/);
    assert.equal(query.params[0], 27);
  }
});

test('proposal_id rejects non-numeric and unsafe values before querying', async t => {
  let queried = false;
  t.mock.method(pool, 'query', async () => {
    queried = true;
    return [[]];
  });

  await assert.rejects(
    proposalRequests.listRequests({ proposalId: '27 OR 1=1' }),
    { statusCode: 400 }
  );
  await assert.rejects(
    proposalRequests.listRequests({ proposalId: '9007199254740992' }),
    { statusCode: 400 }
  );
  await assert.rejects(
    proposalRequests.listRequests({ proposalId: '2147483648' }),
    { statusCode: 400 }
  );
  assert.equal(queried, false);
});
