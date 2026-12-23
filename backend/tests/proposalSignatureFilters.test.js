const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const filters = require('../src/modules/proposals/trinh-ky/services/proposalSignatureFilterService');
const signatures = require('../src/modules/proposals/services/proposalSignatureService');
const reports = require('../src/modules/proposals/services/proposalReportService');
const dynamic = require('../src/modules/dynamic-data/services/dynamicUtils');
const milestones = require('../src/modules/documents/services/signatureMilestoneService');
const { deriveMilestones, recoverRounds, main: backfillMilestones } = require('../scripts/backfill-signature-milestones');
const fs = require('fs');
const path = require('path');
test.after(() => pool.end());

test('validates independent dates, selected IDs and quantity ranges instead of silently widening results', () => {
  for (const query of [
    { chairman_from: '2026-02-30' }, { created_from: '2026-12-02', created_to: '2026-12-01' },
    { signing_missing: '1', signing_from: '2026-12-01' }, { proposer_id: ['1', 'bad'] },
    { pole_min: '-1' }, { pole_min: '4', pole_max: '2' }, { printed: 'bad' },
    { signing_phase: ['DONE', 'bad'] }, { unknown_filter: 'value' },
    { committed_pole_type: { value: 'DC120Kw' } }, { committed_pole_type: 'x'.repeat(256) }
  ]) assert.throws(() => filters.validate(query), { statusCode: 400 });
  const valid = filters.validate({ created_from: '2024-02-29', proposer_id: ['1', '2'],
    signing_missing: '1', pole_min: '0' });
  assert.equal(valid.pole_min, 0);
  assert.equal(valid.signing_missing, true);
  assert.deepEqual(filters.validate({ committed_pole_type: [' DC120Kw ', 'AC, DC'] }).committed_pole_type,
    ['DC120Kw', 'AC, DC']);
});

test('validates signature sort criteria and priority instead of silently dropping junk', () => {
  for (const query of [
    { sort_by: 'bogus' }, { sort_order: 'sideways' }, { uu_tien: ['3'] },
    { sort_by: ['created_at', 'updated_at', 'signing_completed_at', 'chairman_uploaded_at'] },
    { unknown_sort: 'created_at' }
  ]) assert.throws(() => filters.validate(query), { statusCode: 400 });
  const valid = filters.validate({ sort_by: ['created_at', 'status_changed_at'], sort_order: 'oldest', uu_tien: ['1'] });
  assert.deepEqual(valid.sort_by, ['created_at', 'status_changed_at']);
  assert.equal(valid.sort_order, 'oldest');
  assert.deepEqual(valid.uu_tien, ['1']);
  const deduped = filters.validate({ sort_by: ['created_at', 'created_at', 'updated_at'] });
  assert.deepEqual(deduped.sort_by, ['created_at', 'updated_at']);
  assert.equal(deduped.sort_order, '');
  assert.deepEqual(filters.validate({}).sort_by, []);
});

test('only the all-signing tab adds the configured management-tree relationships to viewer scope', () => {
  const sql = {
    MY_CONFIG_SQL: 'my_configs',
    MY_PENDING_CONFIG_SQL: 'my_pending_configs',
    MY_COMPLETED_SQL: 'my_completed',
    CHAIRMAN_VISIBLE_SQL: 'chairman_visible',
    CHAIRMAN_PENDING_SQL: 'chairman_pending',
    CHAIRMAN_COMPLETED_SQL: 'chairman_completed'
  };
  const scope = { isManager: false, isFinance: false, userId: 7, signingAncestorIds: [20, 30] };
  const all = filters.tabScope(scope, 'all', sql);
  assert.match(all.where, /nguoi_phu_trach/);
  assert.match(all.where, /sales_quan_ly/);
  assert.match(all.where, /nguoi_de_xuat/);
  assert.deepEqual(all.params, [7, 7, 20, 30, 20, 30, 20, 30]);

  const pending = filters.tabScope(scope, 'pending', sql);
  assert.doesNotMatch(pending.where, /nguoi_phu_trach|sales_quan_ly|nguoi_de_xuat/);
});

test('pending tab includes other-chairman signature boxes only for TGD scope', () => {
  const sql = {
    MY_CONFIG_SQL: 'my_configs',
    MY_PENDING_CONFIG_SQL: 'my_pending_configs',
    MY_COMPLETED_SQL: 'my_completed',
    CHAIRMAN_VISIBLE_SQL: 'chairman_visible',
    CHAIRMAN_PENDING_SQL: 'chairman_pending',
    CHAIRMAN_COMPLETED_SQL: 'chairman_completed'
  };
  const tgd = filters.tabScope({ isManager: true, isFinance: false, isTgd: true, userId: 9 }, 'pending', sql);
  assert.match(tgd.where, /proposal_signature_configs s JOIN users su/);
  assert.match(tgd.where, /proposal_initial_signature_configs s JOIN users su/);
  assert.match(tgd.where, /pho tong giam doc/);
  assert.match(tgd.where, /my_pending_configs/);
  assert.deepEqual(tgd.params, [9, 9]);
  const signer = filters.tabScope({ isManager: false, isFinance: false, isTgd: false, userId: 9 }, 'pending', sql);
  assert.doesNotMatch(signer.where, /users su|tong giam doc/);
  assert.deepEqual(signer.params, [9, 9]);
});

