const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const warehouse = require('../src/modules/warehouse/services/warehouseService');

test.after(() => pool.end());

test('warehouse movement summaries use filtered lines across pages', {
  skip: process.env.RUN_WAREHOUSE_SUMMARY_SQL_TEST !== '1'
}, async t => {
  const connection = await pool.getConnection();
  const tables = ['users', 'suppliers', 'charging_stations', 'station_proposals', 'charging_poles',
    'warehouse_imports', 'warehouse_import_items', 'warehouse_import_files', 'files',
    'warehouse_exports', 'warehouse_export_items'];
  try {
    const definitions = [
      'users (id INT, full_name VARCHAR(255))',
      'suppliers (id INT, name VARCHAR(255))',
      'charging_stations (id INT, ma_tram VARCHAR(255), proposal_id INT)',
      'station_proposals (id INT, ma_de_xuat_gen VARCHAR(255))',
      'charging_poles (id INT, name VARCHAR(255), charging_type VARCHAR(2), power_kw DECIMAL(8,2))',
      'warehouse_imports (id INT, importer_user_id INT, import_date DATETIME, charging_station_id INT, note TEXT, created_at DATETIME)',
      'warehouse_import_items (id INT, import_id INT, supplier_id INT, pole_id INT, quantity INT)',
      'warehouse_import_files (import_id INT, file_id INT)',
      'files (id INT, original_name VARCHAR(255), mime_type VARCHAR(255), size INT)',
      'warehouse_exports (id INT, exporter_user_id INT, export_date DATETIME, reason TEXT, charging_station_id INT, destination_type VARCHAR(20), destination_name VARCHAR(255), destination_address VARCHAR(255), destination_note TEXT, created_at DATETIME)',
      'warehouse_export_items (id INT, export_id INT, commitment_id INT, supplier_id INT, pole_id INT, quantity INT, received_quantity INT, return_pending_quantity INT, returned_quantity INT)'
    ];
    for (const definition of definitions) await connection.query(`CREATE TEMPORARY TABLE ${definition}`);
    await connection.query("INSERT INTO users VALUES (1, 'Summary fixture')");
    await connection.query("INSERT INTO suppliers VALUES (1, 'A'),(2, 'B')");
    await connection.query("INSERT INTO charging_poles VALUES (1,'A','AC',30),(2,'B','DC',60),(3,'C','DC',30)");
    await connection.query("INSERT INTO warehouse_imports VALUES (1,1,'2026-01-01',NULL,NULL,NOW()),(2,1,'2026-01-02',NULL,NULL,NOW())");
    await connection.query('INSERT INTO warehouse_import_items VALUES (1,1,1,1,3),(2,1,1,2,5),(3,1,2,3,8),(4,2,1,2,7)');
    await connection.query("INSERT INTO warehouse_exports VALUES (1,1,'2026-01-01',NULL,NULL,'PROJECT','A',NULL,NULL,NOW()),(2,1,'2026-01-02',NULL,NULL,'PROJECT','B',NULL,NULL,NOW())");
    await connection.query('INSERT INTO warehouse_export_items VALUES (1,1,NULL,1,1,3,0,0,2),(2,1,NULL,1,2,5,0,0,0),(3,1,NULL,2,3,8,0,0,0),(4,2,NULL,1,2,7,0,0,0)');
    t.mock.method(pool, 'query', (...args) => connection.query(...args));
    const expected = [
      { charging_type: 'AC', power_kw: '30.00', quantity: '3' },
      { charging_type: 'DC', power_kw: '60.00', quantity: '12' }
    ];
    for (const list of [warehouse.listImports, warehouse.listExports]) {
      const filters = { search: 'Summary fixture', supplier_id: '1', date_from: '2026-01-01', date_to: '2026-01-02', limit: 1 };
      for (const page of [1, 2, 3]) {
        const result = await list({ ...filters, page });
        assert.deepEqual(result.summary, expected);
        assert.equal(result.pagination.total, 2);
        assert.equal(result.items.length, page === 3 ? 0 : 1);
      }
      const oneDay = await list({ ...filters, date_to: '2026-01-01' });
      assert.equal(Number(oneDay.summary[1].quantity), 5);
      const empty = await list({ ...filters, date_from: '2026-02-01' });
      assert.deepEqual(empty.summary, []);
      assert.equal(empty.pagination.total, 0);
      const all = await list({ ...filters, supplier_id: '' });
      assert.deepEqual(all.summary.map(row => [row.charging_type, Number(row.power_kw), Number(row.quantity)]),
        [['AC', 30, 3], ['DC', 30, 8], ['DC', 60, 12]]);
    }
    const otherDestination = await warehouse.listExports({ destination_type: 'WAREHOUSE' });
    assert.deepEqual(otherDestination.summary, []);
  } finally {
    t.mock.restoreAll();
    for (const table of tables) await connection.query(`DROP TEMPORARY TABLE IF EXISTS ${table}`);
    connection.release();
  }
});
