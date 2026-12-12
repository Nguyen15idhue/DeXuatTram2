const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const mysql = require('mysql2');
const pool = require('../src/utils/db');
const proposals = require('../src/modules/proposals/services/adminProposalService');
const requests = require('../src/modules/proposals/services/proposalRequestService');
const users = require('../src/modules/identity/accounts/adminUser.service');
const access = require('../src/modules/proposals/services/proposalAccessService');
const dynamic = require('../src/modules/dynamic-data/services/dynamicUtils');
const { values, addInFilter } = require('../src/utils/multiValueFilter');
const { addProposalAdvancedFilters, patternForNormalizedRegion } = require('../src/modules/proposals/utils/proposalAdvancedFilters');
const approvals = require('../src/modules/proposals/services/proposalApprovalService');
const reports = require('../src/modules/proposals/services/proposalReportService');

test('approval filter options require approval access and restrict options to approval records', async t => {
  t.mock.method(reports, 'resolveScope', async user => user);
  let receivedScope;
  t.mock.method(requests, 'getFilterOptions', async scope => {
    receivedScope = scope;
    return { owners: [] };
  });
  await approvals.getFilterOptions({ roleKey: 'TGD' });
  assert.deepEqual(receivedScope.proposalStatuses, [
    'PROPOSAL_REPORT_REVIEWING', 'PROPOSAL_REPORT_UPDATING', 'SIGNATURE_PENDING', 'APPROVED'
  ]);
  assert.equal(receivedScope.signedApprovalOnly, true);
  await assert.rejects(approvals.getFilterOptions({ role: 'SALES' }), { statusCode: 403 });
});