test('records only completed rounds and never overwrites the first completion or chairman upload', async () => {
  let round = null;
  let counts = { total: 3, pending: 1 };
  const connection = {
    query: async (sql, params) => {
      if (sql.includes('COUNT(*) AS total')) return [[counts]];
      if (sql.startsWith('SELECT id')) return [round ? [{ id: 1 }] : []];
      if (sql.startsWith('INSERT')) { round = {}; return [{ insertId: 1 }]; }
      if (sql.includes('chairman_uploaded_at=COALESCE')) {
        round.chairman_uploaded_at ||= 'first-upload';
      } else if (sql.startsWith('UPDATE')) {
        if (!round.signing_completed_at) round.completion_source = params[0];
        round.signing_completed_at ||= 'first-completion';
      } else throw new Error(`Unexpected milestone query: ${sql}`);
      return [{ affectedRows: 1 }];
    }
  };
  await milestones.record(connection, 1, 'normal');
  assert.equal(round, null);
  counts = { total: 3, pending: 0 };
  await milestones.record(connection, 1, 'normal');
  await milestones.record(connection, 1, 'manual');
  await milestones.record(connection, 1, 'chairman');
  await milestones.record(connection, 1, 'chairman');
  assert.deepEqual(round, { completion_source: 'normal', signing_completed_at: 'first-completion',
    chairman_uploaded_at: 'first-upload' });
});

test('real MySQL: mixed signature collations preserve completion and rollback semantics', {
  skip: process.env.RUN_SIGNATURE_MILESTONE_SQL_TEST !== '1'
}, async () => {
  const connection = await pool.getConnection();
  const created = [];
  try {
    await connection.query(`CREATE TEMPORARY TABLE proposal_signature_configs (
      proposal_id INT NOT NULL,
      status ENUM('PENDING','SIGNED','CANCELLED') CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL
    ) ENGINE=InnoDB`);
    created.push('proposal_signature_configs');
    await connection.query(`CREATE TEMPORARY TABLE proposal_initial_signature_configs (
      proposal_id INT NOT NULL,
      status ENUM('PENDING','SIGNED','SKIPPED','CANCELLED') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL
    ) ENGINE=InnoDB`);
    created.push('proposal_initial_signature_configs');
    await connection.query(`CREATE TEMPORARY TABLE proposal_signature_rounds (
      id INT AUTO_INCREMENT PRIMARY KEY, proposal_id INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      signing_completed_at DATETIME NULL, completion_source VARCHAR(20) NULL, chairman_uploaded_at DATETIME NULL
    ) ENGINE=InnoDB`);
    created.push('proposal_signature_rounds');

    await connection.beginTransaction();
    await milestones.record(connection, 1000, 'normal');
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=1000'))[0].length, 0);
    await connection.query(`INSERT INTO proposal_signature_configs VALUES
      (1001,'PENDING'),(1001,'SIGNED'),(1001,'CANCELLED')`);
    await connection.query(`INSERT INTO proposal_initial_signature_configs VALUES
      (1001,'SKIPPED'),(1001,'CANCELLED')`);
    await milestones.record(connection, 1001, 'normal');
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=1001'))[0].length, 0);
    await connection.query("UPDATE proposal_signature_configs SET status='SIGNED' WHERE proposal_id=1001 AND status='PENDING'");
    await milestones.record(connection, 1001, 'normal');
    const [[completed]] = await connection.query(
      'SELECT signing_completed_at, completion_source FROM proposal_signature_rounds WHERE proposal_id=1001');
    assert.ok(completed.signing_completed_at);
    assert.equal(completed.completion_source, 'normal');
    await connection.query("UPDATE proposal_signature_rounds SET signing_completed_at='2026-01-02 03:04:05' WHERE proposal_id=1001");
    await milestones.record(connection, 1001, 'normal');
    const [[preserved]] = await connection.query(
      "SELECT DATE_FORMAT(signing_completed_at,'%Y-%m-%d %H:%i:%s') AS completed, completion_source FROM proposal_signature_rounds WHERE proposal_id=1001");
    assert.deepEqual(preserved, { completed: '2026-01-02 03:04:05', completion_source: 'normal' });
    await connection.rollback();
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=1001'))[0].length, 0);
    assert.equal((await connection.query('SELECT proposal_id FROM proposal_signature_configs WHERE proposal_id=1001'))[0].length, 0);

    await connection.beginTransaction();
    await connection.query("INSERT INTO proposal_initial_signature_configs VALUES (1002,'PENDING')");
    await milestones.record(connection, 1002, 'normal');
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=1002'))[0].length, 0);
    await connection.query("UPDATE proposal_initial_signature_configs SET status='SIGNED' WHERE proposal_id=1002");
    await milestones.record(connection, 1002, 'normal');
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=1002'))[0].length, 1);
    await connection.rollback();
  } finally {
    await connection.rollback();
    for (const table of created.reverse()) await connection.query(`DROP TEMPORARY TABLE \`${table}\``);
    connection.release();
  }
});

