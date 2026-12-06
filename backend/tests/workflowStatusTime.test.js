const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const { attachProposalStatusTimes } = require('../src/services/workflowStatusTimeService');

test.after(() => pool.end());

test('attaches times by proposal id and does not apply a newer status time to a stale list row', async t => {
  const query = t.mock.method(pool, 'query', async (_sql, params) => {
    assert.deepEqual(params, [[10, 11]]);
    return [[
      { id: 10, status: 'PENDING', status_started_at: '2026-12-01T10:00:00+07:00', status_started_estimated: 1 },
      { id: 11, status: 'APPROVED', status_started_at: '2026-12-02T10:00:00+07:00', status_started_estimated: 0 }
    ]];
  });
  const rows = await attachProposalStatusTimes([
    { proposal_id: 10, proposal_status: 'PENDING' },
    { proposal_id: 10, proposal_status: 'PENDING' },
    { proposal_id: 11, proposal_status: 'REVIEWING' }
  ], { idKey: 'proposal_id', statusKey: 'proposal_status' });
  assert.equal(query.mock.callCount(), 1);
  assert.equal(rows[0].status_started_estimated, true);
  assert.equal(rows[1].status_started_at, '2026-12-01T10:00:00+07:00');
  assert.equal(rows[2].status_started_at, null);
});

test('does not query for an empty list and propagates database failures', async t => {
  const query = t.mock.method(pool, 'query', async () => { throw new Error('database unavailable'); });
  assert.deepEqual(await attachProposalStatusTimes([]), []);
  assert.equal(query.mock.callCount(), 0);
  await assert.rejects(attachProposalStatusTimes([{ id: 1, status: 'PENDING' }]), /database unavailable/);
});

test('elapsed time uses full hours below 24 and full days thereafter', async () => {
  const { formatWorkflowElapsed } = await import('../../frontend/src/utils/workflowElapsed.js');
  const start = '2026-12-01T23:00:00+07:00';
  const time = Date.parse(start);
  assert.equal(formatWorkflowElapsed(start, time + 23 * 3600000 + 59 * 60000), '23 giờ');
  assert.equal(formatWorkflowElapsed(start, time + 24 * 3600000), '1 ngày');
  assert.equal(formatWorkflowElapsed(start, time + 49 * 3600000), '2 ngày');
  assert.equal(formatWorkflowElapsed('2026-12-01 23:00:00', time + 3600000), '1 giờ');
  assert.equal(formatWorkflowElapsed(start, time - 1), null);
  assert.equal(formatWorkflowElapsed('invalid', time), null);
});

test('real MySQL resolves recorded, historical and estimated proposal times', {
  skip: process.env.RUN_WORKFLOW_STATUS_SQL_TEST !== '1'
}, async t => {
  const connection = await pool.getConnection();
  const created = [];
  try {
    await connection.query(`CREATE TEMPORARY TABLE station_proposals (
      id INT PRIMARY KEY, status VARCHAR(50) COLLATE utf8mb4_0900_ai_ci,
      created_at DATETIME NOT NULL
    ) ENGINE=InnoDB`);
    created.push('station_proposals');
    await connection.query(`CREATE TEMPORARY TABLE proposal_status_change_times (
      proposal_id INT PRIMARY KEY, status VARCHAR(50) COLLATE utf8mb4_unicode_ci, changed_at DATETIME
    ) ENGINE=InnoDB`);
    created.push('proposal_status_change_times');
    await connection.query(`CREATE TEMPORARY TABLE proposal_activity_logs (
      id INT PRIMARY KEY, proposal_id INT, action VARCHAR(50),
      from_status VARCHAR(50), to_status VARCHAR(50) COLLATE utf8mb4_unicode_ci, created_at DATETIME
    ) ENGINE=InnoDB`);
    created.push('proposal_activity_logs');
    await connection.query('CREATE TEMPORARY TABLE proposal_activity_logs_latest LIKE proposal_activity_logs');
    created.push('proposal_activity_logs_latest');
    await connection.query(`INSERT INTO station_proposals VALUES
      (1,'PENDING','2026-01-01 10:00:00'),(2,'GRADING','2026-01-01 10:00:00'),
      (3,'APPROVED','2026-01-01 10:00:00'),(4,'PENDING','2026-01-01 10:00:00')`);
    await connection.query("INSERT INTO proposal_status_change_times VALUES (1,'PENDING','2026-02-01 11:00:00')");
    await connection.query(`INSERT INTO proposal_activity_logs VALUES
      (1,2,'status_change','PENDING','GRADING','2026-03-01 12:00:00'),
      (2,3,'status_change','PENDING','GRADING','2026-03-01 12:00:00'),
      (3,3,'status_change','GRADING','REVIEWING','2026-04-01 12:00:00')`);
    await connection.query('INSERT INTO proposal_activity_logs_latest SELECT * FROM proposal_activity_logs');
    t.mock.method(pool, 'query', (sql, params) => connection.query(
      sql.replace('FROM proposal_activity_logs log', 'FROM proposal_activity_logs_latest log'), params
    ));
    const rows = await attachProposalStatusTimes([
      { id: 1, status: 'PENDING' }, { id: 2, status: 'GRADING' },
      { id: 3, status: 'APPROVED' }, { id: 4, status: 'PENDING' }
    ]);
    assert.deepEqual(rows.map(row => [row.status_started_at, row.status_started_estimated]), [
      ['2026-02-01T11:00:00+07:00', false], ['2026-03-01T12:00:00+07:00', false],
      ['2026-01-01T10:00:00+07:00', true], ['2026-01-01T10:00:00+07:00', true]
    ]);
  } finally {
    for (const table of created.reverse()) await connection.query(`DROP TEMPORARY TABLE \`${table}\``);
    connection.release();
  }
});
