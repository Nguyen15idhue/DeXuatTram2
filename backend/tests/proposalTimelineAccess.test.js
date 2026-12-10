const test = require('node:test');
const assert = require('node:assert/strict');
process.env.JWT_SECRET = 'proposal-timeline-unit-test-only';
const express = require('express');
const pool = require('../src/utils/db');
const auth = require('../src/middlewares/auth');
const access = require('../src/modules/proposals/services/proposalAccessService');
const admin = require('../src/modules/proposals/services/adminProposalService');
const grading = require('../src/modules/proposals/services/proposalGradingService');
const review = require('../src/modules/proposals/services/proposalReviewService');
const layouts = require('../src/modules/proposals/services/proposalDesignService');
const reports = require('../src/modules/proposals/services/proposalReportService');
const approvals = require('../src/modules/proposals/services/proposalApprovalService');
const signatures = require('../src/modules/proposals/services/proposalSignatureService');
const documents = require('../src/modules/proposals/services/proposalReportDocumentService');
const requests = require('../src/modules/proposals/services/proposalRequestService');
const timelineAccess = require('../src/modules/proposals/services/proposalTimelineAccessService');

const contexts = ['general', 'grading', 'review', 'layout', 'report', 'approval', 'signature', 'request', 'signature-config'];
const users = {
  super: { id: 1, role: 'SUPER_ADMIN', custom_data: {} },
  admin: { id: 2, role: 'ADMIN', custom_data: {} },
  sales: { id: 3, role: 'SALES', custom_data: {} },
  qh: { id: 4, role: 'SALES', custom_data: { department: 'Công nghệ và Quy hoạch' } },
  bo: { id: 5, role: 'SALES', custom_data: { department: 'Back Office' } },
  tgd: { id: 6, role: 'SALES', custom_data: { department: 'Ban Tổng giám đốc', chuc_vu: 'Tổng giám đốc' } },
  ctv: { id: 7, role: 'CTV', custom_data: {} },
  npp: { id: 8, role: 'NPP', custom_data: {} },
  mkt: { id: 9, role: 'MKT', custom_data: {} },
  gdtt: { id: 10, role: 'SALES', custom_data: {
    department: 'Trung tâm Kinh doanh miền Bắc', chuc_vu: 'Giám đốc Trung tâm Kinh doanh'
  } },
  pho: { id: 11, role: 'ADMIN', custom_data: {
    department: 'Ban Tổng giám đốc', chuc_vu: 'Phó Tổng giám đốc'
  } }
};
let server;
let base;
let proposal;
let logs;
let queries;
let queryHandler;
let primary;
let initials;
let currentDocuments;
let historyVisible;

const fixtureQuery = async (sql, params = []) => {
  if (/FROM users WHERE id/.test(sql)) {
    const user = Object.values(users).find(user => user.id === Number(params[0]));
    return [user ? [{ ...user, department: user.custom_data.department }] : []];
  }
  if (sql === 'SELECT id, parent_id, custom_data FROM users') return [Object.values(users)];
  if (/FROM proposal_activity_logs l\s+LEFT JOIN users/.test(sql)) return [logs.map(log => ({ ...log }))];
  if (/SELECT p.id FROM station_proposals p WHERE p.id=\? AND/.test(sql)) {
    return [historyVisible ? [{ id: proposal.id }] : []];
  }
  if (/FROM proposal_signature_rounds/.test(sql)) return [[]];
  if (/FROM proposal_report_documents d/.test(sql)) return [currentDocuments];
  if (/SELECT id FROM proposal_report_documents/.test(sql)) return [[]];
  if (/FROM signatures WHERE/.test(sql)) return [[]];
  if (/FROM files WHERE id IN/.test(sql)) {
    return [[{ id: 71, original_name: 'report.pdf', mime_type: 'application/pdf', size: 12 }]];
  }
  if (/FROM station_proposals/.test(sql)) {
    const id = sql.includes('supplement_request_count') ? params[1] : params[0];
    if (Number(id) !== proposal.id) return [[]];
    if (/AND p.user_id = \?/.test(sql) && Number(params[1]) !== Number(proposal.user_id)) return [[]];
    if (/AND p.user_id IN/.test(sql) && !params.slice(1).map(Number).includes(Number(proposal.user_id))) return [[]];
    return [[{ ...proposal }]];
  }
  if (/FROM proposal_signature_configs s/.test(sql)) return [primary];
  if (/FROM proposal_initial_signature_configs/.test(sql)) return [initials];
  if (/FROM proposal_requests/.test(sql)) return [[]];
  throw new Error(`Unexpected SELECT: ${sql}`);
};

