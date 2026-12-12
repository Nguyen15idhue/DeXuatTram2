const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const pool = require('../src/utils/db');
const service = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditReadService');
const writeService = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditWriteService');
const detailEditConcurrency = require('../src/modules/proposals/services/proposalDetailEditConcurrency');
const requests = require('../src/modules/proposals/services/proposalRequestService');

test.after(() => pool.end());

test('reads one MySQL snapshot and writes against the latest committed row atomically', {
  skip: process.env.RUN_DETAIL_EDIT_SQL_TEST !== '1'
}, async t => {
  if (!/^detail_edit_test_[a-z0-9_]+$/.test(process.env.DB_NAME || '')) {
    throw new Error('DB_NAME phải là database thử nghiệm detail_edit_test_*');
  }
  const options = {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    charset: 'utf8mb4'
  };
  const admin = await mysql.createConnection(options);
  const database = `detail_edit_test_${Date.now()}_${process.pid}`;
  let fixture;
  let created = false;
  try {
    await admin.query(`CREATE DATABASE \`${database}\``);
    created = true;
    fixture = mysql.createPool({ ...options, database, connectionLimit: 4 });
    await fixture.query(`CREATE TABLE station_proposals (
      id INT PRIMARY KEY, user_id INT NULL, description TEXT, address VARCHAR(255), land_type VARCHAR(100), custom_data JSON,
      chot_so_luong_tru JSON, tong_gia_tri_chot DECIMAL(18,2),
      ma_de_xuat_gen VARCHAR(50) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.ma_de_xuat'))) STORED,
      UNIQUE KEY uq_proposals_ma_de_xuat (ma_de_xuat_gen)
    ) ENGINE=InnoDB`);
    await fixture.query('CREATE TABLE proposal_sequences (prefix VARCHAR(20) PRIMARY KEY, last_number INT NOT NULL) ENGINE=InnoDB');
    await fixture.query("CREATE TABLE users (id INT PRIMARY KEY, role VARCHAR(30), status VARCHAR(20), token_version INT) ENGINE=InnoDB");
    await fixture.query(`CREATE TABLE proposal_detail_edit_audits (
      id INT PRIMARY KEY AUTO_INCREMENT, proposal_id INT, actor_id INT, actor_role VARCHAR(30),
      reason TEXT, changes JSON
    ) ENGINE=InnoDB`);
    await fixture.query(`CREATE TABLE field_definitions (
      id INT PRIMARY KEY, entity VARCHAR(100), \`key\` VARCHAR(100), label VARCHAR(100),
      source_type VARCHAR(20), type VARCHAR(20), required TINYINT NOT NULL DEFAULT 0,
      \`options\` JSON, data_list_id INT, data_list_column VARCHAR(100), parent_field VARCHAR(100), source_config JSON
    ) ENGINE=InnoDB`);
    await fixture.query('CREATE TABLE data_list_rows (id INT PRIMARY KEY, list_id INT, data JSON) ENGINE=InnoDB');
    await fixture.query(`CREATE TABLE proposal_requests (
      id INT PRIMARY KEY AUTO_INCREMENT, proposal_id INT, value VARCHAR(100), request_type VARCHAR(30),
      status VARCHAR(20), target_user_id INT, target_title VARCHAR(100), target_department VARCHAR(100),
      description TEXT, requested_by INT, previous_status VARCHAR(30), current_status VARCHAR(30),
      round_no INT, note TEXT, resolved_by INT, resolved_at DATETIME, resolution_note TEXT, KEY (proposal_id)
    ) ENGINE=InnoDB`);
    const proposalTables = ['proposal_report_documents', 'proposal_document_recoveries', 'proposal_chairman_files',
      'proposal_signature_configs', 'proposal_initial_signature_configs', 'proposal_signature_rounds'];
    for (const table of proposalTables) {
      await fixture.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, proposal_id INT, value VARCHAR(100), KEY (proposal_id)) ENGINE=InnoDB`);
    }
    await fixture.query('CREATE TABLE proposal_status_change_times (proposal_id INT PRIMARY KEY, value VARCHAR(100)) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE charging_stations (id INT PRIMARY KEY, proposal_id INT UNIQUE) ENGINE=InnoDB');
    const stationTables = ['charging_station_commitments', 'charging_station_deployments', 'charging_station_invoices',
      'charging_station_fulfillment_events', 'charging_station_contract_files', 'warehouse_exports', 'warehouse_imports'];
    for (const table of stationTables) {
      await fixture.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, charging_station_id INT, value VARCHAR(100), KEY (charging_station_id)) ENGINE=InnoDB`);
    }
    await fixture.query('CREATE TABLE warehouse_export_items (id INT PRIMARY KEY, export_id INT, value VARCHAR(100), KEY (export_id)) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE warehouse_import_items (id INT PRIMARY KEY, import_id INT, KEY (import_id)) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE charging_station_acceptance_documents (id INT PRIMARY KEY, deployment_id INT, KEY (deployment_id)) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE charging_station_acceptance_images (id INT PRIMARY KEY, acceptance_document_id INT, KEY (acceptance_document_id)) ENGINE=InnoDB');
    await fixture.query('CREATE TABLE historical_on_import_managed_shipments (export_id INT PRIMARY KEY) ENGINE=InnoDB');
    await fixture.query(`INSERT INTO station_proposals (id, description, custom_data) VALUES
      (1, 'old', '{"ma_de_xuat":"TEST","legacy":"preserve","zero":0}'),
      (2, 'other', '{"ma_de_xuat":"EXISTING"}')`);
    await fixture.query("INSERT INTO users VALUES (2, 'SUPER_ADMIN', 'ACTIVE', 4)");
    await fixture.query(`INSERT INTO field_definitions (id, entity, \`key\`, label, source_type, type, required) VALUES
      (1, 'station_proposals', 'description', 'Mô tả', 'fixed', 'text', 0),
      (2, 'station_proposals', 'legacy', 'Ghi chú', 'json', 'text', 1),
      (3, 'station_proposals', 'zero', 'Giá trị', 'json', 'number', 0),
      (4, 'station_proposals', 'ngay', 'Ngày', 'json', 'date', 0),
      (5, 'station_proposals', 'nhan_su', 'Nhân sự', 'json', 'user', 0)`);
    await fixture.query(`INSERT INTO field_definitions
      (id, entity, \`key\`, label, source_type, type, required, \`options\`, data_list_id, data_list_column, parent_field)
      VALUES (6, 'station_proposals', 'vung', 'Vùng', 'json', 'select', 1, ?, NULL, NULL, NULL),
      (7, 'station_proposals', 'tinh', 'Tỉnh', 'json', 'select', 1, NULL, 1, 'ten', 'vung')`,
    [JSON.stringify([{ value: 'Bắc' }, { value: 'Nam' }])]);
    await fixture.query(`INSERT INTO field_definitions
      (id, entity, \`key\`, label, source_type, type, required, source_config)
      VALUES (8, 'station_proposals', 'chi_phi', 'Chi phí', 'json', 'table', 0, ?)`,
    [JSON.stringify({ max_rows: 5, columns: [
      { key: 'ten', column_type: 'select', required: true, data_list_id: 1, data_list_column: 'ten' },
      { key: 'tien', column_type: 'number', required: true }
    ] })]);
    await fixture.query(`INSERT INTO field_definitions
      (id, entity, \`key\`, label, source_type, type, required, \`options\`)
      VALUES (9, 'station_proposals', 'land_type', 'Loại đất', 'fixed', 'select', 0, ?)`,
    [JSON.stringify([{ value: 'Đất ở' }, { value: 'Đất khác' }])]);
    await fixture.query('INSERT INTO data_list_rows VALUES (1, 1, ?), (2, 1, ?)',
      [JSON.stringify({ vung: 'Bắc', ten: 'Hà Nội' }), JSON.stringify({ vung: 'Nam', ten: 'HCM' })]);
    await fixture.query("INSERT INTO proposal_requests (id, proposal_id, value) VALUES (1, 1, 'old')");
    await fixture.query("INSERT INTO proposal_report_documents VALUES (1, 1, 'old')");
    await fixture.query('INSERT INTO charging_stations VALUES (1, 1)');
    await fixture.query("INSERT INTO warehouse_exports VALUES (1, 1, 'old')");
    await fixture.query("INSERT INTO warehouse_export_items VALUES (1, 1, 'old')");

    let updateOnce = true;
    t.mock.method(pool, 'getConnection', async () => {
      const connection = await fixture.getConnection();
      const query = connection.query.bind(connection);
      connection.query = async (sql, params) => {
        const result = await query(sql, params);
        if (updateOnce && sql.includes('FROM station_proposals')) {
          updateOnce = false;
          const writer = await fixture.getConnection();
          try {
            await writer.beginTransaction();
            await writer.query("UPDATE station_proposals SET description='new' WHERE id=1");
            await writer.query("UPDATE proposal_requests SET value='new' WHERE id=1");
            await writer.query("INSERT INTO proposal_report_documents VALUES (2,1,'new')");
            await writer.query("UPDATE warehouse_export_items SET value='new' WHERE id=1");
            await writer.commit();
          } finally {
            writer.release();
          }
        }
        return result;
      };
      return connection;
    });
    const first = await service.read('1');
    assert.equal(first.proposal.description, 'old');
    assert.equal(first.related.requests[0].value, 'old');
    assert.equal(first.related.report_documents.length, 1);
    assert.equal(first.related.warehouse_export_items[0].value, 'old');
    assert.equal(first.schema.columns.find(column => column.name === 'ma_de_xuat_gen').generated, true);
    assert.equal(first.can_save, true);

    const second = await service.read('1');
    assert.equal(second.proposal.description, 'new');
    assert.equal(second.related.requests[0].value, 'new');
    assert.equal(second.related.report_documents.length, 2);
    assert.equal(second.related.warehouse_export_items[0].value, 'new');

    const worker = await fixture.getConnection();
    try {
      await worker.beginTransaction();
      await worker.query("UPDATE station_proposals SET description='worker', address='worker address' WHERE id=1");
      let settled = false;
      const updating = writeService.update(1, { changes: { description: 'super' }, reason: 'Hiệu chỉnh' },
        { id: 2, role: 'SUPER_ADMIN', tokenVersion: 4 }).finally(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(settled, false);
      await worker.commit();
      const result = await updating;
      assert.equal(result.changes.description.old, 'worker');
      const [[updated]] = await fixture.query('SELECT description, address FROM station_proposals WHERE id=1');
      assert.deepEqual(updated, { description: 'super', address: 'worker address' });
      const [[auditRow]] = await fixture.query('SELECT changes FROM proposal_detail_edit_audits WHERE proposal_id=1');
      const recorded = typeof auditRow.changes === 'string' ? JSON.parse(auditRow.changes) : auditRow.changes;
      assert.deepEqual(recorded.description, { old: 'worker', new: 'super' });
    } finally {
      worker.release();
    }

    const superAdmin = { id: 2, role: 'SUPER_ADMIN', tokenVersion: 4 };
    const [[beforePrivileged]] = await fixture.query(
      `SELECT description${detailEditConcurrency.versionColumn(true)} FROM station_proposals WHERE id=?`, [1]);
    await writeService.update(1, { changes: { description: 'privileged latest' } }, superAdmin);
    const staleWriter = await fixture.getConnection();
    try {
      await staleWriter.beginTransaction();
      await assert.rejects(detailEditConcurrency.assertUnchanged(
        staleWriter, 1, beforePrivileged.detail_edit_version, true), { statusCode: 409 });
      await staleWriter.rollback();
    } finally {
      staleWriter.release();
    }
    const [[afterStale]] = await fixture.query('SELECT description FROM station_proposals WHERE id=1');
    assert.equal(afterStale.description, 'privileged latest');
    const [[beforeWaiting]] = await fixture.query(
      `SELECT description${detailEditConcurrency.versionColumn(true)} FROM station_proposals WHERE id=?`, [1]);
    const privilegedWriter = await fixture.getConnection();
    const waitingWriter = await fixture.getConnection();
    try {
      await privilegedWriter.beginTransaction();
      await privilegedWriter.query("UPDATE station_proposals SET description='privileged in progress' WHERE id=1");
      await privilegedWriter.query(`INSERT INTO proposal_detail_edit_audits
        (proposal_id,actor_id,actor_role,changes) VALUES (1,2,'SUPER_ADMIN','{}')`);
      await waitingWriter.beginTransaction();
      let settled = false;
      const guarded = detailEditConcurrency.assertUnchanged(waitingWriter, 1, beforeWaiting.detail_edit_version, true)
        .then(() => null, error => error).finally(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(settled, false);
      await privilegedWriter.commit();
      assert.equal((await guarded).statusCode, 409);
      await waitingWriter.rollback();
    } finally {
      privilegedWriter.release();
      waitingWriter.release();
    }
    await writeService.update(1, { changes: { description: 'super' } }, superAdmin);
    await writeService.update(1, { changes: { ma_de_xuat: 'NQ_LK_HCM_0042' } }, superAdmin);
    await writeService.update(1, { changes: { ma_de_xuat: 'NQ_LK_HCM_0002' } }, superAdmin);
    const [[codeRow]] = await fixture.query('SELECT custom_data FROM station_proposals WHERE id=1');
    const data = typeof codeRow.custom_data === 'string' ? JSON.parse(codeRow.custom_data) : codeRow.custom_data;
    assert.deepEqual(data, { ma_de_xuat: 'NQ_LK_HCM_0002', legacy: 'preserve', zero: 0 });
    const [[seq]] = await fixture.query("SELECT last_number FROM proposal_sequences WHERE prefix='NQ_LK_HCM'");
    assert.equal(seq.last_number, 42);
    await writeService.update(1, { dynamic_changes: { legacy: 'Tiếng Việt', zero: 0 } }, superAdmin);
    const [[dynamicRow]] = await fixture.query('SELECT custom_data FROM station_proposals WHERE id=1');
    const dynamicData = typeof dynamicRow.custom_data === 'string' ? JSON.parse(dynamicRow.custom_data) : dynamicRow.custom_data;
    assert.deepEqual(dynamicData, { ma_de_xuat: 'NQ_LK_HCM_0002', legacy: 'Tiếng Việt', zero: 0 });
    await writeService.update(1, { dynamic_changes: { legacy: 'preserve' } }, superAdmin);
    await assert.rejects(writeService.update(1, { changes: { ma_de_xuat: 'EXISTING' } }, superAdmin), { statusCode: 409 });
    await fixture.query(`INSERT INTO station_proposals (id, custom_data) VALUES (3, 'null'), (4, NULL), (5, '{}')`);
    await fixture.query("INSERT INTO users VALUES (3, 'SUPER_ADMIN', 'ACTIVE', 4)");
    await writeService.update(3, { changes: { land_type: 'Đất ở' }, dynamic_changes: {
      ngay: '2024-02-29', nhan_su: { id: 3 }, vung: 'Bắc', tinh: 'Hà Nội',
      chi_phi: [{ ten: 'Hà Nội', tien: 0 }]
    } }, superAdmin);
    await assert.rejects(writeService.update(3, { dynamic_changes: { vung: 'Bắc', tinh: 'HCM' } }, superAdmin),
      { statusCode: 400 });
    await assert.rejects(writeService.update(3, { changes: { land_type: 'Không hợp lệ' } }, superAdmin),
      { statusCode: 400 });
    const [[dynamicFields]] = await fixture.query('SELECT custom_data, land_type FROM station_proposals WHERE id=3');
    assert.equal(dynamicFields.land_type, 'Đất ở');
    const updatedDynamicFields = typeof dynamicFields.custom_data === 'string' ? JSON.parse(dynamicFields.custom_data) : dynamicFields.custom_data;
    assert.deepEqual(updatedDynamicFields, { ngay: '2024-02-29', nhan_su: { id: 3 }, vung: 'Bắc', tinh: 'Hà Nội',
      chi_phi: [{ ten: 'Hà Nội', tien: 0 }] });
    const chot = [{ mo_hinh: 'NQ', loai_tru: 'DC120', so_luong: 3, gia_chot: '0.10' }];
    await writeService.update(3, { changes: { chot_so_luong_tru: chot } }, superAdmin);
    const [[savedChot]] = await fixture.query('SELECT chot_so_luong_tru, tong_gia_tri_chot FROM station_proposals WHERE id=3');
    const savedRows = typeof savedChot.chot_so_luong_tru === 'string' ? JSON.parse(savedChot.chot_so_luong_tru) : savedChot.chot_so_luong_tru;
    assert.equal(savedRows[0].thanh_tien, '0.30');
    assert.equal(savedChot.tong_gia_tri_chot, '0.30');
    await fixture.query('UPDATE station_proposals SET chot_so_luong_tru=?, tong_gia_tri_chot=? WHERE id=1',
      [JSON.stringify(savedRows), '0.30']);
    await writeService.update(1, { changes: { chot_so_luong_tru: [{ ...savedRows[0], gia_chot: 0 }] } }, superAdmin);
    await assert.rejects(writeService.update(1, { changes: {
      chot_so_luong_tru: [{ ...savedRows[0], so_luong: 1 }]
    } }, superAdmin), { statusCode: 409 });
    const [[linkedChot]] = await fixture.query('SELECT chot_so_luong_tru, tong_gia_tri_chot FROM station_proposals WHERE id=1');
    const linkedRows = typeof linkedChot.chot_so_luong_tru === 'string' ? JSON.parse(linkedChot.chot_so_luong_tru) : linkedChot.chot_so_luong_tru;
    assert.equal(linkedRows[0].so_luong, 3);
    assert.equal(linkedChot.tong_gia_tri_chot, '0.00');
    await writeService.update(3, { changes: { ma_de_xuat: 'NULL_JSON_0001' } }, superAdmin);
    await writeService.update(4, { changes: { ma_de_xuat: 'NULL_SQL_0001' } }, superAdmin);
    const [nullRows] = await fixture.query('SELECT id, ma_de_xuat_gen FROM station_proposals WHERE id IN (3,4) ORDER BY id');
    assert.deepEqual(nullRows.map(row => row.ma_de_xuat_gen), ['NULL_JSON_0001', 'NULL_SQL_0001']);
    await writeService.update(1, { changes: {
      nguoi_de_xuat: { id: 2 }, nguoi_phu_trach: { id: 3 },
      sales_quan_ly: { id: 2 }, ma_de_xuat: 'NQ_LK_HCM_0043'
    } }, superAdmin);
    const [[peopleRow]] = await fixture.query('SELECT user_id, custom_data FROM station_proposals WHERE id=1');
    const peopleData = typeof peopleRow.custom_data === 'string' ? JSON.parse(peopleRow.custom_data) : peopleRow.custom_data;
    assert.deepEqual(peopleData, { ma_de_xuat: 'NQ_LK_HCM_0043', legacy: 'preserve', zero: 0,
      nguoi_de_xuat: { id: 2 }, nguoi_phu_trach: { id: 3 }, sales_quan_ly: { id: 2 } });
    assert.equal(peopleRow.user_id, null);
    await writeService.update(1, { changes: { nguoi_phu_trach: null } }, superAdmin);
    const [[clearedPerson]] = await fixture.query(
      "SELECT JSON_TYPE(JSON_EXTRACT(custom_data, '$.nguoi_phu_trach')) AS value_type FROM station_proposals WHERE id=1");
    assert.equal(clearedPerson.value_type, 'NULL');
    const racing = await Promise.allSettled([
      writeService.update(4, { changes: { ma_de_xuat: 'RACE_0001' } }, superAdmin),
      writeService.update(5, { changes: { ma_de_xuat: 'RACE_0001' } }, { id: 3, role: 'SUPER_ADMIN', tokenVersion: 4 })
    ]);
    assert.equal(racing.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = racing.find(result => result.status === 'rejected');
    assert.equal(rejected.reason.statusCode, 409);
    const [[raceCount]] = await fixture.query("SELECT COUNT(*) AS n FROM station_proposals WHERE ma_de_xuat_gen='RACE_0001'");
    assert.equal(raceCount.n, 1);

    await fixture.query("INSERT INTO users VALUES (10, 'CTV', 'ACTIVE', 0), (11, 'SALES', 'ACTIVE', 0), (12, 'CTV', 'ACTIVE', 0)");
    await fixture.query('UPDATE station_proposals SET user_id=10 WHERE id=1');
    await fixture.query(`INSERT INTO proposal_requests
      (id, proposal_id, request_type, status, target_user_id, target_title, target_department) VALUES
      (10, 1, 'UPDATE_INFO', 'OPEN', 10, NULL, NULL),
      (11, 1, 'REVISE_BCDX', 'OPEN', 10, 'Người đề xuất', NULL),
      (12, 1, 'REVISE_BCDX', 'OPEN', 10, 'Giám đốc Trung tâm Kinh doanh', NULL),
      (13, 1, 'SUPPLEMENT', 'DONE', 10, 'Người đề xuất', NULL),
      (14, 1, 'SUPPLEMENT', 'OPEN', 12, 'Người đề xuất', NULL),
      (15, 1, 'REVISE_BCDX', 'OPEN', 10, NULL, NULL)`);
    const ownerResult = await writeService.update(1, { changes: { user_id: 11 } }, superAdmin);
    assert.deepEqual(ownerResult.changes.owner_tasks.new.map(row => row.id), [10, 11]);
    const [taskTargets] = await fixture.query('SELECT id, target_user_id FROM proposal_requests WHERE id BETWEEN 10 AND 15 ORDER BY id');
    assert.deepEqual(taskTargets.map(row => row.target_user_id), [11, 11, 10, 10, 12, 10]);
    await fixture.query(`INSERT INTO proposal_requests
      (id, proposal_id, request_type, status, target_user_id, target_title, target_department) VALUES
      (20, 3, 'REVISE_BCDX', 'OPEN', NULL, 'Người đề xuất', NULL),
      (21, 3, 'UPDATE_INFO', 'OPEN', NULL, NULL, NULL),
      (22, 3, 'SUPPLEMENT', 'DONE', NULL, 'Người đề xuất', NULL),
      (23, 3, 'UPDATE_INFO', 'OPEN', NULL, 'Người đề xuất', 'Back Office'),
      (24, 3, 'SUPPLEMENT', 'OPEN', 12, 'Người đề xuất', NULL)`);
    const guestResult = await writeService.update(3, { changes: { user_id: 11 } }, superAdmin);
    assert.deepEqual(guestResult.changes.user_id, { old: null, new: 11 });
    assert.deepEqual(guestResult.changes.owner_tasks.new.map(row => row.id), [20]);
    const [guestTargets] = await fixture.query('SELECT id, target_user_id FROM proposal_requests WHERE id BETWEEN 20 AND 24 ORDER BY id');
    assert.deepEqual(guestTargets.map(row => row.target_user_id), [11, null, null, null, 12]);
    await assert.rejects(writeService.update(3, { changes: { user_id: null } }, superAdmin), { statusCode: 400 });
    await fixture.query("INSERT INTO station_proposals (id, custom_data) VALUES (6, '{}')");
    await fixture.query(`INSERT INTO proposal_requests (id, proposal_id, request_type, status, target_user_id, target_title)
      VALUES (25, 6, 'SUPPLEMENT', 'OPEN', NULL, 'Người đề xuất')`);
    const ownerWriter = await fixture.getConnection();
    try {
      await ownerWriter.beginTransaction();
      await ownerWriter.query('UPDATE station_proposals SET user_id=12 WHERE id=1');
      let settled = false;
      const creating = requests.createRequest({
        proposalId: 1, type: 'UPDATE_INFO', targetUserId: 10, targetOwner: true, roundNo: 1, connection: fixture
      }).then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(settled, false);
      await ownerWriter.commit();
      const { value: created, error } = await creating;
      if (error) throw error;
      const [[createdTask]] = await fixture.query('SELECT target_user_id FROM proposal_requests WHERE id=?', [created.id]);
      assert.equal(createdTask.target_user_id, 12);
      await fixture.query('UPDATE station_proposals SET user_id=11 WHERE id=1');
    } finally {
      ownerWriter.release();
    }
    const specialized = await requests.createRequest({
      proposalId: 1, type: 'REVISE_BCDX', targetUserId: 10,
      targetTitle: 'Giám đốc Trung tâm Kinh doanh', targetDepartment: 'Trung tâm KD',
      roundNo: 1, connection: fixture
    });
    const [[specializedTask]] = await fixture.query('SELECT target_user_id FROM proposal_requests WHERE id=?', [specialized.id]);
    assert.equal(specializedTask.target_user_id, 10);
    await fixture.query(`INSERT INTO proposal_requests
      (id, proposal_id, request_type, status, target_user_id) VALUES (17, 1, 'UPDATE_INFO', 'OPEN', 10)`);
    t.mock.method(requests, 'getRequestById', async () => ({
      id: 17, proposal_id: 1, proposal_status: 'GRADING', status: 'OPEN',
      request_type: 'UPDATE_INFO', owner_id: 10, target_user_id: 10, grading_supplement_parts: null
    }));
    t.mock.method(pool, 'query', (...args) => fixture.query(...args));
    const taskWriter = await fixture.getConnection();
    try {
      await taskWriter.beginTransaction();
      await taskWriter.query('UPDATE proposal_requests SET target_user_id=11 WHERE id=17');
      let settled = false;
      const completion = assert.rejects(
        requests.completeRequest(17, { user: superAdmin, resolutionNote: 'Done' }),
        { statusCode: 409 }
      ).finally(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(settled, false);
      await taskWriter.commit();
      await completion;
      const [[taskAfterRace]] = await fixture.query('SELECT status, target_user_id FROM proposal_requests WHERE id=17');
      assert.deepEqual(taskAfterRace, { status: 'OPEN', target_user_id: 11 });
    } finally {
      taskWriter.release();
    }

    await fixture.query(`CREATE TRIGGER fail_detail_audit BEFORE INSERT ON proposal_detail_edit_audits
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='audit fixture failure'`);
    await assert.rejects(writeService.update(1, { changes: { description: 'must rollback' } },
      { id: 2, role: 'SUPER_ADMIN', tokenVersion: 4 }), /audit fixture failure/);
    const [[afterFailure]] = await fixture.query('SELECT description FROM station_proposals WHERE id=1');
    assert.equal(afterFailure.description, 'super');
    await assert.rejects(writeService.update(1, { changes: { ma_de_xuat: 'LK_HCM_0099' } }, superAdmin), /audit fixture failure/);
    const [[afterCodeFailure]] = await fixture.query('SELECT ma_de_xuat_gen FROM station_proposals WHERE id=1');
    assert.equal(afterCodeFailure.ma_de_xuat_gen, 'NQ_LK_HCM_0043');
    const [sequencesAfterFailure] = await fixture.query("SELECT last_number FROM proposal_sequences WHERE prefix='LK_HCM'");
    assert.equal(sequencesAfterFailure.length, 0);
    await assert.rejects(writeService.update(1, { changes: { user_id: 10 } }, superAdmin), /audit fixture failure/);
    const [[ownerAfterFailure]] = await fixture.query('SELECT user_id FROM station_proposals WHERE id=1');
    assert.equal(ownerAfterFailure.user_id, 11);
    const [tasksAfterFailure] = await fixture.query('SELECT target_user_id FROM proposal_requests WHERE id IN (10,11) ORDER BY id');
    assert.deepEqual(tasksAfterFailure.map(row => row.target_user_id), [11, 11]);
    await assert.rejects(writeService.update(6, { changes: { user_id: 11 } }, superAdmin), /audit fixture failure/);
    const [[guestAfterFailure]] = await fixture.query('SELECT user_id FROM station_proposals WHERE id=6');
    const [[guestTaskAfterFailure]] = await fixture.query('SELECT target_user_id FROM proposal_requests WHERE id=25');
    assert.equal(guestAfterFailure.user_id, null);
    assert.equal(guestTaskAfterFailure.target_user_id, null);
  } finally {
    if (fixture) await fixture.end();
    if (created) await admin.query(`DROP DATABASE \`${database}\``);
    await admin.end();
  }
});
