const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const pool = require('../src/utils/db');
const { attachProposalStatusTimes } = require('../src/modules/charging-stations/services/workflowStatusTimeService');
const { attachMapStatusTimes } = require('../src/modules/charging-stations/services/mapWorkflowStatusTimeService');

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

test('map status uses the displayed phase and never predates the proposal transition', async t => {
  const proposalTime = '2026-12-03T10:00:00+07:00';
  const older = '2026-12-02T10:00:00+07:00';
  const newer = '2026-12-04T10:00:00+07:00';
  t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM station_proposals p')) return [[
      ...[1, 2, 3, 4, 5, 6, 7].map(id => ({
        id, status: 'DEPLOYING', status_started_at: proposalTime, status_started_estimated: 0
      })),
      { id: 8, status: 'GRADING', status_started_at: older, status_started_estimated: 1 }
    ]];
    return [[
      { proposal_id: 1, proposal_status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DOING', phase_started_at: older },
      { proposal_id: 2, proposal_status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE', phase_started_at: newer },
      { proposal_id: 3, proposal_status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE', on_started_at: older, phase_log_at: newer, phase_log_status: 'DONE' },
      { proposal_id: 4, proposal_status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE', on_started_at: older, phase_log_at: newer, phase_log_status: 'NOT', created_at: older },
      { proposal_id: 5, proposal_status: 'DEPLOYING', on_workflow_status: 'INSTALLING', on_contract_status: 'DONE', on_started_at: newer },
      { proposal_id: 6, proposal_status: 'DEPLOYING', on_workflow_status: 'INSTALLING', on_contract_status: 'DONE', created_at: older },
      { proposal_id: 7, proposal_status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE', phase_started_at: newer }
    ]];
  });
  const rows = await attachMapStatusTimes([
    ...[1, 2, 3, 4, 5, 6, 7].map(id => ({
      id, status: 'DEPLOYING', on_workflow_status: id === 5 || id === 6 ? 'INSTALLING' : 'ONBOARDING',
      on_contract_status: id === 1 || id === 7 ? 'DOING' : 'DONE'
    })),
    { id: 8, status: 'GRADING' }
  ]);
  assert.deepEqual(rows.map(row => [row.map_status_started_at, row.map_status_started_estimated]), [
    [proposalTime, false], [newer, false], [newer, false], [proposalTime, true],
    [newer, false], [proposalTime, true], [null, false], [older, true]
  ]);
});

test('map status preserves unknown times on status races and propagates ON query errors', async t => {
  const query = t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM station_proposals p')) return [[{
      id: 1, status: 'REVIEWING', status_started_at: '2026-12-01T10:00:00+07:00', status_started_estimated: 0
    }]];
    return [[{ proposal_id: 1, proposal_status: 'DEPLOYING', on_workflow_status: 'INSTALLING', on_contract_status: 'DONE' }]];
  });
  const rows = [{ id: 1, status: 'DEPLOYING', on_workflow_status: 'INSTALLING', on_contract_status: 'DONE' }];
  assert.equal((await attachMapStatusTimes(rows))[0].map_status_started_at, null);
  query.mock.mockImplementation(async sql => {
    if (sql.includes('FROM station_proposals p')) return [[{ id: 1, status: 'DEPLOYING', status_started_at: '2026-12-01T10:00:00+07:00' }]];
    throw new Error('ON query failed');
  });
  await assert.rejects(attachMapStatusTimes(rows), /ON query failed/);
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

