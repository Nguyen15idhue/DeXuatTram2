const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const enabled = process.env.RUN_GRADING_SUPPLEMENT_INTEGRATION_TESTS === '1';

test('MySQL serializes grouped requests, version checks, and independent grading', { skip: !enabled }, async t => {
  if (!/^grading_test_[a-z0-9_]+$/.test(process.env.DB_NAME || '')) {
    throw new Error('Integration test requires a disposable database named grading_test_*');
  }
  const mysql = require('mysql2/promise');
  const setup = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME, multipleStatements: true
  });
  await setup.query(`
    CREATE TABLE IF NOT EXISTS station_proposals (
      id INT PRIMARY KEY, user_id INT, status VARCHAR(40), custom_data JSON, ma_de_xuat_gen VARCHAR(100),
      note TEXT, review_level INT, quy_hoach_score INT, quy_hoach_note TEXT,
      phap_ly_score INT, phap_ly_note TEXT, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB;
    CREATE TABLE IF NOT EXISTS users (id INT PRIMARY KEY, full_name VARCHAR(255)) ENGINE=InnoDB;
    CREATE TABLE IF NOT EXISTS proposal_requests (
      id INT AUTO_INCREMENT PRIMARY KEY, proposal_id INT NOT NULL, request_type VARCHAR(40),
      description TEXT, requested_by INT, previous_status VARCHAR(40), current_status VARCHAR(40),
      target_department VARCHAR(100), target_title VARCHAR(100), target_user_id INT,
      round_no INT, note TEXT, status VARCHAR(20), resolved_by INT, resolved_at DATETIME,
      resolution_note TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX (proposal_id, status)
    ) ENGINE=InnoDB;
  `);
  const migration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '257-grading-supplement-groups.sql'), 'utf8');
  await setup.query(migration);
  await setup.query(migration);
  const id = 820001;
  await setup.query('INSERT INTO station_proposals (id,user_id,status,custom_data) VALUES (?, ?, ?, ?)',
    [id, 9, 'GRADING', JSON.stringify({ legal_document: [1], dkkd_cccd_hkd: [2] })]);
  const pool = require('../src/utils/db');
  const grading = require('../src/modules/proposals/services/proposalGradingService');
  const grouped = require('../src/modules/proposals/services/gradingSupplement');
  const requests = require('../src/modules/proposals/services/proposalRequestService');
  const lifecycle = require('../src/modules/proposals/services/proposalLifecycle');
  const notifications = require('../src/modules/notifications/services/notificationService');
  t.mock.method(lifecycle, 'logActivity', async () => {});
  t.mock.method(lifecycle, 'notifyStepReceivers', async () => {});
  t.mock.method(notifications, 'getUserName', async () => 'Người chấm');
  t.mock.method(notifications, 'create', async () => {});
  const actor = { id: 1, role: 'SUPER_ADMIN' };
  const create = (department, reason) => grading.requestSupplement({ id, user: actor, gradeRole: 'BOTH', department, reason });
  try {
    const [qh, pl] = await Promise.all([create('QH', 'Bổ sung ảnh'), create('PL', 'Bổ sung hồ sơ')]);
    assert.equal(qh.requestId, pl.requestId);
    const [rows] = await setup.query('SELECT * FROM proposal_requests WHERE proposal_id=? AND status=?', [id, 'OPEN']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].grading_supplement_version, 2);
    assert.match(rows[0].description, /Quy hoạch: Bổ sung ảnh/);
    assert.match(rows[0].description, /Back Office \(Pháp lý\): Bổ sung hồ sơ/);
    await assert.rejects(() => requests.completeRequest(qh.requestId, {
      user: actor, resolutionNote: 'Đã bổ sung', expectedVersion: 1
    }), { statusCode: 409 });
    await requests.completeRequest(qh.requestId, { user: actor, resolutionNote: 'Đã bổ sung', expectedVersion: 2 });
    const next = await create('QH', 'Bổ sung thông tin mới');
    assert.notEqual(next.requestId, qh.requestId);
    const [blocked] = await setup.query(
      `SELECT ${grouped.blockedSql('QH')} AS qh, ${grouped.blockedSql('PL')} AS pl FROM station_proposals p WHERE p.id=?`, [id]
    );
    assert.equal(blocked[0].qh, 1);
    assert.equal(blocked[0].pl, 0);
    await assert.rejects(() => grading.updateGrading({
      id, userId: 1, userRole: 'SUPER_ADMIN', payload: { quy_hoach_score: 2 }
    }), { statusCode: 400 });
    const result = await grading.updateGrading({
      id, userId: 1, userRole: 'SUPER_ADMIN', payload: { phap_ly_score: 2 }
    });
    assert.equal(result.status, 'GRADING');
    const [proposals] = await setup.query('SELECT quy_hoach_score, phap_ly_score FROM station_proposals WHERE id=?', [id]);
    assert.equal(proposals[0].quy_hoach_score, null);
    assert.equal(proposals[0].phap_ly_score, 2);

    await requests.completeRequest(next.requestId, { user: actor, resolutionNote: 'Đã bổ sung', expectedVersion: 1 });
    await setup.query("UPDATE station_proposals SET status='RE_GRADING', quy_hoach_score=2, phap_ly_score=1 WHERE id=?", [id]);
    await setup.query(`INSERT INTO proposal_requests (proposal_id, request_type, target_department, target_title, status)
      VALUES (?, 'RE_GRADE', 'QH', 'Quy hoạch', 'OPEN'), (?, 'RE_GRADE', 'PL', 'Pháp lý', 'OPEN')`, [id, id]);
    await create('QH', 'Cần ảnh bổ sung để chấm lại');
    const regraded = await grading.updateGrading({
      id, userId: 1, userRole: 'SUPER_ADMIN', payload: { phap_ly_score: 2 }
    });
    assert.equal(regraded.status, 'RE_GRADING');
    const [regradeTasks] = await setup.query(
      "SELECT target_department, status FROM proposal_requests WHERE proposal_id=? AND request_type='RE_GRADE' ORDER BY id", [id]
    );
    assert.deepEqual(regradeTasks.map(item => [item.target_department, item.status]), [['QH', 'OPEN'], ['PL', 'DONE']]);

    await setup.query('DELETE FROM proposal_requests WHERE proposal_id=?', [id]);
    await setup.query("UPDATE station_proposals SET status='GDTTKD_EVALUATING', quy_hoach_score=NULL, phap_ly_score=NULL WHERE id=?", [id]);
    const grade = payload => grading.updateGrading({ id, userId: 1, userRole: 'SUPER_ADMIN', payload });
    await Promise.all([grade({ quy_hoach_score: 2 }), grade({ phap_ly_score: 1 })]);
    const [reviewTasks] = await setup.query(
      "SELECT note FROM proposal_requests WHERE proposal_id=? AND status='OPEN' AND target_title='Giám đốc Trung tâm Kinh doanh'", [id]
    );
    assert.equal(reviewTasks.length, 1);
    assert.match(reviewTasks[0].note, /Quy hoạch: 2\/3 · Pháp lý: 1\/3/);
  } finally {
    await setup.query('DELETE FROM proposal_requests WHERE proposal_id=?', [id]);
    await setup.query('DELETE FROM station_proposals WHERE id=?', [id]);
    await pool.end();
    await setup.end();
  }
});
