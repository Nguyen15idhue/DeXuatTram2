const fail = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const PROPOSAL_TABLES = [
  ['requests', 'proposal_requests'],
  ['status_change_times', 'proposal_status_change_times'],
  ['report_documents', 'proposal_report_documents'],
  ['document_recoveries', 'proposal_document_recoveries'],
  ['chairman_files', 'proposal_chairman_files'],
  ['signature_configs', 'proposal_signature_configs'],
  ['initial_signature_configs', 'proposal_initial_signature_configs'],
  ['signature_rounds', 'proposal_signature_rounds']
];
const STATION_TABLES = [
  ['commitments', 'charging_station_commitments'],
  ['deployments', 'charging_station_deployments'],
  ['invoices', 'charging_station_invoices'],
  ['fulfillment_events', 'charging_station_fulfillment_events'],
  ['contract_files', 'charging_station_contract_files'],
  ['warehouse_exports', 'warehouse_exports'],
  ['warehouse_imports', 'warehouse_imports']
];
const STATION_CHILD_QUERIES = [
  ['warehouse_export_items', `SELECT i.* FROM warehouse_export_items i
     JOIN warehouse_exports e ON e.id = i.export_id WHERE e.charging_station_id = ? ORDER BY i.id`],
  ['warehouse_import_items', `SELECT i.* FROM warehouse_import_items i
     JOIN warehouse_imports w ON w.id = i.import_id WHERE w.charging_station_id = ? ORDER BY i.id`],
  ['acceptance_documents', `SELECT a.* FROM charging_station_acceptance_documents a
     JOIN charging_station_deployments d ON d.id = a.deployment_id WHERE d.charging_station_id = ? ORDER BY a.id`],
  ['acceptance_images', `SELECT i.* FROM charging_station_acceptance_images i
     JOIN charging_station_acceptance_documents a ON a.id = i.acceptance_document_id
     JOIN charging_station_deployments d ON d.id = a.deployment_id WHERE d.charging_station_id = ? ORDER BY i.id`],
  ['historical_managed_shipments', `SELECT h.* FROM historical_on_import_managed_shipments h
     JOIN warehouse_exports e ON e.id = h.export_id WHERE e.charging_station_id = ? ORDER BY h.export_id`]
];

const load = async (db, id) => {
  const [rows] = await db.query('SELECT * FROM station_proposals WHERE id = ?', [id]);
  if (!rows.length) throw fail('Không tìm thấy đề xuất', 404);
  const [fields] = await db.query(
    'SELECT * FROM field_definitions WHERE entity = ? ORDER BY `key`, id',
    ['station_proposals']
  );
  const related = {};
  for (const [name, table] of PROPOSAL_TABLES) {
    [related[name]] = await db.query(`SELECT * FROM ${table} WHERE proposal_id = ? ORDER BY ${table === 'proposal_status_change_times' ? 'proposal_id' : 'id'}`, [id]);
  }
  const [stations] = await db.query('SELECT * FROM charging_stations WHERE proposal_id = ? ORDER BY id', [id]);
  if (stations.length > 1) throw new Error('Có nhiều hồ sơ ON trạm cho cùng đề xuất');
  related.charging_station = stations[0] || null;
  for (const [name, table] of STATION_TABLES) {
    related[name] = [];
    if (related.charging_station) {
      [related[name]] = await db.query(`SELECT * FROM ${table} WHERE charging_station_id = ? ORDER BY id`, [related.charging_station.id]);
    }
  }
  for (const [name, sql] of STATION_CHILD_QUERIES) {
    related[name] = [];
    if (related.charging_station) {
      [related[name]] = await db.query(sql, [related.charging_station.id]);
    }
  }
  return { proposal: rows[0], fields, related };
};

module.exports = { load };