test('proposal APIs accept repeated values and retain existing single-value parameters', async t => {
  const express = require('express');
  const app = express();
  app.use((req, res, next) => { req.user = { id: 99, role: 'SUPER_ADMIN' }; next(); });
  app.get('/proposals', require('../src/modules/proposals/admin-proposals/controllers/adminProposalController').getAll);
  app.get('/requests', require('../src/modules/proposals/admin-proposals/yeu-cau/controllers/proposalRequestController').list);
  let proposalArgs;
  let requestArgs;
  t.mock.method(proposals, 'getAllProposals', async (...args) => {
    proposalArgs = args;
    return { proposals: [], pagination: {} };
  });
  t.mock.method(requests, 'listRequests', async args => {
    requestArgs = args;
    return { requests: [], pagination: {} };
  });
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/proposals?status=PENDING&status=GRADING&province=H%C3%A0+N%E1%BB%99i&province=%C4%90%C3%A0+N%E1%BA%B5ng&statuses=PENDING,APPROVED`);
    assert.equal(response.status, 200);
    assert.deepEqual(proposalArgs[0], ['PENDING', 'GRADING']);
    assert.deepEqual(proposalArgs[7].province, ['Hà Nội', 'Đà Nẵng']);
    assert.deepEqual(proposalArgs[7].statuses, ['PENDING', 'APPROVED']);
    assert.equal((await fetch(`${base}/requests?type=UPDATE_INFO&type=SUPPLEMENT&manager_user_id=20&manager_user_id=21&region=Bac`)).status, 200);
    assert.deepEqual(requestArgs.type, ['UPDATE_INFO', 'SUPPLEMENT']);
    assert.deepEqual(requestArgs.managerUserId, ['20', '21']);
    assert.equal(requestArgs.region, 'Bac');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('multi-value filters preserve punctuation and parameterize values', () => {
  const where = [];
  const params = [];
  addInFilter(where, params, 'p.status', ['PENDING', 'GRADING', 'PENDING']);
  addInFilter(where, params, 'u.department', ['Phòng A, B']);
  assert.deepEqual(where, ['p.status IN (?,?)', 'u.department IN (?)']);
  assert.deepEqual(params, ['PENDING', 'GRADING', 'Phòng A, B']);
  assert.deepEqual(values('PENDING'), ['PENDING']);
  assert.deepEqual(values([]), []);
});

test('proposal export formats consume filtered rows and preserve workbook shapes', async t => {
  const express = require('express');
  const ExcelJS = require('exceljs');
  const excel = require('../src/modules/dynamic-data/services/excelService');
  const proximity = require('../src/modules/maps/services/proximityService');
  const importJobs = require('../src/modules/dynamic-data/services/importJobService');
  const previousFrontendUrl = process.env.FRONTEND_URL;
  process.env.FRONTEND_URL = 'https://frontend.example';
  t.after(() => {
    if (previousFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previousFrontendUrl;
  });
  const owner = { key: 'owner_name', label: 'Tên liên hệ', type: 'text', source_type: 'fixed' };
  const attachment = { key: 'legal_document', label: 'Tệp', type: 'file', source_type: 'json' };
  const rows = [
    { id: 1, owner_name: 'Khách A', custom_data: JSON.stringify({ mo_hinh_dau_tu: 'NQ', legal_document: [{ id: 8, original_name: 'giay.pdf' }, { id: 9, original_name: 'khac.pdf' }] }) },
    { id: 2, owner_name: 'Khách B', custom_data: '{"mo_hinh_dau_tu":"LK"}' }
  ];
  const queries = [];
  let personalScope;
  t.mock.method(proposals, 'getAllForExport', async (query, user) => {
    queries.push({ query: { ...query }, user });
    return [rows];
  });
  t.mock.method(proximity, 'findDuplicates', async () => ({ pairs: [
    { a: { kind: 'proposal', id: 1 }, b: { kind: 'proposal', id: 2 }, distance_m: 100 }
  ] }));
  t.mock.method(importJobs, 'getByIdScoped', async () => ({
    entity: 'station_proposals', success_ids: [1], params: { viewId: 8 }
  }));
  t.mock.method(pool, 'query', async (sql, params = []) => {
    if (sql.includes('FROM views WHERE')) return [[{ id: params[0] || 8, name: `View ${params[0] || 8}`, usage: 'excel_basic', include_rest: 0 }]];
    if (sql.includes('FROM view_fields vf')) return [[owner, attachment]];
    if (sql.includes('SELECT id, entity, name, purpose, status FROM forms')) return [[{ id: 1, entity: 'station_proposals' }]];
    if (sql.includes('SELECT layout_config FROM forms')) return [[{ layout_config: '{}' }]];
    if (sql.includes('FROM form_fields ff')) return [[owner, attachment].map(field => ({ fkey: field.key, label: field.label, type: field.type, source_type: field.source_type, config: null }))];
    if (sql.includes("FROM field_definitions WHERE entity = 'station_proposals'")) return [[owner, attachment]];
    if (sql.startsWith('SELECT * FROM station_proposals WHERE id IN')) return [rows.filter(row => params.includes(row.id))];
    if (sql === 'SELECT id, full_name FROM users') return [[]];
    if (sql.startsWith('SELECT p.* FROM station_proposals p')) {
      personalScope = { sql, params };
      return [[rows[0]]];
    }
    throw new Error(`Unexpected SQL in export test: ${sql}`);
  });
  const app = express();
  app.use((req, res, next) => { req.user = { id: 10, role: 'SALES' }; next(); });
  app.get('/export', excel.exportProposals);
  app.get('/model', excel.exportProposalsByModel);
  app.get('/duplicates', excel.exportDuplicates);
  app.get('/success/:id', excel.exportImportSuccess);
  app.get('/my', (req, res) => {
    req.query.entity = 'station_proposals';
    req.query.scopeUserId = req.user.id;
    return excel.exportDynamic(req, res);
  });
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const readWorkbook = async path => {
      const response = await fetch(`${base}${path}`, { headers: { Authorization: 'Bearer test-secret' } });
      assert.equal(response.status, 200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
      return workbook;
    };
    const view = await readWorkbook('/export?status=PENDING&province=H%C3%A0+N%E1%BB%99i&viewIds=8');
    assert.deepEqual(view.worksheets.map(sheet => sheet.name), ['station_proposals']);
    assert.equal(view.worksheets[0].getCell('B2').value, 'Khách A');
    assert.equal(view.worksheets[0].getCell('B3').value, 'Khách B');
    const expectedFiles = [
      { original_name: 'giay.pdf', link: 'https://frontend.example/xem-tep/8' },
      { original_name: 'khac.pdf', link: 'https://frontend.example/xem-tep/9' }
    ];
    assert.deepEqual(JSON.parse(view.worksheets[0].getCell('C2').value), expectedFiles);
    const multi = await readWorkbook('/export?status=PENDING&viewIds=8,9');
    assert.deepEqual(multi.worksheets.map(sheet => sheet.name), ['View 8', 'View 9']);
    assert.equal(multi.worksheets[1].getCell('B3').value, 'Khách B');
    const form = await readWorkbook('/export?status=PENDING&layout=form');
    assert.equal(form.worksheets[0].getCell('B4').value, 'Khách A');
    assert.deepEqual(JSON.parse(form.worksheets[0].getCell('C4').value), expectedFiles);
    const model = await readWorkbook('/model?status=PENDING');
    assert.deepEqual(model.worksheets.map(sheet => sheet.name), [
      'HDSD', 'Mô hình NQ', 'Mô hình TDT', 'Mô hình LK', 'Mô hình NQ_LK', 'Chưa rõ mô hình'
    ]);
    assert.equal(model.getWorksheet('Mô hình NQ').getCell('B2').value, 'Khách A');
    assert.deepEqual(JSON.parse(model.getWorksheet('Mô hình NQ').getCell('C2').value), expectedFiles);
    assert.equal(model.getWorksheet('Mô hình LK').getCell('B2').value, 'Khách B');
    const duplicates = await readWorkbook('/duplicates');
    assert.deepEqual(JSON.parse(duplicates.getWorksheet('Ben A').getCell('C2').value), expectedFiles);
    const success = await readWorkbook('/success/1');
    assert.deepEqual(JSON.parse(success.getWorksheet('Thanh cong').getCell('C2').value), expectedFiles);
    assert.ok(queries.every(({ query, user }) => query.status === 'PENDING' && user.id === 10));
    assert.equal(queries[0].query.province, 'Hà Nội');
    const my = await readWorkbook('/my?scopeUserId=12&viewIds=8');
    assert.equal(my.worksheets[0].getCell('B2').value, 'Khách A');
    assert.match(personalScope.sql, /p\.user_id = \?/);
    assert.equal(personalScope.params[0], 10);
    assert.equal(queries.length, 4);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('proposal filters apply unions within each field and preserve scope before pagination', {
  skip: process.env.RUN_PROPOSAL_FILTER_INTEGRATION_TESTS !== '1', timeout: 90000
}, async t => {
  const database = `proposal_filter_test_${process.pid}_${Date.now()}`;
  const run = (sql) => {
    const result = spawnSync('docker', [
      'exec', '-i', process.env.MYSQL_CONTAINER || 'station-mysql', 'sh', '-c',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root --default-character-set=utf8mb4 --batch --skip-column-names'
    ], { input: sql, encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim() ? result.stdout.trim().split(/\r?\n/).map(line => ({ total: Number(line) })) : [];
  };
  let created = false;
  try {
    run(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
    created = true;
    run(`USE \`${database}\`;
      CREATE TABLE users (id INT PRIMARY KEY, parent_id INT, role VARCHAR(30), status VARCHAR(30),
        custom_data JSON, full_name VARCHAR(80));
      CREATE TABLE station_proposals (id INT PRIMARY KEY, user_id INT, status VARCHAR(40),
        custom_data JSON, journey_id INT, signed_file_id INT, created_at DATETIME, updated_at DATETIME);
      CREATE TABLE proposal_requests (id INT PRIMARY KEY, proposal_id INT, request_type VARCHAR(40),
        status VARCHAR(20), current_status VARCHAR(40), target_user_id INT, created_at DATETIME);
      INSERT INTO users VALUES
        (10,NULL,'CTV','ACTIVE','{"department":"Phòng A, B"}','A'),
        (11,10,'CTV','ACTIVE','{"department":"Phòng C"}','B'),
        (12,NULL,'CTV','ACTIVE','{"department":"Phòng C"}','C');
      INSERT INTO station_proposals VALUES
        (1,10,'PENDING','{"province":"Hà Nội","vung_mien":"Bac","mo_hinh_dau_tu":"NQ","loai_uu_tien":"1"}',1,NULL,'2026-01-01','2026-01-01'),
        (2,11,'GRADING','{"province":"Đà Nẵng","vung_mien":"Nam","mo_hinh_dau_tu":"LK","loai_uu_tien":"2"}',NULL,NULL,'2026-01-02','2026-01-02'),
        (3,12,'PENDING','{"province":"Hà Nội","vung_mien":"Bac","mo_hinh_dau_tu":"NQ","loai_uu_tien":"1"}',3,NULL,'2026-01-03','2026-01-03'),
        (4,10,'APPROVED','{"province":"Hà Nội","vung_mien":"Bac","mo_hinh_dau_tu":"NQ","loai_uu_tien":"1"}',4,NULL,'2026-01-04','2026-01-04');
      INSERT INTO proposal_requests VALUES
        (1,1,'UPDATE_INFO','OPEN',NULL,10,'2026-01-01'),
        (2,2,'SUPPLEMENT','OPEN',NULL,11,'2026-01-02'),
        (3,3,'UPDATE_INFO','OPEN',NULL,12,'2026-01-03');
    `);
    t.mock.method(users, 'getBranchIds', async id => ({ 20: [10], 21: [11] })[id] || []);
    const advancedWhere = ['p.user_id IN (10,11)'];
    const advancedParams = [];
    await addProposalAdvancedFilters(advancedWhere, advancedParams, {
      proposalStatus: ['PENDING', 'GRADING'], model: ['NQ', 'LK'],
      province: ['Hà Nội', 'Đà Nẵng'], region: ['bac', 'nam'],
      ownerUserId: ['10', '11', '12'], managerUserId: ['20', '21'],
      dateFrom: '2026-01-01', dateTo: '2026-01-02'
    }, patternForNormalizedRegion);
    const advancedSql = `SELECT COUNT(*) FROM station_proposals p WHERE ${advancedWhere.join(' AND ')}`;
    assert.equal(run(`USE \`${database}\`; ${mysql.format(advancedSql, advancedParams)};`)[0].total, 2);
    t.mock.method(access, 'buildOwnerScopeSql', async () => ({ sql: 'p.user_id IN (?,?)', params: [10, 11] }));
    t.mock.method(dynamic, 'getFieldDefinitionsByEntity', async () => []);
    t.mock.method(dynamic, 'enrichUserFieldsMany', async rows => rows);
    t.mock.method(pool, 'query', async (sql, params = []) => {
      if (sql.includes('SELECT DISTINCT p.user_id AS id')) {
        return [[{ id: 10, name: 'A' }, { id: 11, name: 'B' }, { id: 12, name: 'C' }]];
      }
      if (sql.includes('WITH RECURSIVE user_chain')) {
        const idsQuery = sql.replace('SELECT DISTINCT u.id, u.full_name AS name', 'SELECT DISTINCT u.id')
          .replace('ORDER BY u.full_name', 'ORDER BY u.id');
        return [run(`USE \`${database}\`; ${mysql.format(idsQuery, params)};`).map(row => ({ id: row.total, name: 'A' }))];
      }
      if (sql.includes('SELECT id, role, status, parent_id, custom_data FROM users')) {
        return [[{ id: 99, role: 'SUPER_ADMIN', status: 'ACTIVE', parent_id: null, custom_data: '{}' }]];
      }
      if (sql.includes('COUNT(*) AS total') || sql.includes('COUNT(*) as total')) {
        return [run(`USE \`${database}\`; ${mysql.format(sql, params)};`)];
      }
      if (sql.startsWith('SELECT p.* FROM station_proposals p')) {
        const idsQuery = sql.replace('SELECT p.*', 'SELECT p.id');
        return [run(`USE \`${database}\`; ${mysql.format(idsQuery, params)};`).map(row => ({ id: row.total }))];
      }
      if (sql.startsWith('SELECT p.id, p.latitude')) {
        const from = sql.indexOf('FROM station_proposals p');
        const idsQuery = `SELECT p.id ${sql.slice(from)}`
          .replace('LEFT JOIN users manager ON manager.id = u.parent_id', '')
          .replace('LEFT JOIN leads l ON l.journey_id = p.journey_id', '');
        return [run(`USE \`${database}\`; ${mysql.format(idsQuery, params)};`).map(row => ({ id: row.total }))];
      }
      return [[]];
    });
    const filterOptions = await requests.getFilterOptions({ all: true });
    assert.deepEqual(filterOptions.managers.map(manager => manager.id), [10]);

    const scope = { role: 'NPP', userId: 10, branchIds: [10, 11] };
    const filters = {
      province: ['Hà Nội', 'Đà Nẵng'], region: ['Bac', 'Nam'],
      department: ['Phòng A, B', 'Phòng C'], ownerUserId: ['10', '11', '12'],
      leadLink: ['yes', 'no'], managerUserId: ['20', '21']
    };
    const list = (status, extra = {}) => proposals.getAllProposals(
      status, '', 1, 1, scope, ['1', '2'], null, { ...filters, ...extra }
    );
    assert.equal((await list(['PENDING', 'GRADING'])).pagination.total, 2);
    assert.equal((await list(['PENDING', 'GRADING'], { statuses: ['PENDING'] })).pagination.total, 1);
    assert.equal((await list('PENDING')).pagination.total, 1);
    assert.equal((await list(['PENDING', 'GRADING'], { leadLink: ['yes'] })).pagination.total, 1);
    assert.equal((await list(['PENDING', 'GRADING'], { leadLink: ['no'] })).pagination.total, 1);
    assert.equal((await list([], { managerUserId: ['999'] })).pagination.total, 0);

    const requestScope = { role: 'SUPER_ADMIN', userId: 99 };
    const requestList = (type, managerUserId) => requests.listRequests({
      scope: requestScope, type, managerUserId,
      proposalStatus: ['PENDING', 'GRADING'], model: ['NQ', 'LK'],
      province: ['Hà Nội', 'Đà Nẵng'], region: ['Bac', 'Nam'],
      ownerUserId: ['10', '11', '12'], limit: 1
    });
    assert.equal((await requestList(['UPDATE_INFO', 'SUPPLEMENT'], ['20', '21'])).pagination.total, 2);
    assert.equal((await requestList('UPDATE_INFO', '20')).pagination.total, 1);
    assert.equal((await requestList(['UPDATE_INFO', 'SUPPLEMENT'], ['999'])).pagination.total, 0);

    const filename = require.resolve('../src/modules/dynamic-data/services/excelService');
    const excel = new Module(filename, module);
    excel.filename = filename;
    excel.paths = Module._nodeModulePaths(require('node:path').dirname(filename));
    excel._compile(`${fs.readFileSync(filename, 'utf8')}\nexports.testGetAllData = getAllData;`, filename);
    const [exported] = await excel.exports.testGetAllData('station_proposals', {
      status: ['PENDING', 'GRADING'], scopeBranchUserIds: '10,11'
    });
    assert.deepEqual(exported.map(row => row.id), [2, 1]);
    const [legacy] = await excel.exports.testGetAllData('station_proposals', {
      status: 'PENDING', scopeBranchUserIds: '10,11'
    });
    assert.deepEqual(legacy.map(row => row.id), [1]);

    run(`USE \`${database}\`;
      INSERT INTO station_proposals VALUES
        (5,12,'PENDING','{"vung_mien":"Nam","nguoi_phu_trach":{"id":10}}',NULL,NULL,'2026-01-05','2026-01-05'),
        (6,NULL,'PENDING','{"vung_mien":"Nam","sales_quan_ly":{"id":10}}',NULL,NULL,'2026-01-06','2026-01-06'),
        (7,NULL,'PENDING','{"vung_mien":"Bac"}',NULL,NULL,'2026-01-07','2026-01-07');
      ALTER TABLE station_proposals
        ADD owner_name VARCHAR(80), ADD owner_phone VARCHAR(20), ADD address VARCHAR(80),
        ADD tracking_code VARCHAR(80), ADD ma_de_xuat_gen VARCHAR(80);
      UPDATE station_proposals SET owner_name = 'Khach', address = 'Ha Noi',
        owner_phone = CONCAT('090000000', id), ma_de_xuat_gen = CONCAT('DX-', id),
        tracking_code = CONCAT('TRACK-', id);
    `);
    t.mock.method(proposals, 'getBranchUserIds', async () => [10, 11]);
    const review = require('../src/modules/proposals/services/proposalReviewService');
    t.mock.method(review, 'resolveReviewer', async user => ({ roleKey: user.isTgd ? review.REVIEW_ROLE.TGD : 'GDTTKD' }));
    const admin = { id: 99, role: 'SUPER_ADMIN' };
    const sales = { id: 10, role: 'SALES' };
    const assertListMatchesExport = async (query, user, expected) => {
      const scopeForUser = await proposals.resolveListScope(user);
      const parsed = proposals.parseListQuery(query);
      const ids = [];
      for (let page = 1; ; page++) {
        const result = await proposals.getAllProposals(parsed.status, parsed.search, page, 1, scopeForUser,
          parsed.uuTien, parsed.columnFilters, parsed.extra);
        ids.push(...result.proposals.map(row => row.id));
        if (page >= result.pagination.totalPages) break;
      }
      const [rows] = await proposals.getAllForExport(query, user);
      assert.deepEqual(rows.map(row => row.id).sort((a, b) => a - b), expected);
      assert.deepEqual(ids.sort((a, b) => a - b), expected);
    };
    await assertListMatchesExport({
      status: ['PENDING', 'GRADING'], statuses: 'PENDING,GRADING',
      uu_tien: ['1', '2'], province: ['Hà Nội', 'Đà Nẵng'],
      department: ['Phòng A, B', 'Phòng C'], region: ['Bac', 'Nam'],
      owner_user_id: ['10', '11'], lead_link: ['yes', 'no'],
      date_field: 'updated_at', date_from: '2026-01-01', date_to: '2026-01-02',
      filters: JSON.stringify({ owner_name: 'Khach' })
    }, sales, [1, 2]);
    await assertListMatchesExport({ status: ['PENDING', 'GRADING'], statuses: 'GRADING' }, sales, [2]);
    await assertListMatchesExport({ search: 'DX-6' }, sales, [6]);
    await assertListMatchesExport({ search: '0900000005' }, sales, [5]);
    await assertListMatchesExport({ status: 'PENDING', scopeUserId: '12', scopeBranchUserIds: '12' }, sales, [1, 5, 6]);
    await assertListMatchesExport({ search: 'TRACK-7' }, admin, [7]);
    await assertListMatchesExport({ status: 'PENDING' }, { ...sales, isTgd: true }, [1, 3, 5, 6, 7]);
    await assertListMatchesExport({ lead_link: 'yes' }, admin, [1, 3, 4]);
    await assertListMatchesExport({ lead_link: 'no', date_from: '2026-01-05' }, sales, [5, 6]);

    const organizational = await require('../src/modules/proposals/services/proposalReviewScope').build(
      { id: 10, department: 'Phòng A, B', region: null },
      [
        { id: 10, parent_id: null, custom_data: { department: 'Phòng A, B' } },
        { id: 11, parent_id: 10, custom_data: { department: 'Phòng C' } },
        { id: 12, parent_id: null, custom_data: { department: 'Phòng C' } }
      ]
    );
    const scopeParams = [];
    const scopeSql = require('../src/modules/proposals/services/proposalReviewScope').sql(organizational, scopeParams);
    for (const [id, expected] of [[1, 1], [2, 1], [3, 0], [5, 1], [6, 1], [7, 0]]) {
      const sql = mysql.format(`SELECT COUNT(*) FROM station_proposals p WHERE p.id = ? AND ${scopeSql}`, [id, ...scopeParams]);
      assert.equal(run(`USE \`${database}\`; ${sql};`)[0].total, expected, `proposal ${id}`);
    }
  } finally {
    if (created) run(`DROP DATABASE \`${database}\`;`);
  }
});
