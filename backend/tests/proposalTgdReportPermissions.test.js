const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const reports = require('../src/modules/proposals/services/proposalReportService');
const approvals = require('../src/modules/proposals/services/proposalApprovalService');
const access = require('../src/modules/proposals/services/proposalAccessService');
const dynamic = require('../src/modules/dynamic-data/services/dynamicUtils');
const progress = require('../src/modules/proposals/services/proposalProgressService');
const lifecycle = require('../src/modules/proposals/services/proposalLifecycle');
const requests = require('../src/modules/proposals/services/proposalRequestService');
const review = require('../src/modules/proposals/services/proposalReviewService');
const layouts = require('../src/modules/proposals/services/proposalDesignService');
const tgd = { id: 7, role: 'ADMIN' };
let proposal;
let queries;

test.beforeEach(t => {
  proposal = { id: 101, user_id: 99, status: 'PROPOSAL_REPORT_CREATING', custom_data: {}, signed_file_id: null };
  queries = [];
  t.mock.method(pool, 'query', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM users WHERE id')) return [[{
      id: 7, custom_data: { department: 'Ban Tổng giám đốc', chuc_vu: 'Tổng giám đốc' }
    }]];
    if (/COUNT\(\*\) AS total/.test(sql)) return [[{ total: /1\s*=\s*0/.test(sql) ? 0 : 1 }]];
    if (/COUNT\(\*\) AS n/.test(sql)) return [[{ n: 0 }]];
    if (sql.includes('FROM station_proposals')) return [/1\s*=\s*0/.test(sql) ? [] : [{ ...proposal }]];
    return [[]];
  });
  t.mock.method(dynamic, 'getFieldDefinitionsByEntity', async () => []);
  t.mock.method(pool, 'getConnection', async () => ({
    query: async () => [[{ acquired: 1 }]], release: () => {}
  }));
  t.mock.method(dynamic, 'mergeData', row => row);
  t.mock.method(progress, 'getProgress', async () => ({ requests: [], activity: [] }));
});
test.after(() => pool.end());

test('TGĐ pending lists and sidebar count responses are empty; all lists remain readable', async () => {
  for (const service of [reports, approvals]) {
    proposal.status = service === reports ? 'PROPOSAL_REPORT_CREATING' : 'PROPOSAL_REPORT_REVIEWING';
    queries = [];
    const pending = await service.listProposals({ user: tgd, tab: 'pending', page: 1, limit: 1 });
    assert.equal(pending.pagination.total, 0);
    assert.deepEqual(pending.proposals, []);
    assert.match(queries.find(query => /COUNT\(\*\) AS total/.test(query.sql)).sql, /1\s*=\s*0/);
    const all = await service.listProposals({ user: tgd, tab: 'all' });
    assert.equal(all.pagination.total, 1);
    assert.equal(all.proposals.length, 1);
  }
});

test('TGĐ cannot upload reports even as owner/assignee; detail permissions deny upload', async () => {
  const scope = await reports.resolveScope(tgd);
  assert.equal(scope.roleKey, 'TGD');
  for (const row of [
    proposal, { ...proposal, user_id: tgd.id },
    { ...proposal, custom_data: { nguoi_phu_trach: { id: tgd.id } } }
  ]) assert.equal(await reports.canUploadReport(scope, row), false);
  const detail = await reports.getProposalDetail({ user: tgd, id: proposal.id });
  assert.equal(detail.permissions.canUpload, false);
  await assert.rejects(reports.uploadReport({ user: tgd, id: proposal.id, files: [{ id: 1 }] }), { statusCode: 403 });
  await assert.rejects(require('../src/modules/proposals/services/proposalReportGenerationService').listPreviewOptions({
    user: tgd, proposalId: proposal.id
  }), { statusCode: 403 });
  assert.equal(queries.some(query => /^\s*(UPDATE|INSERT|DELETE)/.test(query.sql)), false);
});

test('TGĐ keeps approval rejection, but not configuration or update actions', async t => {
  proposal.status = 'PROPOSAL_REPORT_REVIEWING';
  const detail = await approvals.getProposal({ user: tgd, id: proposal.id });
  assert.equal(detail.permissions.canReject, true);
  assert.equal(detail.permissions.canConfigure, false);
  assert.equal(detail.permissions.canRequestUpdate, false);
  const transitions = [];
  t.mock.method(lifecycle, 'transition', async (id, to, options) => {
    transitions.push({ id, to, options });
    return { id, status: to };
  });
  t.mock.method(lifecycle, 'logActivity', async () => {});
  t.mock.method(requests, 'createRequest', async () => ({ id: 1 }));
  const result = await approvals.tgdReject({ user: tgd, id: proposal.id, reason: 'Cần xem lại BCĐX' });
  assert.equal(result.status, 'PROPOSAL_REPORT_UPDATING');
  assert.equal(transitions[0].options.actorId, tgd.id);
  await assert.rejects(approvals.requestUpdate({ user: tgd, id: proposal.id, description: 'Fixture' }), { statusCode: 403 });
});

