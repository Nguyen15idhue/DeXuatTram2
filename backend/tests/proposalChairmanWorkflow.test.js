const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const reports = require('../src/modules/proposals/services/proposalReportService');
const signatures = require('../src/modules/proposals/services/proposalSignatureService');
const approval = require('../src/modules/proposals/services/proposalApprovalService');
const chairman = require('../src/modules/proposals/trinh-ky/services/proposalChairmanFileService');
const lifecycle = require('../src/modules/proposals/services/proposalLifecycle');
const documents = require('../src/modules/proposals/services/proposalReportDocumentService');

test.after(() => pool.end());

const user = { id: 8, role: 'SALES' };
const scope = { userId: 8, role: 'SALES', isBackOffice: true, isAdmin: false, department: 'Back Office' };

test('allows omitted or blank signing notes while preserving type and length validation', async t => {
  t.mock.method(reports, 'resolveScope', async () => ({ ...scope, isAdmin: true }));
  t.mock.method(signatures._internals, 'withSignatureMutationLock', async (_id, fn) => fn());
  t.mock.method(pool, 'query', async () => [[{ id: 1, status: 'PROPOSAL_REPORT_REVIEWING' }]]);
  t.mock.method(documents, 'listDocuments', async () => []);
  for (const backOfficeNote of [undefined, null, '', '   ', 'Đã kiểm tra']) {
    await assert.rejects(approval.configureSignature({ user, id: 1, backOfficeNote }), /chưa có file tờ trình BCĐX/i);
  }
  await assert.rejects(approval.configureSignature({ user, id: 1, backOfficeNote: {} }), /phải là văn bản/i);
  await assert.rejects(approval.configureSignature({ user, id: 1, backOfficeNote: 'x'.repeat(4001) }), /4000 ký tự/i);
});

test('signing configuration rolls back if the proposal status changes during transition', async t => {
  const operations = [];
  t.mock.method(pool, 'query', async () => [[{ id: 1, status: 'PROPOSAL_REPORT_REVIEWING', custom_data: {} }]]);
  t.mock.method(lifecycle, 'getDeadlineDates', async () => ({ supplement: null, transition: null, calendarId: null }));
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => operations.push('begin'),
    query: async () => { operations.push('status-update'); return [{ affectedRows: 0 }]; },
    rollback: async () => operations.push('rollback'),
    commit: async () => operations.push('commit'),
    release: () => operations.push('release')
  }));
  await assert.rejects(lifecycle.transition(1, 'SIGNATURE_PENDING', {
    actorId: 8, actorRole: 'SALES', expectedFromStatus: 'PROPOSAL_REPORT_REVIEWING',
    signatureConfigurationMutation: async () => operations.push('configuration')
  }), { statusCode: 409 });
  assert.deepEqual(operations, ['begin', 'configuration', 'status-update', 'rollback', 'release']);
});

test('print confirmation enforces role, status and optimistic version', async t => {
  t.mock.method(reports, 'resolveScope', async actor => actor.id === 8 ? scope : { role: actor.role, userId: actor.id });
  let version = 3;
  let status = 'SIGNATURE_PENDING';
  const operations = [];
  const connection = {
    beginTransaction: async () => operations.push('begin'),
    commit: async () => operations.push('commit'),
    rollback: async () => operations.push('rollback'),
    release: () => {},
    query: async (sql, params) => {
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
      if (sql.includes('SELECT p.status')) return [[{ status, signed_file_id: null, signing_complete: 1 }]];
      if (sql.includes('SELECT id, version')) return [[{ id: 10, version, chairman_printed: 0 }]];
      operations.push({ sql, params });
      return [{ affectedRows: 1 }];
    }
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  await assert.rejects(signatures.setChairmanPrinted({ user: { id: 2, role: 'SALES' }, id: 1, printed: true }), { statusCode: 403 });
  await signatures.setChairmanPrinted({ user, id: 1, printed: true, expectedRoundId: 10, expectedVersion: 3 });
  assert.ok(operations.includes('commit'));
  assert.ok(operations.some(item => item.sql?.includes('chairman_printed')));
  assert.ok(operations.some(item => item.sql?.includes('proposal_activity_logs')));
  version = 4;
  await assert.rejects(signatures.setChairmanPrinted({ user, id: 1, printed: true, expectedRoundId: 10, expectedVersion: 3 }), { statusCode: 409 });
  status = 'APPROVED';
  await assert.rejects(signatures.setChairmanPrinted({ user, id: 1, printed: true, expectedRoundId: 10, expectedVersion: 4 }), { statusCode: 409 });
});

test('chairman file updates keep one file, protect stale lists and preserve workflow status', async t => {
  t.mock.method(reports, 'resolveScope', async actor => actor.id === 8 ? scope : { role: actor.role, userId: actor.id });
  t.mock.method(chairman, 'validate', async () => {});
  t.mock.method(chairman, 'list', async () => [{ id: 12 }, { id: 13 }]);
  const operations = [];
  const connection = {
    beginTransaction: async () => operations.push('begin'),
    commit: async () => operations.push('commit'),
    rollback: async () => operations.push('rollback'),
    release: () => {},
    query: async (sql, params) => {
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
      if (sql.includes('SELECT id, status, signed_file_id')) return [[{ id: 1, status: 'ACTIVE', signed_file_id: 11 }]];
      if (sql.includes('SELECT file_id FROM proposal_chairman_files')) return [[{ file_id: 11 }, { file_id: 12 }]];
      if (sql.includes('SELECT id FROM files')) return [[{ id: 12 }, { id: 13 }]];
      operations.push({ sql, params });
      return [{ affectedRows: 1 }];
    }
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  await assert.rejects(signatures.updateChairmanFiles({ user: { id: 2, role: 'SALES' }, id: 1, files: [12], expectedFiles: [11] }), { statusCode: 403 });
  await assert.rejects(signatures.updateChairmanFiles({ user, id: 1, files: [], expectedFiles: [11] }), /từ 1 đến 20/);
  await assert.rejects(signatures.updateChairmanFiles({ user, id: 1, files: [12, 13], expectedFiles: [11] }), { statusCode: 409 });
  await signatures.updateChairmanFiles({ user, id: 1, files: [12, 13], expectedFiles: [11, 12], replacements: [{ old_id: 11, new_id: 13 }] });
  assert.ok(operations.some(item => item.sql?.includes('proposal_report_documents') && item.params[0] === 13));
  assert.ok(operations.some(item => item.sql?.includes('SET signed_file_id') && item.params[0] === 12));
  assert.ok(operations.some(item => item.sql?.includes('proposal_activity_logs')));
  assert.ok(!operations.some(item => item.sql && /SET\s+status\s*=/i.test(item.sql)));
  assert.ok(operations.includes('commit'));
});
