const GROUPS = {
  identity: ['id', 'user_id', 'submission_source', 'tracking_code', 'submitter_ip'],
  location: ['latitude', 'longitude', 'owner_name', 'owner_phone', 'address', 'area', 'land_type', 'description'],
  workflow: ['status', 'paused_from_status', 'paused_at', 'reject_reason', 'reviewed_by', 'reviewed_at',
    'approved_at', 'supplement_deadline_at', 'transition_deadline_at', 'info_completed_at', 'note',
    'quy_hoach_score', 'quy_hoach_note', 'phap_ly_score', 'phap_ly_note', 'review_level',
    'countdown_calendar_id', 'signature_completed_at'],
  links: ['station_id', 'journey_id', 'signed_file_id', 'bc_dx_template_id', 'bc_dx_generated_at',
    'pending_station_code', 'ngay_du_kien_on'],
  commitments: ['chot_so_luong_tru', 'tong_gia_tri_chot'],
  dynamic: ['custom_data', 'ma_de_xuat_gen'],
  timestamps: ['created_at', 'updated_at']
};
const groupByColumn = new Map(Object.entries(GROUPS).flatMap(([group, names]) => names.map(name => [name, group])));

const load = async db => {
  const [columns] = await db.query(
    `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS column_type, IS_NULLABLE AS nullable,
            COLUMN_DEFAULT AS default_value, EXTRA AS extra
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'station_proposals'
      ORDER BY ORDINAL_POSITION`
  );
  if (!columns.length) throw new Error('Không đọc được schema station_proposals');
  const [foreignKeys] = await db.query(
    `SELECT COLUMN_NAME AS column_name, REFERENCED_TABLE_NAME AS referenced_table,
            REFERENCED_COLUMN_NAME AS referenced_column
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'station_proposals'
        AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY COLUMN_NAME, CONSTRAINT_NAME`
  );
  const [dependents] = await db.query(
    `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name,
            REFERENCED_TABLE_NAME AS referenced_table, REFERENCED_COLUMN_NAME AS referenced_column
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE()
        AND REFERENCED_TABLE_NAME IN ('station_proposals', 'charging_stations', 'charging_station_deployments',
          'warehouse_exports', 'warehouse_imports', 'proposal_report_documents', 'proposal_signature_rounds')
      ORDER BY REFERENCED_TABLE_NAME, TABLE_NAME, COLUMN_NAME`
  );
  return {
    columns: columns.map(column => ({
      ...column,
      group: groupByColumn.get(column.name) || 'unclassified',
      generated: /\b(?:VIRTUAL|STORED) GENERATED\b/i.test(column.extra || ''),
      primary_id: column.name === 'id'
    })),
    foreign_keys: foreignKeys,
    dependent_foreign_keys: dependents,
    unclassified_columns: columns.filter(column => !groupByColumn.has(column.name)).map(column => column.name)
  };
};

const inspectDynamicData = (value, fields) => {
  const data = typeof value === 'string' ? JSON.parse(value) : value;
  if (data == null) return { valid_object: true, unconfigured_keys: [] };
  if (typeof data !== 'object' || Array.isArray(data)) {
    return { valid_object: false, unconfigured_keys: [] };
  }
  const configured = new Set(fields.filter(field => field.source_type === 'json').map(field => field.key));
  return { valid_object: true, unconfigured_keys: Object.keys(data).filter(key => !configured.has(key)).sort() };
};

module.exports = { load, inspectDynamicData };
