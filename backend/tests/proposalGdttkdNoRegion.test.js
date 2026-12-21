const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const scopeService = require('../src/modules/proposals/services/proposalReviewScope');
const reviews = require('../src/modules/proposals/services/proposalReviewService');
const requests = require('../src/modules/proposals/services/proposalRequestService');

const department = 'Phòng kinh doanh bán lẻ';
const custom = (extra = {}) => JSON.stringify({ department, ...extra });
const users = [
  { id: 1, parent_id: null, role: 'SALES', custom_data: custom({ chuc_vu: 'Giám đốc Trung tâm Kinh doanh' }) },
  { id: 2, parent_id: 1, role: 'SALES', custom_data: custom({ chuc_vu: 'Giám đốc Khu vực' }) },
  { id: 3, parent_id: 2, role: 'CTV', custom_data: custom({}) },
  { id: 4, parent_id: null, role: 'CTV', custom_data: JSON.stringify({ department: 'Phòng Nhân sự' }) }
];

const proposal = (id, owner, region = 'Nam') => ({
  id, user_id: owner, status: 'GDTTKD_EVALUATING', review_level: 1,
  custom_data: { vung_mien: region }
});

test('scope without region covers ownerless proposals and keeps outsiders out', async () => {
  const scope = await scopeService.build({ id: 1, department }, users);
  assert.equal(scopeService.matches(scope, proposal(10, null)), true);
  assert.equal(scopeService.matches(scope, proposal(11, null, 'Bac')), true);
  assert.equal(scopeService.matches(scope, proposal(12, 3)), true);
  assert.equal(scopeService.matches(scope, proposal(13, 4)), false);
  const params = [];
  const predicate = scopeService.sql(scope, params);
  assert.ok(!predicate.includes('vung_mien'));
  assert.ok(predicate.includes('NOT EXISTS'));
});

test('resolveReviewer no longer resolves a region for GĐTTKD', async (t) => {
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('SELECT custom_data FROM users')) return [[{ custom_data: users[0].custom_data }]];
    if (sql.includes('SELECT id, parent_id, custom_data FROM users')) return [users];
    throw new Error(`Unexpected query: ${sql}`);
  });
  const scope = await reviews.resolveReviewer({ id: 1, role: 'SALES' });
  assert.equal(scope.roleKey, 'GDTTKD');
  assert.equal(scope.region, null);
  assert.equal(scope.regionLabel, null);
  assert.ok(scope.managementScope);
  assert.equal(scopeService.matches(scope.managementScope, proposal(10, null, 'Bac')), true);
});

test('pause action allows GĐTTKD on ownerless proposal and denies outsiders', async (t) => {
  const controller = require('../src/modules/proposals/admin-proposals/controllers/adminProposalController');
  const adminProposalService = require('../src/modules/proposals/services/adminProposalService');
  const accessService = require('../src/modules/proposals/services/proposalAccessService');
  const managementScope = await scopeService.build({ id: 1, department }, users);
  let currentProposal = proposal(10, null);
  t.mock.method(reviews, 'resolveReviewer', async () => ({
    roleKey: 'GDTTKD', region: null, managementScope
  }));
  t.mock.method(adminProposalService, 'getProposalById', async () => currentProposal);
  t.mock.method(adminProposalService, 'pauseProposal', async (id) => ({ id, status: 'PAUSED' }));
  t.mock.method(adminProposalService, 'getProposalWithUser', async (id) => ({ id, status: 'PAUSED' }));
  t.mock.method(accessService, 'canActAsProposalOwner', async () => true);

  const makeRes = () => ({
    code: 200, body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; }
  });
  const req = (id) => ({ params: { id: String(id) }, body: { reason: 'test' }, user: { id: 1, role: 'SALES' } });

  const okRes = makeRes();
  await controller.pause(req(10), okRes);
  assert.equal(okRes.code, 200);
  assert.equal(okRes.body.success, true);
  assert.equal(okRes.body.status, 'PAUSED');

  currentProposal = proposal(13, 4);
  const deniedRes = makeRes();
  await controller.pause(req(13), deniedRes);
  assert.equal(deniedRes.code, 403);
  assert.equal(deniedRes.body.success, false);
});