test('real MySQL tracks map phases and resolves legacy logs without modifying existing rows', {
  skip: process.env.RUN_MAP_WORKFLOW_SQL_TEST !== '1'
}, async t => {
  const connection = await pool.getConnection();
  const [[original]] = await connection.query('SELECT DATABASE() AS name');
  const db = `test_map_workflow_${crypto.randomBytes(8).toString('hex')}`;
  let created = false;
  const migrate = async filename => {
    const sql = fs.readFileSync(path.join(__dirname, '../../database', filename), 'utf8');
    const sections = sql.split(/DELIMITER (?:\$\$|;)\s*\r?\n/);
    for (let i = 0; i < sections.length; i++) {
      if (i % 2) await connection.query(sections[i].replace(/\$\$\s*$/, '').trim());
      else for (const statement of sections[i].split(';').map(value => value.trim()).filter(Boolean)) await connection.query(statement);
    }
  };
  try {
    await connection.query(`CREATE DATABASE \`${db}\``);
    created = true;
    await connection.query(`USE \`${db}\``);
    await connection.query("CREATE TABLE station_proposals (id INT PRIMARY KEY, status VARCHAR(50), created_at DATETIME)");
    await connection.query("CREATE TABLE proposal_status_change_times (proposal_id INT PRIMARY KEY, status VARCHAR(50), changed_at DATETIME)");
    await connection.query("CREATE TABLE proposal_activity_logs (id INT PRIMARY KEY, proposal_id INT, action VARCHAR(50), from_status VARCHAR(50), to_status VARCHAR(50), created_at DATETIME, KEY idx_proposal_time (proposal_id, created_at))");
    await connection.query("CREATE TABLE charging_stations (id INT PRIMARY KEY, proposal_id INT, status VARCHAR(30), contract_status VARCHAR(30), created_at DATETIME, note VARCHAR(30))");
    await connection.query("CREATE TABLE charging_station_activity_logs (id INT PRIMARY KEY, charging_station_id INT, action VARCHAR(50), from_status VARCHAR(30), to_status VARCHAR(30), changed_fields JSON, created_at DATETIME, KEY idx_station_time (charging_station_id, created_at))");
    await connection.query("INSERT INTO station_proposals VALUES (1,'DEPLOYING','2026-01-01'),(2,'DEPLOYING','2026-01-01'),(3,'DEPLOYING','2026-01-01')");
    await connection.query("INSERT INTO proposal_status_change_times VALUES (1,'DEPLOYING','2026-02-01'),(2,'DEPLOYING','2026-02-01'),(3,'DEPLOYING','2026-02-01')");
    await connection.query("INSERT INTO charging_stations VALUES (1,1,'ONBOARDING','DONE','2026-01-01',NULL),(2,2,'ONBOARDING','DONE','2026-01-01',NULL)");
    await connection.query(`INSERT INTO charging_station_activity_logs VALUES
      (1,1,'status_changed','DELIVERING','ONBOARDING',NULL,'2026-03-01'),
      (2,1,'contract_completed',NULL,NULL,'{"contract_status":{"old":"DOING","new":"DONE"}}','2026-04-01'),
      (3,1,'contract_completed',NULL,NULL,'{"contract_status":{"old":"DONE","new":"DONE"}}','2026-05-01')`);
    await migrate('266-charging-station-status-start.sql');
    await migrate('267-map-onboarding-phase-start.sql');
    await migrate('267-map-onboarding-phase-start.sql');
    const [[oldRow]] = await connection.query('SELECT map_onboarding_started_at FROM charging_stations WHERE id=1');
    assert.equal(oldRow.map_onboarding_started_at, null);
    await connection.query("INSERT INTO charging_stations (id,proposal_id,status,contract_status,created_at) VALUES (3,3,'ONBOARDING','NOT',NOW())");
    await connection.query("UPDATE charging_stations SET map_onboarding_started_at='2026-01-02 03:04:05' WHERE id=3");
    await connection.query("UPDATE charging_stations SET contract_status='DOING',note='same phase' WHERE id=3");
    let [[phase]] = await connection.query("SELECT DATE_FORMAT(map_onboarding_started_at,'%Y-%m-%d %H:%i:%s') AS started FROM charging_stations WHERE id=3");
    assert.equal(phase.started, '2026-01-02 03:04:05');
    await connection.beginTransaction();
    await connection.query("UPDATE charging_stations SET contract_status='DONE' WHERE id=3");
    [[phase]] = await connection.query("SELECT ABS(TIMESTAMPDIFF(SECOND,map_onboarding_started_at,NOW())) AS delta FROM charging_stations WHERE id=3");
    assert.ok(phase.delta < 5);
    await connection.rollback();
    [[phase]] = await connection.query("SELECT DATE_FORMAT(map_onboarding_started_at,'%Y-%m-%d %H:%i:%s') AS started FROM charging_stations WHERE id=3");
    assert.equal(phase.started, '2026-01-02 03:04:05');
    await connection.query("UPDATE charging_stations SET contract_status='DONE' WHERE id=3");
    await connection.query("UPDATE charging_stations SET map_onboarding_started_at='2026-01-02 03:04:05' WHERE id=3");
    await connection.query("UPDATE charging_stations SET contract_status='NOT' WHERE id=3");
    [[phase]] = await connection.query("SELECT ABS(TIMESTAMPDIFF(SECOND,map_onboarding_started_at,NOW())) AS delta FROM charging_stations WHERE id=3");
    assert.ok(phase.delta < 5);
    await connection.query("UPDATE charging_stations SET status='DELIVERING' WHERE id=3");
    await connection.query("UPDATE charging_stations SET map_onboarding_started_at='2026-01-02 03:04:05' WHERE id=3");
    await connection.query("UPDATE charging_stations SET status='ONBOARDING' WHERE id=3");
    [[phase]] = await connection.query("SELECT ABS(TIMESTAMPDIFF(SECOND,map_onboarding_started_at,NOW())) AS delta FROM charging_stations WHERE id=3");
    assert.ok(phase.delta < 5);
    t.mock.method(pool, 'query', (sql, params) => connection.query(sql, params));
    const rows = await attachMapStatusTimes([
      { id: 1, status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE' },
      { id: 2, status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE' }
    ]);
    assert.deepEqual(rows.map(row => [row.map_status_started_at, row.map_status_started_estimated]), [
      ['2026-04-01T00:00:00+07:00', false], ['2026-02-01T00:00:00+07:00', true]
    ]);
    if (process.env.RUN_MAP_WORKFLOW_PERF_TEST === '1') {
      const count = 20000;
      const ids = Array.from({ length: count }, (_, i) => i + 100);
      await connection.query("INSERT INTO station_proposals (id,status,created_at) VALUES ?", [ids.map(id => [id, 'DEPLOYING', '2026-01-01'])]);
      await connection.query("INSERT INTO proposal_status_change_times (proposal_id,status,changed_at) VALUES ?", [ids.map(id => [id, 'DEPLOYING', '2026-02-01'])]);
      await connection.query("INSERT INTO charging_stations (id,proposal_id,status,contract_status,created_at) VALUES ?", [ids.map(id => [id, id, 'ONBOARDING', 'DONE', '2026-01-01'])]);
      await connection.query('UPDATE charging_stations SET status_started_at=NULL, map_onboarding_started_at=NULL WHERE id>=100');
      await connection.query("INSERT INTO charging_station_activity_logs (id,charging_station_id,action,from_status,to_status,changed_fields,created_at) VALUES ?", [
        ids.flatMap(id => [
          [id * 2, id, 'status_changed', 'DELIVERING', 'ONBOARDING', null, '2026-03-01'],
          [id * 2 + 1, id, 'contract_completed', null, null, JSON.stringify({ contract_status: { old: 'DOING', new: 'DONE' } }), '2026-04-01']
        ])
      ]);
      const input = ids.map(id => ({ id, status: 'DEPLOYING', on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE' }));
      const start = Date.now();
      const result = await attachMapStatusTimes(input);
      const elapsed = Date.now() - start;
      assert.equal(result.length, count);
      assert.equal(result.at(-1).map_status_started_at, '2026-04-01T00:00:00+07:00');
      console.log(`Map status time: ${count} legacy ON records in ${elapsed} ms`);
    }
  } finally {
    if (original.name) await connection.query(`USE \`${original.name}\``);
    if (created) await connection.query(`DROP DATABASE \`${db}\``);
    connection.release();
  }
});