const get = async (user, path) => {
  const response = await fetch(`${base}${path}`, {
    headers: user ? { 'x-fixture-user': user } : {}
  });
  return { status: response.status, headers: response.headers, body: await response.json() };
};
const url = context => `/101/timeline?context=${context}${context === 'request' ? '&requestId=21' : ''}`;

test.before(async () => {
  const original = auth.requireAuth;
  auth.requireAuth = (req, res, next) => req.user
    ? next() : res.status(401).json({ success: false });
  const router = require('../src/modules/proposals/routes/proposalActivity');
  auth.requireAuth = original;
  const app = express();
  app.use((req, res, next) => {
    req.user = users[req.get('x-fixture-user')];
    next();
  });
  app.use(router);
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(t => {
  t.mock.method(console, 'error', () => {});
  proposal = { id: 101, user_id: 99, status: 'SIGNATURE_PENDING', custom_data: {}, review_level: 1 };
  logs = [{ id: 1, proposal_id: 101, action: 'updated', actor_id: 2, actor_name: 'Admin',
    actor_role: 'ADMIN', from_status: null, to_status: null, source: 'user',
    manual_override: 0, reject_reason: null, changed_fields: '{"note":{"old":"a","new":"b"}}',
    created_at: '2026-12-09 12:00:00', ip: '192.0.2.1' }];
  queries = [];
  primary = [];
  initials = [];
  currentDocuments = [];
  historyVisible = false;
  queryHandler = fixtureQuery;
  t.mock.method(pool, 'query', async (sql, params = []) => {
    queries.push({ sql, params });
    assert.match(sql.trim(), /^SELECT\b/i, 'Timeline authorization must never write');
    assert.doesNotMatch(sql, /FOR UPDATE|GET_LOCK/i);
    return queryHandler(sql, params);
  });
  t.mock.method(pool, 'getConnection', async () => { throw new Error('Timeline must not initialize legacy documents'); });
  t.mock.method(admin, 'getBranchUserIds', async id => [Number(id)]);
});
test.after(async () => {
  await new Promise(resolve => server.close(resolve));
  await pool.end();
});

test('requires authentication and retains separate role gates for every context and audit lists', async t => {
  t.mock.method(timelineAccess, 'assertReadAccess', async () => {});
  for (const context of contexts) {
    assert.equal((await get(null, url(context))).status, 401);
    for (const role of ['super', 'admin', 'sales', 'ctv', 'npp', 'mkt']) {
      const allowed = (context === 'signature' && role !== 'mkt')
        || (['general', 'grading', 'request'].includes(context) && role !== 'mkt')
        || (context === 'report' && !['ctv', 'mkt'].includes(role))
        || (['review', 'layout', 'approval', 'signature-config'].includes(context)
          && ['super', 'admin', 'sales'].includes(role));
      assert.equal((await get(role, url(context))).status, allowed ? 200 : 403, `${context}: ${role}`);
    }
  }
  for (const role of ['ctv', 'npp', 'mkt']) {
    assert.equal((await get(role, '/?context=signature')).status, 403);
    assert.equal((await get(role, '/journey?context=signature')).status, 403);
  }
  for (const suffix of ['context=', 'context=other', 'context=general&context=signature', 'context[x]=signature']) {
    assert.equal((await get('super', `/101/timeline?${suffix}`)).status, 400);
  }
});

test('dispatches all contexts to corresponding read authorization and returns fresh complete logs without IP', async t => {
  const calls = [];
  t.mock.method(access, 'loadAccessRow', async id => { calls.push(['general', id]); return proposal; });
  t.mock.method(access, 'canViewProposal', async () => true);
  t.mock.method(grading, 'assertDetailReadAccess', async (id, user) => calls.push(['grading', id, user]));
  t.mock.method(review, 'assertDetailReadAccess', async (id, user) => calls.push(['review', id, user]));
  for (const [context, service] of [['layout', layouts], ['report', reports], ['signature', signatures]]) {
    t.mock.method(service, 'assertDetailReadAccess', async args => calls.push([context, args.id, args.user]));
  }
  t.mock.method(approvals, 'assertDetailReadAccess', async args => calls.push(['approval/config', args.id, args.user]));
  t.mock.method(requests, 'getRequestContext', async (id, user) => {
    calls.push(['request', id, user]);
    return { proposal_id: 101 };
  });
  for (const context of contexts) {
    const response = await get('sales', url(context));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { ip, ...expected } = logs[0];
    assert.deepEqual(response.body, { success: true, data: [expected] });
  }
  assert.deepEqual(calls.map(call => call[0]), [
    'general', 'grading', 'review', 'layout', 'report', 'approval/config', 'signature', 'request', 'approval/config'
  ]);
  assert.equal(calls.find(call => call[0] === 'request')[1], '21');
  logs.push({ ...logs[0], id: 2, action: 'status_change' });
  assert.equal((await get('sales', url('general'))).body.data.length, 2);
  assert.equal(queries.filter(query => query.sql.includes('FROM proposal_activity_logs')).length, 10);
  assert.ok(queries.every(query => !/LIMIT|OFFSET/.test(query.sql)));
});

test('propagates detail errors without querying logs or granting a fallback context', async t => {
  let statusCode;
  t.mock.method(layouts, 'assertDetailReadAccess', async () => {
    throw Object.assign(new Error('Denied by detail API'), { statusCode });
  });
  for (statusCode of [400, 403, 404]) {
    const response = await get('sales', url('layout'));
    assert.equal(response.status, statusCode);
    assert.equal(response.body.message, 'Denied by detail API');
  }
  assert.equal(queries.length, 0);
});

test('invalid proposal IDs cannot reach any contextual access loader', async () => {
  for (const context of contexts) {
    for (const id of ['0', '-1', 'abc', '1.2', '9007199254740992']) {
      assert.equal((await get('super', `/${id}/timeline?context=${context}&requestId=21`)).status, 400);
    }
  }
  assert.equal(queries.length, 0);
});

test('request context enforces current assignment, open status and matching proposal, including CTV/NPP', async t => {
  let request = {
    id: 21, proposal_id: 101, owner_id: 7, target_user_id: 7,
    request_type: 'UPDATE_INFO', status: 'OPEN', proposal_custom_data: {}
  };
  t.mock.method(requests, 'getRequestById', async id => Number(id) === 21 ? request : null);
  assert.equal((await get('ctv', url('request'))).status, 200);
  assert.equal((await get('sales', url('request'))).status, 403);
  request = { ...request, owner_id: 8, target_user_id: 8 };
  assert.equal((await get('npp', url('request'))).status, 200);
  assert.equal((await get('npp', '/102/timeline?context=request&requestId=21')).status, 404);
  request.status = 'DONE';
  assert.equal((await get('npp', url('request'))).status, 400);
  request.status = 'OPEN';
  request.request_type = 'ENTRY_APPROVAL';
  assert.equal((await get('super', url('request'))).status, 400);
  for (const requestId of ['', '0', '-1', 'abc', '1.2', '9007199254740992', '21&requestId=22']) {
    assert.equal((await get('super', `/101/timeline?context=request&requestId=${requestId}`)).status, 400);
  }
  assert.equal((await get('super', '/101/timeline?context=request')).status, 400);
  assert.equal((await get('super', '/101/timeline?context=request&requestId=22')).status, 404);
});

test('without context retains legacy proposal loader, permissions, response fields and role gate', async t => {
  const loaded = [];
  t.mock.method(admin, 'getProposalById', async id => { loaded.push(id); return Number(id) === 101 ? proposal : null; });
  t.mock.method(access, 'canViewProposal', async user => user.id === users.ctv.id);
  assert.deepEqual((await get('ctv', '/101/timeline')).body.data, logs);
  assert.equal((await get('sales', '/101/timeline')).status, 403);
  assert.equal((await get('ctv', '/999/timeline')).status, 404);
  assert.equal((await get('mkt', '/101/timeline')).status, 403);
  assert.deepEqual(loaded, ['101', '101', '999']);
});

test('general uses the same ownership, branch and department access row as proposal detail', async t => {
  proposal.status = 'PENDING';
  proposal.user_id = users.ctv.id;
  assert.equal((await get('ctv', url('general'))).status, 200);
  assert.equal((await get('npp', url('general'))).status, 403);
  t.mock.method(admin, 'getBranchUserIds', async id => [id, 7]);
  assert.equal((await get('npp', url('general'))).status, 200);
  proposal.user_id = 99;
  proposal.nguoi_phu_trach_id = 3;
  assert.equal((await get('sales', url('general'))).status, 200);
  proposal.nguoi_phu_trach_id = null;
  assert.equal((await get('sales', url('general'))).status, 403);
  assert.equal((await get('qh', url('general'))).status, 403);
  proposal.status = 'GRADING';
  assert.equal((await get('qh', url('general'))).status, 200);
  assert.equal((await get('super', '/999/timeline?context=general')).status, 404);
});

test('grading shares department-wide and owner-only/branch detail scope; NPP does not gain grading access to descendants', async t => {
  assert.equal((await get('sales', url('grading'))).status, 404);
  assert.equal((await get('ctv', url('grading'))).status, 404);
  assert.equal((await get('npp', url('grading'))).status, 404);
  for (const role of ['admin', 'super', 'qh', 'bo']) assert.equal((await get(role, url('grading'))).status, 200);
  t.mock.method(admin, 'getBranchUserIds', async id => [id, 99]);
  assert.equal((await get('sales', url('grading'))).status, 200);
  assert.equal((await get('npp', url('grading'))).status, 404);
  proposal.user_id = users.npp.id;
  assert.equal((await get('npp', url('grading'))).status, 200);
  proposal.user_id = users.ctv.id;
  assert.equal((await get('ctv', url('grading'))).status, 200);
});

test('layout and report reject disallowed departments/scopes and retain exact workflow SQL guards', async () => {
  assert.equal((await get('sales', url('layout'))).status, 403);
  assert.equal((await get('bo', url('layout'))).status, 403);
  const layout = await get('qh', url('layout'));
  assert.equal(layout.status, 200, JSON.stringify({ body: layout.body, queries }));
  assert.match(queries.find(query => query.sql.includes('supplement_request_count')).sql,
    /p\.status <> 'APPROVED' OR p\.signed_file_id IS NOT NULL/);
  queryHandler = async (sql, params) => {
    if (sql.includes('supplement_request_count')) return [[]];
    return fixtureQuery(sql, params);
  };
  assert.equal((await get('qh', url('layout'))).status, 404);
  proposal.status = 'PENDING';
  assert.equal((await get('super', url('report'))).status, 404);
  proposal.status = 'APPROVED';
  assert.equal((await get('super', url('report'))).status, 404);
  proposal.status = 'PROPOSAL_REPORT_CREATING';
  assert.equal((await get('bo', url('report'))).status, 200);
  queryHandler = async (sql, params) => {
    if (sql.includes('u.parent_id AS owner_parent_id')) return [[]];
    return fixtureQuery(sql, params);
  };
  assert.equal((await get('npp', url('report'))).status, 403);
  assert.ok(queries.some(query => query.sql.includes("$.nguoi_phu_trach.id")
    && query.sql.includes("$.sales_quan_ly.id") && query.params.includes(users.npp.id)));
});

test('review checks actual reviewer department, managed scope, history and deputy restriction', async () => {
  assert.equal((await get('sales', url('review'))).status, 403);
  assert.equal((await get('gdtt', url('review'))).status, 403);
  assert.equal((await get('qh', url('review'))).status, 200);
  proposal.review_level = null;
  assert.equal((await get('qh', url('review'))).status, 403);
  proposal.status = 'RE_GRADING';
  assert.equal((await get('qh', url('review'))).status, 200);
  proposal.status = 'TGD_REVIEW';
  assert.equal((await get('pho', url('review'))).status, 403);
  assert.equal((await get('tgd', url('review'))).status, 200);
});

test('approval and signature-config reuse GET configuration authorization without initializing documents', async () => {
  for (const context of ['approval', 'signature-config']) {
    for (const role of ['super', 'admin', 'bo', 'tgd']) assert.equal((await get(role, url(context))).status, 200);
    for (const role of ['qh', 'sales', 'gdtt', 'ctv', 'npp']) assert.equal((await get(role, url(context))).status, 403);
    assert.equal((await get('super', `/999/timeline?context=${context}`)).status, 404);
  }
  assert.equal(queries.some(query => /FROM files|FROM proposal_report_documents/.test(query.sql)), false);
});

test('signature preserves primary/initial signing and history document access, denying unrelated users', async () => {
  currentDocuments = [{ id: 31, proposal_id: 101, signing_file_id: 71, source_file_id: 71 }];
  primary = [{ id: 51, document_id: 31, user_id: users.ctv.id, file_id: 71, status: 'PENDING' }];
  assert.equal((await get('ctv', url('signature'))).status, 200);
  assert.equal((await get('super', url('signature'))).status, 200);
  assert.equal((await get('npp', url('signature'))).status, 403);
  assert.equal((await get('mkt', url('signature'))).status, 403);
  primary[0].user_id = users.mkt.id;
  const queryCount = queries.length;
  assert.equal((await get('mkt', url('signature'))).status, 403);
  assert.equal(queries.length, queryCount);
  primary[0].user_id = users.ctv.id;
  primary[0].status = 'SIGNED';
  assert.equal((await get('ctv', url('signature'))).status, 200);
  assert.equal((await get('ctv', '/999/timeline?context=signature')).status, 404);
  primary = [];
  initials = [{ id: 52, document_id: 31, user_id: users.npp.id, status: 'PENDING', positions: [] }];
  assert.equal((await get('npp', url('signature'))).status, 200);
  proposal.status = 'CANCELLED';
  assert.equal((await get('npp', url('signature'))).status, 400);
  historyVisible = true;
  assert.equal((await get('npp', url('signature'))).status, 200);
  assert.equal((await get('ctv', url('signature'))).status, 403);
  assert.ok(queries.some(query => query.sql.includes('EXISTS(SELECT 1 FROM proposal_initial_signature_configs h')));
});

test('signature can authorize legacy primary signers read-only, without initializing documents or returning file metadata', async () => {
  proposal.custom_data = { file_bc_dx: [{ id: 71 }] };
  primary = [{ id: 51, document_id: null, user_id: users.ctv.id, file_id: 71, status: 'PENDING' }];
  const response = await get('ctv', url('signature'));
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(response.body).sort(), ['data', 'success']);
  assert.equal(response.body.data[0].original_name, undefined);
  assert.equal((await get('npp', url('signature'))).status, 403);
});

test('legacy signing access preserves stored document IDs when old detail would reactivate documents', async () => {
  proposal.custom_data = { file_bc_dx: [{ id: 71 }] };
  primary = [{ id: 51, document_id: 31, user_id: users.ctv.id, file_id: 71, status: 'PENDING' }];
  queryHandler = async (sql, params) => {
    if (/SELECT id FROM proposal_report_documents/.test(sql)) return [[{ id: 31 }]];
    if (sql.includes('AND d.id IN (?)')) {
      return [[{ id: 31, source_file_id: 71, signing_file_id: 71, proposal_id: 101, is_current: 0 }]];
    }
    return fixtureQuery(sql, params);
  };
  assert.equal((await get('ctv', url('signature'))).status, 200);
  assert.equal((await get('npp', url('signature'))).status, 403);
});

test('read-only document snapshots do not change regular document initialization defaults', async t => {
  let connections = 0;
  t.mock.method(pool, 'getConnection', async () => {
    connections++;
    throw new Error('regular initialization');
  });
  await documents.getSigningDocumentsReadOnly(101);
  assert.equal(connections, 0);
  await assert.rejects(documents.getSigningDocuments(101), /regular initialization/);
  assert.equal(connections, 1);
});