test('backfill stays within a round and never uses replacement uploads or incomplete signing as milestones', () => {
  const round = { created_at: '2026-11-01T00:00:00Z' };
  const next = { created_at: '2026-12-01T00:00:00Z' };
  const events = [
    { action: 'signed_file_uploaded', created_at: '2026-10-01T00:00:00Z' },
    { action: 'signed_file_uploaded', created_at: '2026-11-20T00:00:00Z' },
    { action: 'chairman_files_updated', created_at: '2026-11-21T00:00:00Z' },
    { action: 'signature_manually_completed', created_at: '2026-12-01T00:00:00Z' }
  ];
  const configs = [{ created_at: round.created_at, signed_at: '2026-11-05T00:00:00Z' },
    { created_at: round.created_at, signed_at: null }];
  const derived = deriveMilestones(round, next, events, configs, null);
  assert.equal(derived.signing_completed_at, null);
  assert.equal(derived.chairman_uploaded_at, '2026-11-20T00:00:00Z');
  configs[1].signed_at = '2026-11-07T00:00:00Z';
  assert.equal(deriveMilestones(round, next, events, configs, null).signing_completed_at, configs[1].signed_at);
  assert.equal(deriveMilestones(next, null, events, configs, null).completion_source, 'manual');
});

test('recovers pre-log signing batches and earlier rounds without mixing documents or incomplete initials', () => {
  const configured = { action: 'signature_configured', created_at: '2026-11-01T00:00:03Z',
    changed_fields: { signers: { new: '10' }, initial_signers: { new: '11' }, documents: { new: '30' } } };
  const events = [{ action: 'signature_configured', created_at: '2026-10-01T00:00:03Z' }, configured];
  const { rounds, ambiguous } = recoverRounds([{ id: 1, created_at: '2026-11-01T00:00:02Z',
    back_office_note: 'Approved' }], events, null);
  assert.equal(ambiguous, false);
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].id, null);
  assert.equal(rounds[1].id, 1);
  const configs = [
    { kind: 'primary', created_at: '2026-10-01T00:00:01Z', signed_at: '2026-10-05T00:00:00Z', user_id: 12, document_id: 29 },
    { kind: 'primary', created_at: '2026-11-01T00:00:01Z', signed_at: '2026-11-05T00:00:00Z', user_id: 10, document_id: 30 },
    { kind: 'initial', created_at: '2026-11-01T00:00:01Z', signed_at: '2026-11-07T00:00:00Z', user_id: 11, document_id: 30 }
  ];
  assert.equal(deriveMilestones(rounds[1], null, events, configs, null).signing_completed_at, configs[2].signed_at);
  configs[2].signed_at = null;
  assert.equal(deriveMilestones(rounds[1], null, events, configs, null).signing_completed_at, null);
  configs[2].signed_at = '2026-11-07T00:00:00Z';
  configured.changed_fields.documents.new = '31';
  assert.equal(deriveMilestones(rounds[1], null, events, configs, null).signing_completed_at, null);
  assert.equal(recoverRounds([], [configured, { ...configured }], null).ambiguous, true);
  assert.equal(recoverRounds([], [
    { action: 'signed_file_uploaded', created_at: '2026-10-01T00:00:00Z' },
    { action: 'signed_file_uploaded', created_at: '2026-11-01T00:00:00Z' }
  ], null).ambiguous, true);
});