test('task completion: GĐTTKD completes RE_GRADE and REVISE_BCDX without region, CTV denied', async (t) => {
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('SELECT id, role, status, parent_id, custom_data FROM users WHERE id')) {
      const row = users.find((u) => u.id === Number(params[0]));
      return row ? [[{ ...row }]] : [[]];
    }
    if (sql.includes('SELECT id, parent_id, custom_data FROM users')) return [users];
    throw new Error(`Unexpected query: ${sql}`);
  });
  const gdttkd = { id: 1, role: 'SALES' };
  const regrade = {
    request_type: 'RE_GRADE',
    target_title: 'Giám đốc Trung tâm Kinh doanh',
    target_department: null,
    target_user_id: null,
    owner_id: null,
    proposal_custom_data: JSON.stringify({ vung_mien: 'Nam' })
  };
  assert.equal(await requests.canActOnRequest(gdttkd, regrade), true);
  const revise = { ...regrade, request_type: 'REVISE_BCDX' };
  assert.equal(await requests.canActOnRequest(gdttkd, revise), true);
  const ctv = { id: 3, role: 'CTV' };
  assert.equal(await requests.canActOnRequest(ctv, regrade), false);
});

test('list scope: GĐTTKD gets ownerless clause, other SALES keep branch filter', async () => {
  const adminProposalService = require('../src/modules/proposals/services/adminProposalService');
  const scope = await scopeService.build({ id: 1, department }, users);
  const gdttkd = await adminProposalService.buildListWhere(
    undefined, undefined,
    { role: 'SALES', branchIds: [1, 2, 3], userId: 1, managementScope: scope },
    undefined, undefined, {}
  );
  assert.ok(gdttkd.whereClause.includes('NOT EXISTS'));
  assert.ok(gdttkd.whereClause.includes('p.user_id IN'));
  assert.ok(!gdttkd.whereClause.includes('vung_mien'));

  const other = await adminProposalService.buildListWhere(
    undefined, undefined,
    { role: 'SALES', branchIds: [2, 3], userId: 2 },
    undefined, undefined, {}
  );
  assert.ok(other.whereClause.includes('p.user_id IN'));
  assert.ok(!other.whereClause.includes('NOT EXISTS'));
});

test('canViewProposal: GĐTTKD opens ownerless and tree proposals at any status', async (t) => {
  const access = require('../src/modules/proposals/services/proposalAccessService');
  const children = { 1: [{ id: 2 }], 2: [{ id: 3 }], 3: [], 4: [] };
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('SELECT id FROM users WHERE parent_id = ?')) return [children[Number(params[0])] || []];
    if (sql.includes('SELECT role, custom_data FROM users WHERE id = ?')) return [[{ role: 'SALES', custom_data: users[0].custom_data }]];
    if (sql.includes('SELECT custom_data FROM users WHERE id = ?')) return [[{ custom_data: users[0].custom_data }]];
    if (sql.includes('SELECT id, parent_id, custom_data FROM users')) return [users];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const gdttkd = { id: 1, role: 'SALES' };
  const guestPending = { id: 20, user_id: null, status: 'PENDING', review_level: null, custom_data: JSON.stringify({ vung_mien: 'Bac' }) };
  assert.equal(await access.canViewProposal(gdttkd, guestPending), true);

  const treePending = { id: 21, user_id: 3, status: 'PENDING', review_level: null, custom_data: '{}' };
  assert.equal(await access.canViewProposal(gdttkd, treePending), true);

  const outsiderPending = { id: 22, user_id: 4, status: 'PENDING', review_level: null, custom_data: '{}' };
  assert.equal(await access.canViewProposal(gdttkd, outsiderPending), false);

  const outsiderGrading = { id: 23, user_id: 4, status: 'GRADING', review_level: null, custom_data: '{}' };
  assert.equal(await access.canViewProposal(gdttkd, outsiderGrading), true);
});

test('completeness endpoint follows org scope: ownerless allowed, outsider denied', async (t) => {
  const controller = require('../src/modules/proposals/admin-proposals/controllers/adminProposalController');
  const adminProposalService = require('../src/modules/proposals/services/adminProposalService');
  const completenessService = require('../src/modules/proposals/services/proposalCompleteness');
  const scope = await scopeService.build({ id: 1, department }, users);
  t.mock.method(adminProposalService, 'resolveListScope', async () => ({
    role: 'SALES', branchIds: [1, 2, 3], userId: 1, managementScope: scope
  }));
  let currentLight = { id: 10, user_id: null, custom_data: '{}', status: 'PENDING' };
  t.mock.method(adminProposalService, 'getProposalById', async (id) => ({ ...currentLight, id: Number(id) }));
  t.mock.method(completenessService, 'checkCompleteness', async () => ({ complete: true }));

  const makeRes = () => ({
    code: 200, body: null,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; }
  });
  const req = { params: { id: '10' }, user: { id: 1, role: 'SALES' } };

  const okRes = makeRes();
  await controller.completeness(req, okRes);
  assert.equal(okRes.code, 200);
  assert.equal(okRes.body.success, true);

  currentLight = { id: 10, user_id: 4, custom_data: '{}', status: 'PENDING' };
  const deniedRes = makeRes();
  await controller.completeness(req, deniedRes);
  assert.equal(deniedRes.code, 403);
});