test('review, layout, report and approval details resolve people without granting account access', async t => {
  const fields = [
    { key: 'nguoi_phu_trach', type: 'user' },
    { key: 'sales_quan_ly', type: 'user' }
  ];
  t.mock.method(dynamic, 'getFieldDefinitionsByEntity', async () => fields);
  const query = pool.query;
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('SELECT id, full_name, role FROM users WHERE id IN')) {
      return [[{ id: 8, role: 'SALES', full_name: 'Người phụ trách' },
        { id: 1, role: 'SUPER_ADMIN', full_name: 'Người quản lý' }]];
    }
    return query(sql, params);
  });
  proposal.custom_data = { nguoi_phu_trach: '{"id":8}', sales_quan_ly: { id: 1 } };
  proposal.nguoi_phu_trach = '{"id":8}';
  proposal.sales_quan_ly = { id: 1 };
  proposal.status = 'GDTTKD_EVALUATING';
  const reviewDetail = await review.getReviewDetail(101, tgd);
  proposal.status = 'DESIGNING';
  const layoutDetail = await layouts.getProposalDetail({ user: tgd, id: 101 });
  proposal.status = 'PROPOSAL_REPORT_CREATING';
  const reportDetail = await reports.getProposalDetail({ user: tgd, id: 101 });
  proposal.status = 'PROPOSAL_REPORT_REVIEWING';
  const approvalDetail = await approvals.getProposal({ user: tgd, id: 101 });
  for (const [record, access] of [
    [reviewDetail.proposal, reviewDetail.userDetailAccess],
    [layoutDetail.proposal, layoutDetail.userDetailAccess],
    [reportDetail.proposal, reportDetail.userDetailAccess],
    [approvalDetail, approvalDetail.userDetailAccess]
  ]) {
    assert.equal(record.nguoi_phu_trach.label, 'Người phụ trách');
    assert.equal(record.sales_quan_ly.label, 'Người quản lý');
    assert.equal(access[8], true);
    assert.equal(access[1], false);
  }
});

test('SUPER_ADMIN override and Back Office approval tasks remain; other-step TGĐ owner helper unchanged', async t => {
  t.mock.method(reports, 'resolveScope', async user => ({
    userId: user.id, role: user.role, isAdmin: user.role === 'SUPER_ADMIN',
    isBackOffice: user.id === 6, roleKey: user.id === 7 ? 'TGD' : null
  }));
  assert.deepEqual(await access.buildReportTaskScopeSql(tgd), { sql: '1 = 0', params: [] });
  assert.deepEqual(await access.buildReportTaskScopeSql({ id: 1, role: 'SUPER_ADMIN' }), { sql: '1 = 1', params: [] });
  assert.equal(await reports.canUploadReport({ role: 'SUPER_ADMIN', roleKey: 'TGD' }, proposal), true);
  const backOffice = await approvals.listProposals({ user: { id: 6, role: 'SALES' }, tab: 'pending' });
  assert.equal(backOffice.pagination.total, 1);
  assert.equal(await access.canActAsProposalOwner(tgd, proposal), true);
});

test('report-upload task notifications do not target TGĐ even as owner or ancestor', async t => {
  t.mock.method(pool, 'query', async () => [[
    { id: 7, role: 'ADMIN', custom_data: { department: 'Ban Tổng giám đốc', chuc_vu: 'Tổng giám đốc' } },
    { id: 1, role: 'SUPER_ADMIN', custom_data: {} }
  ]]);
  t.mock.method(require('../src/modules/identity/accounts/adminUser.service'), 'getAncestorIds', async () => [7]);
  const recipients = require('../src/modules/proposals/services/proposalStepRecipients');
  for (const status of ['PROPOSAL_REPORT_CREATING', 'PROPOSAL_REPORT_RE_CREATING', 'PROPOSAL_REPORT_UPDATING']) {
    const ids = await recipients.resolveStepRecipients(status, { ...proposal, user_id: 7 });
    assert.equal(ids.includes(7), false);
    assert.equal(ids.includes(1), true);
  }
});

test('Back Office can handle report tasks for unrelated proposals without broadening other users', async t => {
  for (const role of ['ADMIN', 'SALES']) {
    const user = { id: 6, role };
    const scope = { userId: 6, role, isBackOffice: true, roleKey: 'GDTTKD' };
    assert.equal(await reports.canUploadReport(scope, proposal), true);
    assert.deepEqual(await access.buildReportTaskScopeSql(user, 'p', scope), { sql: '1 = 1', params: [] });
  }
  assert.equal(await reports.canUploadReport({ userId: 8, role: 'SALES', isBackOffice: false, roleKey: 'TGD' }, proposal), false);
  t.mock.method(pool, 'query', async () => [[
    { id: 6, role: 'SALES', custom_data: { department: 'Back Office' } },
    { id: 8, role: 'CTV', custom_data: { department: 'Back Office' } },
    { id: 1, role: 'SUPER_ADMIN', custom_data: {} }
  ]]);
  t.mock.method(require('../src/modules/identity/accounts/adminUser.service'), 'getAncestorIds', async () => []);
  const recipients = require('../src/modules/proposals/services/proposalStepRecipients');
  for (const status of ['PROPOSAL_REPORT_CREATING', 'PROPOSAL_REPORT_RE_CREATING', 'PROPOSAL_REPORT_UPDATING']) {
    const ids = await recipients.resolveStepRecipients(status, proposal);
    assert.ok(ids.includes(6));
    assert.ok(!ids.includes(8));
  }
});

test('Back Office pending list exposes unrelated report tasks and upload permission', async t => {
  const previousQuery = pool.query;
  t.mock.method(pool, 'query', async (sql, params) => {
    if (sql.includes('FROM users WHERE id')) return [[{ custom_data: { department: 'Back Office' } }]];
    return previousQuery(sql, params);
  });
  const result = await reports.listProposals({ user: { id: 6, role: 'SALES' }, tab: 'pending', page: 1, limit: 1 });
  assert.equal(result.pagination.total, 1);
  assert.equal(result.proposals[0].can_upload, true);
  assert.match(queries.find(query => /COUNT\(\*\) AS total/.test(query.sql)).sql, /1\s*=\s*1/);
});