test('real MySQL: complete catalogs preserve proposal scope and legacy milestones become date-filterable', {
  skip: process.env.RUN_SIGNATURE_FILTER_SQL_TEST !== '1'
}, async t => {
  const connection = await pool.getConnection();
  const database = `test_signature_filters_${Date.now()}`;
  const [[original]] = await connection.query('SELECT DATABASE() AS name');
  let lastList;
  t.mock.method(pool, 'query', (sql, params) => {
    if (/SELECT (f\.)?\* FROM filtered/.test(sql)) lastList = { sql, params };
    return connection.query(sql, params);
  });
  t.mock.method(reports, 'resolveScope', async user => ({
    role: user.role, userId: user.id, isAdmin: user.role === 'SUPER_ADMIN', isFinance: user.id === 20,
    isBackOffice: false, department: user.id === 20 ? 'Phòng Tài chính và Kế toán'
      : (user.id === 15 ? 'Ban Tổng Giám đốc' : ''),
    chucVu: user.id === 15 ? 'Tổng giám đốc' : undefined
  }));
  t.mock.method(dynamic, 'getFieldDefinitionsByEntity', async entity => entity === 'users'
    ? [{ key: 'department', options: [{ value: 'Unused', label: 'Configured unused department' },
      { value: 'Future', label: 'Future department' }] }]
    : [{ key: 'vung_mien', options: [{ value: 'Bac', label: 'Configured North' }, { value: 'Nam', label: 'South' }] }]);
  t.mock.method(dynamic, 'mergeData', row => row);
  try {
    await connection.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4`);
    await connection.query(`USE \`${database}\``);
    await connection.query(`CREATE TABLE users (id INT PRIMARY KEY,full_name VARCHAR(100),custom_data JSON,
      role VARCHAR(20) DEFAULT 'SALES',status VARCHAR(20) DEFAULT 'ACTIVE')`);
    await connection.query('CREATE TABLE data_lists (id INT PRIMARY KEY,name VARCHAR(100))');
    await connection.query(`CREATE TABLE data_list_rows (id INT AUTO_INCREMENT PRIMARY KEY,list_id INT,data JSON,
      parent_row_id INT,sort_order INT DEFAULT 0)`);
    await connection.query("INSERT INTO data_lists VALUES (1,'dm_tinh')");
    for (const name of ['Hà Nội', 'Cà Mau', ...Array.from({ length: 32 }, (_, i) => `Province ${i + 1}`)]) {
      await connection.query('INSERT INTO data_list_rows (list_id,data) VALUES (1,?)',
        [JSON.stringify({ ten_tinh: name, vung_mien: 'Bac' })]);
    }
    await connection.query("INSERT INTO data_lists VALUES (18,'dm_loai_tru')");
    for (const ten of ['DC120Kw', 'DC60Kw', 'AC, DC']) {
      await connection.query('INSERT INTO data_list_rows (list_id,data) VALUES (18,?)',
        [JSON.stringify({ ten, gia: 1000 })]);
    }
    await connection.query(`CREATE TABLE station_proposals (id INT PRIMARY KEY,user_id INT,status VARCHAR(40),
      signed_file_id INT,signature_completed_at DATETIME,ma_de_xuat_gen VARCHAR(30),owner_name VARCHAR(100),
      owner_phone VARCHAR(20),address VARCHAR(100),created_at DATETIME,updated_at DATETIME,custom_data JSON,chot_so_luong_tru JSON)`);
    await connection.query(`CREATE TABLE proposal_signature_configs (id INT AUTO_INCREMENT PRIMARY KEY,proposal_id INT,
      document_id INT,file_id INT,user_id INT,status VARCHAR(20),created_at DATETIME,signed_at DATETIME)`);
    await connection.query(`CREATE TABLE proposal_initial_signature_configs (id INT AUTO_INCREMENT PRIMARY KEY,proposal_id INT,
      user_id INT,document_id INT,file_id INT,status VARCHAR(20),created_at DATETIME,signed_at DATETIME)`);
    await connection.query(`CREATE TABLE proposal_signature_rounds (id INT AUTO_INCREMENT PRIMARY KEY,proposal_id INT,
      version INT,back_office_note TEXT,chairman_printed INT,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    await connection.query(`CREATE TABLE proposal_status_change_times (proposal_id INT PRIMARY KEY,
      status VARCHAR(40),changed_at DATETIME)`);
    const migration = fs.readFileSync(process.env.SIGNATURE_MIGRATION_PATH
      || path.join(__dirname, '..', '..', 'database', '265-proposal-signature-filter-milestones.sql'), 'utf8');
    for (let run = 0; run < 2; run++) {
      for (const statement of migration.split(';').filter(value => value.trim())) await connection.query(statement);
    }
    await connection.query(`CREATE TABLE proposal_activity_logs (id INT AUTO_INCREMENT PRIMARY KEY,proposal_id INT,
      to_status VARCHAR(40),from_status VARCHAR(40),action VARCHAR(40),created_at DATETIME,changed_fields JSON)`);
    await connection.query(`INSERT INTO users (id,full_name,custom_data) VALUES (1,'Creator',JSON_OBJECT('department','Other')),
      (10,'Proposer A',JSON_OBJECT('department','North')), (11,'Responsible B',JSON_OBJECT('department','South')),
      (12,'Manager C',JSON_OBJECT('department','North'))`);
    await connection.query(`INSERT INTO users VALUES (13,'Unused locked account',JSON_OBJECT('department','Unused'),'CTV','LOCKED'),
      (14,'Super administrator',JSON_OBJECT('department','Super'),'SUPER_ADMIN','ACTIVE')`);
    const custom = {
      mo_hinh_dau_tu: 'NQ_LK', province: 'Hà Nội', vung_mien: 'Bac',
      nguoi_de_xuat: { id: 10 }, nguoi_phu_trach: { id: 11 }, sales_quan_ly: { id: 12 },
      loai_tru_nq: [{ so_luong: 50 }], loai_tru_lk: [{ so_luong: 50 }]
    };
    const insert = async (id, status, chot, overrides = {}) => {
      await connection.query(`INSERT INTO station_proposals
        (id,user_id,status,signed_file_id,ma_de_xuat_gen,created_at,updated_at,custom_data,chot_so_luong_tru)
        VALUES (?,1,?,?,?, '2026-10-01 00:00:00','2026-12-01 10:00:00',?,?)`,
      [id, status, ['ACTIVE', 'APPROVED'].includes(status) ? id + 100 : null, `DX-${id}`,
        JSON.stringify({ ...custom, ...overrides }), chot === null ? null : JSON.stringify(chot)]);
    };
    await insert(1, 'ACTIVE', [{ mo_hinh: 'NQ', so_luong: 2, loai_tru: 'DC120Kw' },
      { mo_hinh: 'LK', so_luong: 3, loai_tru: { value: 'DC60Kw' } }],
      { province: ' Thành phố HÀ NỘI ' });
    await insert(2, 'APPROVED', null);
    await insert(3, 'SIGNATURE_PENDING', null, { nguoi_de_xuat: { id: 11 },
      loai_tru_nq: [{ so_luong: 50, loai_tru: 'DC120Kw' }] });
    await insert(4, 'SIGNATURE_PENDING', [{ mo_hinh: 'NQ', so_luong: 'bad', loai_tru: 'DC120Kw' }]);
    await insert(5, 'ACTIVE', null, { nguoi_de_xuat: { id: 11 } });
    await insert(6, 'SIGNATURE_PENDING', [], { mo_hinh_dau_tu: 'TDT', tdt_tru: [], so_luong_tru: null });
    await insert(7, 'ACTIVE', null, { nguoi_de_xuat: '', mo_hinh_dau_tu: 'NQ',
      loai_tru_nq: JSON.stringify({ rows: [{ so_luong: { value: '7' } }] }) });
    await insert(8, 'DEPLOYING', JSON.stringify([
      { mo_hinh: 'NQ', so_luong: 1, loai_tru: 'AC, DC' }, { mo_hinh: 'NQ', so_luong: 2, loai_tru: 'AC, DC' }
    ]));
    await connection.query(`UPDATE station_proposals SET signed_file_id=NULL WHERE id=8`);
    await connection.query(`INSERT INTO proposal_activity_logs (proposal_id,to_status,action,created_at)
      VALUES (8,'SIGNATURE_PENDING','signature_configured','2026-10-01 00:00:00')`);
    await connection.query(`INSERT INTO proposal_signature_configs (proposal_id,document_id,file_id,user_id,status)
      VALUES (1,1,1,10,'SIGNED'),(1,2,2,10,'SIGNED'),(3,3,3,10,'SIGNED'),(3,4,4,11,'PENDING'),
      (4,5,5,11,'PENDING'),(8,6,6,10,'CANCELLED')`);
    await connection.query(`INSERT INTO proposal_initial_signature_configs (proposal_id,user_id,status) VALUES (3,10,'PENDING')`);
    await connection.query(`INSERT INTO proposal_signature_rounds
      (id,proposal_id,version,back_office_note,chairman_printed,signing_completed_at,chairman_uploaded_at,completion_source) VALUES
      (1,1,1,NULL,1,'2026-11-01 10:00:00','2026-12-01 23:59:59','normal'),
      (2,2,1,NULL,0,'2026-11-02 10:00:00','2026-12-02 00:00:00','manual'),
      (3,7,1,NULL,NULL,'2026-11-01 10:00:00','2026-12-01 00:00:00','normal')`);
    const admin = { id: 1, role: 'SUPER_ADMIN' };
    const signer = { id: 10, role: 'SALES' };
    const list = (user, tab, selected = {}, page = 1, limit = 200) =>
      signatures.listProposals({ user, tab, filters: selected, page, limit });
    const combined = await list(admin, 'history', { signing_phase: 'CEO_SIGNED',
      proposer_department: 'North', proposer_id: '10', chairman_from: '2026-12-01', chairman_to: '2026-12-01',
      mo_hinh: 'NQ_LK', province: 'Hà Nội', pole_min: '5', pole_max: '5', nq_min: '2', lk_max: '3' }, 1, 1);
    assert.deepEqual(combined.proposals.map(row => row.id), [1]);
    assert.equal(combined.summary.total, 1);
    assert.equal(combined.summary.pole_total, 5);
    assert.equal(combined.proposals[0].user_id, 1);
    assert.equal(combined.proposals[0].proposer_name, 'Proposer A');
    assert.equal(combined.proposals[0].responsible_name, 'Responsible B');
    const history = await list(admin, 'history', {}, 1, 1);
    assert.equal(history.proposals.length, 1);
    assert.equal(history.summary.total, 8);
    assert.equal(history.summary.invalid_quantity_count, 1);
    assert.equal(history.summary.unknown_quantity_count, 1);
    const fallback = await list(admin, 'history', { proposer_id: '1', quantity_source: 'proposed' });
    assert.deepEqual(fallback.proposals.map(row => row.id), [7]);
    assert.equal(fallback.summary.pole_total, 7);
    const scoped = await list(signer, 'history');
    assert.deepEqual(scoped.proposals.map(row => row.id).sort(), [1, 3, 8]);
    const options = await signatures.getFilterOptions({ user: signer, tab: 'history' });
    assert.deepEqual(options.proposers.map(row => row.value).sort(), ['1', '10', '11', '12', '13']);
    assert.equal(options.proposers.some(row => row.label === 'Creator'), true);
    assert.equal(options.provinces.length, 34);
    assert.ok(options.provinces.some(row => row.value === 'Cà Mau'));
    assert.ok(options.proposerDepartments.some(row => row.value === 'Unused'));
    assert.equal(options.proposerDepartments.find(row => row.value === 'Unused').label, 'Configured unused department');
    assert.ok(options.proposerDepartments.some(row => row.value === 'Future'));
    assert.equal(options.regions.find(row => row.value === 'Bac').label, 'Configured North');
    assert.ok(options.regions.some(row => row.value === 'Nam'));
    assert.deepEqual(options.responsibles, options.proposers);
    assert.deepEqual(options.salesManagers, options.proposers);
    assert.deepEqual(options.committedPoleTypes.map(row => row.value).sort(), ['AC, DC', 'DC120Kw', 'DC60Kw']);
    assert.ok(options.committedPoleTypes.every(row => !Object.hasOwn(row, 'gia')));
    assert.equal((await signatures.getFilterOptions({ user: admin, tab: 'history' })).proposers.length, 6);
    await connection.query(`UPDATE station_proposals SET custom_data=JSON_SET(custom_data,'$.mo_hinh_dau_tu','legacy') WHERE id=8`);
    const legacyOptions = await signatures.getFilterOptions({ user: signer, tab: 'history' });
    assert.deepEqual(legacyOptions.models.map(row => row.value), ['NQ', 'LK', 'TDT', 'NQ_LK']);
    await connection.query(`UPDATE station_proposals SET custom_data=JSON_SET(custom_data,'$.mo_hinh_dau_tu','NQ_LK') WHERE id=8`);
    assert.deepEqual((await list(admin, 'all')).proposals.map(row => row.id).sort(), [2, 3, 4, 6]);
    assert.deepEqual((await list(signer, 'pending')).proposals.map(row => row.id), [3]);
    assert.deepEqual((await list(admin, 'history', { signing_phase: 'DOING' })).proposals.map(row => row.id), [3]);
    assert.deepEqual((await list(admin, 'history', { signing_missing: '1', quantity_source: 'invalid' })).proposals.map(row => row.id), [4]);
    assert.equal(await signatures.canReadHistory({ user: signer, id: 8 }), true);
    assert.equal(await signatures.canReadHistory({ user: signer, id: 5 }), false);
    const committedTypes = await list(admin, 'history', { committed_pole_type: ['DC120Kw', 'DC60Kw'] }, 1, 1);
    assert.equal(committedTypes.pagination.total, 2);
    assert.equal(committedTypes.summary.pole_total, 5);
    assert.equal(committedTypes.summary.invalid_quantity_count, 1);
    assert.deepEqual((await list(signer, 'history', { committed_pole_type: 'DC120Kw' })).proposals.map(row => row.id), [1]);
    assert.deepEqual((await list(admin, 'history', { committed_pole_type: 'DC60Kw', mo_hinh: 'NQ_LK' }))
      .proposals.map(row => row.id), [1]);
    assert.equal((await list(admin, 'history', { committed_pole_type: 'DC120Kw', mo_hinh: 'TDT' })).pagination.total, 0);
    const commaType = await list(admin, 'history', { committed_pole_type: 'AC, DC' });
    assert.deepEqual(commaType.proposals.map(row => row.id), [8]);
    assert.equal(commaType.summary.total, 1);
    assert.equal(commaType.summary.pole_total, 3);
    await connection.beginTransaction();
    await milestones.record(connection, 3, 'normal');
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=3'))[0].length, 0);
    await connection.query("UPDATE proposal_signature_configs SET status='SIGNED' WHERE proposal_id=3");
    await connection.query("UPDATE proposal_initial_signature_configs SET status='SIGNED' WHERE proposal_id=3");
    await milestones.record(connection, 3, 'normal');
    await milestones.record(connection, 3, 'chairman');
    const [[completed]] = await connection.query('SELECT * FROM proposal_signature_rounds WHERE proposal_id=3');
    assert.equal(completed.completion_source, 'normal');
    assert.ok(completed.signing_completed_at);
    assert.ok(completed.chairman_uploaded_at);
    await connection.rollback();
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=3'))[0].length, 0);
    const express = require('express');
    const controller = require('../src/modules/proposals/controllers/proposalSignatureController');
    const router = require('../src/modules/proposals/routes/proposalSignatures');
    assert.ok(router.stack.find(layer => layer.route?.path === '/filter-options'));
    const app = express();
    let requestUser = signer;
    app.use((req, res, next) => { req.user = requestUser; next(); });
    app.get('/api/admin/proposal-signatures', controller.list);
    app.get('/api/admin/proposal-signatures/filter-options', require('../src/middlewares/auth').requireProposalManager, controller.filterOptions);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const root = `http://127.0.0.1:${server.address().port}/api/admin/proposal-signatures`;
      const response = await fetch(`${root}?tab=history&proposer_id=10&proposer_id=11`);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.summary.total, 3);
      assert.equal(body.pagination.total, 3);
      const choices = await (await fetch(`${root}/filter-options?tab=history`)).json();
      assert.equal(choices.data.proposers.length, 5);
      t.mock.method(console, 'error', () => {});
      const invalid = await fetch(`${root}?tab=history&pole_min=-1`);
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).success, false);
      requestUser = { id: 10, role: 'MKT' };
      const deniedDirectory = await fetch(`${root}/filter-options?tab=history`);
      assert.equal(deniedDirectory.status, 403);
      assert.equal((await deniedDirectory.json()).success, false);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await connection.query(`INSERT INTO station_proposals
      (id,user_id,status,signed_file_id,ma_de_xuat_gen,created_at,updated_at,custom_data,chot_so_luong_tru)
      WITH RECURSIVE n AS (SELECT 100 AS id UNION ALL SELECT id+1 FROM n WHERE id<1099)
      SELECT id,1,'ACTIVE',id,CONCAT('PERF-',id),NOW(),NOW(),JSON_OBJECT('mo_hinh_dau_tu','NQ'),
        JSON_ARRAY(JSON_OBJECT('mo_hinh','NQ','so_luong',2)) FROM n`);
    const started = Date.now();
    const large = await list(admin, 'history', {}, 1, 20);
    const elapsed = Date.now() - started;
    assert.equal(large.pagination.total, 1008);
    assert.equal(large.proposals.length, 20);
    const [explain] = await connection.query(`EXPLAIN ${lastList.sql}`, lastList.params);
    assert.ok(explain.length);
    console.log(`[signature-filter SQL] 1008 proposals, list+summary=${elapsed}ms`);
    await connection.query(`INSERT INTO users (id,full_name,custom_data) VALUES
      (15,'Chair viewer',JSON_OBJECT('department','Ban Tổng Giám đốc','chuc_vu','Tổng giám đốc')),
      (16,'Chair signer',JSON_OBJECT('department','Ban Tổng Giám đốc','chuc_vu','Tổng giám đốc'))`);
    await insert(11, 'SIGNATURE_PENDING', null, { loai_uu_tien: '1' });
    await connection.query(`UPDATE station_proposals SET custom_data=JSON_SET(custom_data,'$.loai_uu_tien','2') WHERE id=6`);
    await connection.query(`INSERT INTO proposal_signature_configs (proposal_id,user_id,status) VALUES (11,16,'PENDING')`);
    await connection.query(`INSERT INTO proposal_initial_signature_configs (proposal_id,user_id,status) VALUES (6,16,'PENDING')`);
    await connection.query(`INSERT INTO proposal_status_change_times (proposal_id,status,changed_at) VALUES
      (3,'SIGNATURE_PENDING','2026-10-05 08:00:00'),(11,'SIGNATURE_PENDING','2026-10-06 09:00:00')`);
    const ids = rows => rows.map(row => row.id);
    const tgdPending = await list({ id: 15, role: 'SALES' }, 'pending');
    assert.deepEqual(ids(tgdPending.proposals), [6, 11]);
    assert.deepEqual(ids((await list(signer, 'pending')).proposals), [3]);
    assert.deepEqual(ids((await list(admin, 'pending')).proposals), []);
    const newestStatus = await list(admin, 'all', { sort_by: 'status_changed_at', sort_order: 'newest' });
    assert.deepEqual(ids(newestStatus.proposals), [11, 3, 6, 4, 2]);
    const oldestStatus = await list(admin, 'all', { sort_by: 'status_changed_at', sort_order: 'oldest' });
    assert.deepEqual(ids(oldestStatus.proposals), [3, 11, 6, 4, 2]);
    const multiSort = await list(admin, 'all',
      { sort_by: ['created_at', 'status_changed_at'], sort_order: 'newest' });
    assert.deepEqual(ids(multiSort.proposals), [11, 3, 6, 4, 2]);
    assert.deepEqual(ids((await list(admin, 'all',
      { sort_by: 'signing_completed_at', sort_order: 'newest' })).proposals), [2, 11, 6, 4, 3]);
    assert.deepEqual(ids((await list(admin, 'all', { uu_tien: '1' })).proposals), [11]);
    assert.deepEqual(ids((await list(admin, 'all', { uu_tien: '2' })).proposals), [6]);
    await connection.query(`INSERT INTO proposal_activity_logs (proposal_id,to_status,action,created_at)
      VALUES (8,'APPROVED','signed_file_uploaded','2026-11-20 00:00:00'),
      (8,'APPROVED','chairman_files_updated','2026-11-21 00:00:00')`);
    await insert(9, 'ACTIVE', null);
    await connection.query(`INSERT INTO proposal_signature_rounds (proposal_id,created_at) VALUES (9,'2026-11-04 10:00:00')`);
    await connection.query(`INSERT INTO proposal_signature_configs
      (proposal_id,document_id,file_id,user_id,status,created_at,signed_at) VALUES
      (9,8,8,10,'CANCELLED','2026-09-30 23:59:59','2026-10-03 10:00:00'),
      (9,9,9,10,'SIGNED','2026-11-01 10:00:00','2026-11-02 23:59:59'),
      (9,9,9,11,'SIGNED','2026-11-01 10:00:00','2026-11-02 23:59:59')`);
    await connection.query(`INSERT INTO proposal_initial_signature_configs
      (proposal_id,document_id,file_id,user_id,status,created_at,signed_at) VALUES
      (9,9,9,12,'SIGNED','2026-11-01 10:00:01','2026-11-03 23:59:59')`);
    for (const [date, primary, initials, document] of [
      ['2026-10-01 00:00:00', '10', '', '8'], ['2026-11-01 10:00:04', '10,11', '12', '9']
    ]) {
      await connection.query(`INSERT INTO proposal_activity_logs (proposal_id,action,created_at,changed_fields)
        VALUES (9,'signature_configured',?,?)`, [date, JSON.stringify({
        signers: { new: primary }, initial_signers: { new: initials }, documents: { new: document }
      })]);
    }
    await connection.query(`INSERT INTO proposal_activity_logs (proposal_id,action,created_at)
      VALUES (9,'signed_file_uploaded','2026-11-05 23:59:59'),
      (9,'chairman_files_updated','2026-11-06 10:00:00')`);
    t.mock.method(pool, 'getConnection', async () => ({
      query: connection.query.bind(connection), beginTransaction: connection.beginTransaction.bind(connection),
      commit: connection.commit.bind(connection), rollback: connection.rollback.bind(connection), release: () => {}
    }));
    await backfillMilestones({ apply: false });
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=8'))[0].length, 0);
    const applied = await backfillMilestones({ apply: true });
    assert.ok(applied.updated >= 2);
    const repeated = await backfillMilestones({ apply: true });
    assert.equal(repeated.updated, 0);
    assert.equal(repeated.created, 0);
    const [recovered] = await connection.query(`SELECT signing_completed_at,
      DATE_FORMAT(chairman_uploaded_at,'%Y-%m-%d') AS uploaded FROM proposal_signature_rounds WHERE proposal_id=8`);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].uploaded, '2026-11-20');
    assert.equal(recovered[0].signing_completed_at, null);
    const repaired = await list(admin, 'history', { signing_from: '2026-11-03', signing_to: '2026-11-03',
      chairman_from: '2026-11-05', chairman_to: '2026-11-05' });
    assert.deepEqual(repaired.proposals.map(row => row.id), [9]);
    assert.equal(repaired.proposals[0].completion_source, 'normal');
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=9'))[0].length, 2);
    await insert(10, 'ACTIVE', null);
    await connection.query(`INSERT INTO proposal_activity_logs (proposal_id,action,created_at)
      VALUES (10,'signed_file_uploaded','2026-11-10 10:00:00')`);
    let failUpdate = true;
    t.mock.method(pool, 'getConnection', async () => ({
      query: (sql, params) => {
        if (failUpdate && sql.startsWith('UPDATE proposal_signature_rounds')) throw new Error('Fixture milestone write failure');
        return connection.query(sql, params);
      },
      beginTransaction: connection.beginTransaction.bind(connection), commit: connection.commit.bind(connection),
      rollback: connection.rollback.bind(connection), release: () => {}
    }));
    await assert.rejects(backfillMilestones({ apply: true }), /Fixture milestone write failure/);
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=10'))[0].length, 0);
    failUpdate = false;
    await backfillMilestones({ apply: true });
    assert.equal((await connection.query('SELECT id FROM proposal_signature_rounds WHERE proposal_id=10'))[0].length, 1);
  } finally {
    await connection.query(`USE \`${original.name}\``);
    await connection.query(`DROP DATABASE \`${database}\``);
    connection.release();
  }
});
