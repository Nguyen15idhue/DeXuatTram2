const test = require('node:test');
const assert = require('node:assert/strict');
const filters = require('../src/modules/charging-stations/services/chargingStationFilterService');
const pool = require('../src/utils/db');

test.after(() => pool.end());

test('validates multiple values and real date ranges without dropping invalid input', () => {
  const parsed = filters.validate({ model: ['LK', 'NQ'], creator_id: ['3', '4'],
    station_created_from: '2026-02-28', station_created_to: '2026-03-01' });
  const where = [];
  const params = [];
  filters.append(where, params, parsed);
  assert.match(where.join(' '), / IN \(\?,\?\)/);
  assert.deepEqual(params, ['LK', 'NQ', '3', '4', '2026-02-28', '2026-03-01']);
  for (const query of [
    { model: 'bad' }, { creator_id: '0' }, { station_created_from: '2026-02-29' },
    { actual_on_from: '2026-03-01', actual_on_to: '2026-02-28' },
    { export_date_from: '2026-02-29' }, { export_date_from: '2026-04-02', export_date_to: '2026-04-01' },
    { typo: 'value' }
  ]) assert.throws(() => filters.validate(query), { statusCode: 400 });
});

test('export date bounds apply to the same station shipment', () => {
  const parsed = filters.validate({ export_date_from: '2026-11-01', export_date_to: '2026-11-30' });
  const where = [], params = [];
  filters.append(where, params, parsed);
  assert.match(where.join(' '), /EXISTS\(SELECT 1 FROM warehouse_exports we[\s\S]*we\.export_date>=\? AND we\.export_date<DATE_ADD\(\?,INTERVAL 1 DAY\)/);
  assert.deepEqual(params, ['2026-11-01', '2026-11-30']);
  assert.match(filters.exportDateConditions(filters.validate({ export_date_to: '9999-12-31' })).where[0], /DATE\(we\.export_date\)<=\?/);
});

test('filter catalogs reuse scoped user options and report missing configuration', async t => {
  const users = require('../src/modules/identity/accounts/adminUser.service');
  const dataLists = require('../src/modules/dynamic-data/services/dataListService');
  const dynamic = require('../src/modules/dynamic-data/services/dynamicUtils');
  const userOptions = t.mock.method(users, 'getUserOptions', async () => [{ id: 11, full_name: 'Fixture' }]);
  t.mock.method(dataLists, 'getProvinceRows', async () => [{ ten_tinh: 'Hà Nội', vung_mien: 'Bac' }]);
  const definitions = t.mock.method(dynamic, 'getFieldDefinitionsByEntity', async entity => entity === 'users'
    ? [{ key: 'department', options: [{ value: 'PB', label: 'Phòng ban' }] }]
    : [{ key: 'vung_mien', options: [{ value: 'Bac', label: 'Miền Bắc' }] },
      { key: 'mo_hinh_dau_tu', options: [{ value: 'LK', label: 'Liên kết' }] },
      { key: 'status', options: [{ value: 'ACTIVE', label: 'Đã ON' }] }]);
  const user = { id: 11, role: 'CTV' };
  const result = await filters.options(user);
  assert.deepEqual(userOptions.mock.calls[0].arguments[0], { userId: 11, role: 'CTV' });
  assert.deepEqual(result.people, [{ value: '11', label: 'Fixture' }]);
  assert.deepEqual(result.regions, [{ value: 'Bac', label: 'Miền Bắc' }]);
  assert.equal(result.models.length, 4);
  definitions.mock.mockImplementation(async () => []);
  await assert.rejects(filters.options(user), /Danh mục .* không hợp lệ/);
});

test('real SQL applies progress, combined filters and dates before pagination', {
  skip: process.env.RUN_ON_FILTER_SQL_TEST !== '1'
}, async t => {
  const db = await pool.getConnection();
  const [[original]] = await db.query('SELECT DATABASE() AS name');
  const database = `test_on_filters_${Date.now()}_${process.pid}`;
  assert.match(original.name, /^[A-Za-z0-9_]+$/);
  const tables = ['station_proposals', 'charging_stations', 'users', 'charging_station_commitments',
    'warehouse_exports', 'warehouse_export_items', 'charging_station_deployments', 'charging_station_invoices',
    'charging_station_activity_logs', 'charging_station_contract_files', 'files', 'charging_poles'];
  let created = false;
  try {
    await db.query(`CREATE DATABASE \`${database}\``);
    created = true;
    for (const table of tables) await db.query(`CREATE TABLE \`${database}\`.\`${table}\` LIKE \`${original.name}\`.\`${table}\``);
    await db.query(`USE \`${database}\``);
    const [statusColumns] = await db.query("SHOW COLUMNS FROM charging_stations LIKE 'status_started_at'");
    if (!statusColumns.length) await db.query('ALTER TABLE charging_stations ADD COLUMN status_started_at DATETIME NULL');
    await db.query(`INSERT INTO station_proposals(id,user_id,latitude,longitude,owner_name,owner_phone,status,custom_data,chot_so_luong_tru,created_at,tong_gia_tri_chot)
      VALUES(1,11,10,106,'Fixture','0000000000','DEPLOYING',?,?,'2026-11-15 12:00:00',100),
            (2,12,10,106,'Fixture','0000000000','ACTIVE',?,NULL,'2026-11-16 12:00:00',NULL),
            (3,13,10,106,'Fixture','0000000000','ACTIVE',?,'[]','2026-11-17 12:00:00',NULL)`,
    [JSON.stringify({ mo_hinh_dau_tu: 'LK', province: 'Hà Nội', vung_mien: 'Bac',
      nguoi_de_xuat: { id: 21 }, nguoi_phu_trach: { id: 22 }, sales_quan_ly: { id: 23 }, nguoi_giao_phu_trach: { id: 24 } }),
    JSON.stringify([{ so_luong: 2, pole_id: 1 }]), JSON.stringify({ mo_hinh_dau_tu: 'TDT' }),
    JSON.stringify({ mo_hinh_dau_tu: 'NQ' })]);
    await db.query(`INSERT INTO charging_stations(id,proposal_id,ma_tram,status,contract_status,
      infra_power_status,infra_site_status,payment_status,deposit_status,workflow_override,on_date)
      VALUES(1,1,'FILTER-1','INSTALLING','DONE','DONE','DOING','DOING','RECEIVED',NULL,'2026-11-20'),
            (2,2,'FILTER-2','OPERATING','DONE','DONE','DONE','NOT_REQUIRED','NOT_REQUIRED',?,'2026-11-21'),
            (3,3,'FILTER-3','OPERATING','DONE','DONE','DONE','NOT','NOT_RECEIVED',NULL,NULL)`,
    [JSON.stringify({ completed: true })]);
    await db.query(`INSERT INTO charging_station_commitments(id,charging_station_id,model,pole_id,quantity,source_key)
      VALUES(1,1,'LK',1,2,'line:1')`);
    await db.query(`INSERT INTO charging_poles(id,name,charging_type,power_kw,quantity) VALUES
      (1,'Loại A','DC',60,0),(2,'Loại B','DC',60,0)`);
    await db.query(`INSERT INTO warehouse_exports(id,exporter_user_id,export_date,charging_station_id,destination_type,transport_status)
      VALUES(1,11,'2026-11-15 23:59:59',1,'STATION','SHIPPING')`);
    await db.query(`INSERT INTO warehouse_export_items(id,export_id,pole_id,commitment_id,quantity,received_quantity)
      VALUES(1,1,1,1,2,1)`);
    await db.query(`INSERT INTO charging_station_deployments(id,charging_station_id,export_item_id,quantity,stage,installation_status,acceptance_status,on_quantity)
      VALUES(1,1,1,1,'OPERATING','DONE','PASSED',1)`);
    await db.query(`INSERT INTO charging_station_invoices(charging_station_id,proposal_id,invoice_type,amount) VALUES(1,1,'DEPOSIT',30)`);
    await db.query(`INSERT INTO charging_station_activity_logs
      (charging_station_id,action,from_status,to_status,created_at)
      VALUES(1,'status_changed','DELIVERING','INSTALLING','2026-11-18 10:00:00')`);
    const ids = async query => {
      const where = [], params = [];
      filters.append(where, params, filters.validate(query));
      const [rows] = await db.query(`SELECT cs.id FROM charging_stations cs JOIN station_proposals p ON p.id=cs.proposal_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY cs.id`, params);
      return rows.map(row => Number(row.id));
    };
    assert.deepEqual(await ids({ delivery_status: 'PARTIAL', installation_status: 'DOING',
      acceptance_status: 'DOING', on_status: 'DOING', finance_status: 'DEPOSIT_RECEIVED' }), [1]);
    assert.deepEqual(await ids({ installation_status: 'DONE', acceptance_status: 'DONE', on_status: 'DONE' }), [2]);
    assert.deepEqual(await ids({ acceptance_status: 'DONE', on_status: 'DONE' }), [2, 3]);
    assert.deepEqual(await ids({ model: ['LK', 'NQ'], proposer_id: '21', responsible_id: '22', sales_manager_id: '23',
      director_id: '24', region: 'Bac', province: 'Hà Nội', actual_on_from: '2026-11-20', actual_on_to: '2026-11-20' }), [1]);
    assert.deepEqual(await ids({ proposer_id: '12' }), [2]);
    await db.query("UPDATE station_proposals SET custom_data=JSON_SET(custom_data,'$.nguoi_de_xuat',JSON_OBJECT('label','Tên thủ công')) WHERE id=2");
    assert.deepEqual(await ids({ proposer_id: '12' }), []);
    await db.query("UPDATE station_proposals SET custom_data=JSON_SET(custom_data,'$.nguoi_de_xuat',JSON_OBJECT()) WHERE id=2");
    assert.deepEqual(await ids({ proposer_id: '12' }), [2]);
    assert.deepEqual(await ids({ proposal_created_from: '2026-11-16', proposal_created_to: '2026-11-17' }), [2, 3]);
    await db.query("UPDATE warehouse_exports SET transport_status='RETURN_PENDING' WHERE id=1");
    assert.deepEqual(await ids({ delivery_status: 'RETURN_PENDING' }), [1]);

    const stationService = require('../src/modules/charging-stations/services/chargingStationService');
    const reports = require('../src/modules/proposals/services/proposalReportService');
    const access = require('../src/modules/charging-stations/services/chargingStationAccessService');
    const proposalAccess = require('../src/modules/proposals/services/proposalAccessService');
    const shipping = require('../src/modules/charging-stations/services/chargingStationShippingService');
    const deployment = require('../src/modules/charging-stations/services/chargingStationDeploymentService');
    t.mock.method(pool, 'query', (...args) => db.query(...args));
    t.mock.method(reports, 'resolveScope', async () => ({ isAdmin: false }));
    t.mock.method(access, 'permissions', async () => ({}));
    t.mock.method(access, 'recordPermissions', async () => ({}));
    t.mock.method(proposalAccess, 'buildOwnerMatcher', async () => () => false);
    t.mock.method(shipping, 'getSummary', async (_id, _executor, options) => {
      assert.equal(options.initialize, false);
      return { items: [], totals: {}, shipments: [], needs_review: true };
    });
    t.mock.method(deployment, 'getDeployments', async () => []);
    const user = { id: 11, role: 'CTV' };
    const selected = { model: ['LK', 'NQ'], delivery_status: 'RETURN_PENDING' };
    for (const stage of ['thong-tin-chung', 'khoi-tao-hop-dong', 'xay-dung-ha-tang', 'giao-tru', 'lap-tru', 'nghiem-thu', 'on-tram']) {
      const list = await stationService.listChargingStations({ stage, tab: 'all', user, filters: selected });
      const exported = await stationService.listChargingStationsForExport({ stage, tab: 'all', user, filters: selected });
      assert.deepEqual(list.items.map(row => Number(row.id)), exported.map(row => Number(row.id)), stage);
      assert.equal(list.pagination.total, exported.length, stage);
      if (stage === 'thong-tin-chung') {
        assert.deepEqual(exported.map(row => Number(row.id)), [1]);
        assert.equal(list.items[0].status_started_at, '2026-11-18T10:00:00+07:00');
        assert.equal(Number(list.items[0].status_started_estimated), 0);
      }
    }
    await db.query(`INSERT INTO warehouse_exports(id,exporter_user_id,export_date,charging_station_id,destination_type,transport_status)
      VALUES(2,11,'2026-11-16 00:00:00',1,'STATION','RETURNED'),
            (3,12,'2026-11-15 12:00:00',2,'STATION','FAILED'),
            (4,11,'2026-11-17 00:00:00',1,'STATION','SHIPPING')`);
    await db.query(`INSERT INTO warehouse_export_items(id,export_id,pole_id,commitment_id,quantity,received_quantity)
      VALUES(2,2,2,NULL,3,0),(3,3,1,NULL,7,0),(4,4,1,NULL,10,0)`);
    assert.deepEqual(await ids({ export_date_from: '2026-11-16', export_date_to: '2026-11-16' }), [1]);
    assert.deepEqual(await ids({ export_date_from: '2026-11-18', export_date_to: '2026-11-20' }), []);
    const dated = { export_date_from: '2026-11-15', export_date_to: '2026-11-16' };
    const list = await stationService.listChargingStations({ stage: 'giao-tru', tab: 'all', page: 2, limit: 1, user, filters: dated });
    const exported = await stationService.listChargingStationsForExport({ stage: 'giao-tru', tab: 'all', user, filters: dated });
    assert.equal(list.pagination.total, 1);
    assert.equal(list.items.length, 0);
    assert.deepEqual(exported.map(row => Number(row.id)), [1]);
    assert.equal(list.deliverySummary.total, 5);
    assert.deepEqual(list.deliverySummary.poles.map(row => [Number(row.pole_id), row.quantity]), [[1, 2], [2, 3]]);
    const allDates = await stationService.listChargingStations({
      stage: 'giao-tru', tab: 'all', user, filters: { delivery_status: 'RETURN_PENDING' }
    });
    assert.equal(allDates.deliverySummary.total, 15);
    const empty = await stationService.listChargingStations({
      stage: 'giao-tru', tab: 'all', user, filters: { export_date_from: '2026-11-18' }
    });
    assert.deepEqual(empty.deliverySummary, { total: 0, poles: [] });
    await assert.rejects(stationService.listChargingStationsForExport({ stage: 'on-tram', tab: 'all', user, filters: dated }), { statusCode: 400 });
  } finally {
    await db.query(`USE \`${original.name}\``);
    if (created) await db.query(`DROP DATABASE \`${database}\``);
    db.release();
  }
});
