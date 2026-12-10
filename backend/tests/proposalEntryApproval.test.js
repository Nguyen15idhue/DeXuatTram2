const test = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../src/modules/proposals/services/proposalEntryApproval');
const pool = require('../src/utils/db');
const mysql = require('mysql2');
const lifecycle = require('../src/modules/proposals/services/proposalLifecycle');
const readiness = require('../src/modules/proposals/services/proposalEntryReadiness');
const grading = require('../src/modules/proposals/services/proposalGradingService');
const notifications = require('../src/modules/notifications/services/notificationService');

const user = (id, role, parent_id = null, title = '', status = 'ACTIVE') => ({
  id, role, parent_id, status, custom_data: { chuc_vu: title, department: 'Trung tâm KD miền Bắc' }
});
const users = [
  user(1, 'SUPER_ADMIN'), user(2, 'ADMIN'), user(3, 'SALES', null, 'Giám đốc Trung tâm Kinh doanh'),
  user(4, 'SALES', 3, 'Giám đốc Khu vực'), user(5, 'NPP', 4), user(6, 'CTV', 5),
  user(7, 'SALES', null, 'Giám đốc Khu vực'), user(8, 'CTV')
];

test('one manager in the actual ancestor chain or SUPER_ADMIN can approve', () => {
  for (const id of [1, 3, 4]) assert.equal(policy.canApprove(6, { id }, users), true);
  for (const id of [2, 5, 6, 7, 8]) assert.equal(policy.canApprove(6, { id }, users), false);
  assert.equal(policy.canApprove(5, { id: 4 }, users), true);
});

test('ADMIN fallback applies only when no active qualifying manager exists', () => {
  assert.equal(policy.canApprove(8, { id: 2 }, users), true);
  const locked = users.map((u) => [3, 4].includes(u.id) ? { ...u, status: 'LOCKED' } : u);
  assert.equal(policy.canApprove(6, { id: 2 }, locked), true);
  assert.equal(policy.canApprove(6, { id: 3 }, locked), false);
  assert.equal(policy.canApprove(6, { id: 4 }, locked), false);
});

test('a cycle and an inactive account cannot grant approval', () => {
  const cyclic = [user(10, 'CTV', 11), user(11, 'NPP', 10), user(12, 'ADMIN')];
  assert.deepEqual(policy.eligibleManagerIds(10, cyclic), []);
  assert.equal(policy.canApprove(10, { id: 12 }, cyclic), true);
});

test('entry approval and workflow transitions bind status, flags, ID and grading guards correctly', async (t) => {
  let proposal;
  let updateSql;
  const query = async (sql, params = []) => {
    if (sql.includes('FROM station_proposals WHERE id = ?') && sql.includes('SELECT id,')) return [[{ ...proposal }]];
    if (sql.includes('SELECT * FROM station_proposals WHERE id = ? FOR UPDATE')) return [[{ ...proposal }]];
    if (sql.includes('UPDATE station_proposals') && sql.includes('status = ?')) {
      assert.equal((sql.match(/\?/g) || []).length, params.length);
      updateSql = mysql.format(sql, params);
      assert.doesNotMatch(updateSql, /\?/);
      assert.match(updateSql, new RegExp(`WHERE id = 42 AND status = '${proposal.status}'`));
      proposal.status = params[0];
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('UPDATE proposal_requests')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected query: ${sql}`);
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'getConnection', async () => ({
    query, beginTransaction: async () => {}, commit: async () => {},
    rollback: async () => {}, release: () => {}
  }));
  t.mock.method(policy, 'loadUsers', async () => users);
  t.mock.method(readiness, 'check', async () => ({ complete: true, missing: [] }));
  t.mock.method(lifecycle, 'getDeadlineDates', async () => ({ supplement: null, transition: null, calendarId: null }));
  t.mock.method(lifecycle, 'notifyStepReceivers', async () => {});
  t.mock.method(lifecycle, 'logActivity', async () => {});
  t.mock.method(grading, 'syncNoteForProposal', async () => {});
  t.mock.method(grading, 'clearGradingNote', async () => {});
  t.mock.method(notifications, 'getUserName', async () => 'Quản lý');
  t.mock.method(notifications, 'create', async () => {});

  const run = async (from, to, opts = {}) => {
    proposal = { id: 42, user_id: 6, status: from, custom_data: {}, quy_hoach_score: 2, phap_ly_score: 3 };
    const result = await lifecycle.transition(42, to, { actorId: 4, actorRole: 'SALES', ...opts });
    assert.equal(result.status, to);
    assert.equal(proposal.status, to);
    return updateSql;
  };

  await run('PENDING', 'GRADING');
  let sql = await run('PROPOSAL_REPORT_CREATING', 'PROPOSAL_REPORT_REVIEWING');
  assert.match(sql, /signature_completed_at = CASE WHEN 'PROPOSAL_REPORT_REVIEWING' = 'SIGNATURE_PENDING'/);
  assert.match(sql, /paused_at = CASE WHEN 0 = 1/);
  sql = await run('PROPOSAL_REPORT_REVIEWING', 'SIGNATURE_PENDING');
  assert.match(sql, /signature_completed_at = CASE WHEN 'SIGNATURE_PENDING' = 'SIGNATURE_PENDING'/);
  sql = await run('GRADING', 'DESIGNING', { expectedGrading: { quyHoachScore: 2, phapLyScore: 3 } });
  assert.match(sql, /quy_hoach_score <=> 2 AND phap_ly_score <=> 3/);
  sql = await run('PAUSED', 'CANCELLED', { reason: 'Không tiếp tục' });
  assert.match(sql, /paused_from_status = CASE WHEN 1 = 1/);
  assert.match(sql, /paused_at = CASE WHEN 1 = 1/);
});

test.after(async () => pool.end());
