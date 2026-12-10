const pool = require('../../../utils/db');
const { attachProposalStatusTimes } = require('./workflowStatusTimeService');

const ON_STATUSES = new Set(['ONBOARDING', 'DELIVERING', 'INSTALLING', 'ACCEPTANCE', 'CONFIGURING', 'OPERATING', 'CANCELLED']);

const laterTime = (first, second) => first > second ? first : second;

const attachMapStatusTimes = async rows => {
  const withProposalTimes = await attachProposalStatusTimes(rows);
  const ids = [...new Set(withProposalTimes
    .filter(row => row.status === 'DEPLOYING' && ON_STATUSES.has(row.on_workflow_status))
    .map(row => Number(row.id)).filter(id => Number.isInteger(id) && id > 0))];
  if (!ids.length) return withProposalTimes.map(row => ({
    ...row, map_status_started_at: row.status_started_at, map_status_started_estimated: row.status_started_estimated
  }));
  const [stations] = await pool.query(`
    SELECT cs.proposal_id, p.status AS proposal_status, cs.status AS on_workflow_status,
      cs.contract_status AS on_contract_status,
      DATE_FORMAT(cs.created_at, '%Y-%m-%dT%H:%i:%s+07:00') AS created_at,
      DATE_FORMAT(cs.map_onboarding_started_at, '%Y-%m-%dT%H:%i:%s+07:00') AS phase_started_at,
      DATE_FORMAT(COALESCE(cs.status_started_at,
        IF(BINARY status_log.to_status = BINARY cs.status, status_log.created_at, NULL)),
        '%Y-%m-%dT%H:%i:%s+07:00') AS on_started_at,
      DATE_FORMAT(phase_log.created_at, '%Y-%m-%dT%H:%i:%s+07:00') AS phase_log_at,
      JSON_UNQUOTE(JSON_EXTRACT(phase_log.changed_fields, '$.contract_status.new')) AS phase_log_status
    FROM charging_stations cs
    JOIN station_proposals p ON p.id = cs.proposal_id
    LEFT JOIN charging_station_activity_logs status_log ON status_log.id = (
      SELECT sl.id FROM charging_station_activity_logs sl
       WHERE sl.charging_station_id = cs.id
         AND cs.status_started_at IS NULL
         AND sl.action IN ('created', 'historical_import', 'status_changed', 'status_rolled_back',
           'manual_cancelled', 'manual_restored', 'auto_cancelled', 'installation_completed',
           'acceptance_passed', 'acceptance_failed', 'manual_marked_active', 'configuration_completed')
         AND (sl.action = 'created' OR NOT (BINARY sl.from_status <=> BINARY sl.to_status))
       ORDER BY sl.created_at DESC, sl.id DESC LIMIT 1
    )
    LEFT JOIN charging_station_activity_logs phase_log ON phase_log.id = (
      SELECT pl.id FROM charging_station_activity_logs pl
       WHERE pl.charging_station_id = cs.id
         AND cs.status = 'ONBOARDING' AND cs.map_onboarding_started_at IS NULL
         AND JSON_UNQUOTE(JSON_EXTRACT(pl.changed_fields, '$.contract_status.old')) IN ('NOT', 'DOING', 'DONE', 'CANCELLED')
         AND JSON_UNQUOTE(JSON_EXTRACT(pl.changed_fields, '$.contract_status.new')) IN ('NOT', 'DOING', 'DONE', 'CANCELLED')
         AND NOT ((JSON_UNQUOTE(JSON_EXTRACT(pl.changed_fields, '$.contract_status.old')) = 'DONE')
           <=> (JSON_UNQUOTE(JSON_EXTRACT(pl.changed_fields, '$.contract_status.new')) = 'DONE'))
       ORDER BY pl.created_at DESC, pl.id DESC LIMIT 1
    )
    WHERE cs.proposal_id IN (?)`, [ids]);
  const byId = new Map(stations.map(station => [Number(station.proposal_id), station]));
  return withProposalTimes.map(row => {
    let startedAt = row.status_started_at;
    let estimated = row.status_started_estimated;
    if (row.status === 'DEPLOYING' && ON_STATUSES.has(row.on_workflow_status)) {
      const station = byId.get(Number(row.id));
      if (!station || station.proposal_status !== row.status || station.on_workflow_status !== row.on_workflow_status
        || station.on_contract_status !== row.on_contract_status || !startedAt) {
        return { ...row, map_status_started_at: null, map_status_started_estimated: false };
      }
      let onTime = station.on_started_at;
      let onEstimated = false;
      if (station.on_workflow_status === 'ONBOARDING') {
        if (station.phase_started_at) {
          onTime = station.phase_started_at;
        } else if (onTime && station.phase_log_at &&
          (station.phase_log_status === 'DONE') === (station.on_contract_status === 'DONE')) {
          onTime = laterTime(onTime, station.phase_log_at);
        } else {
          onTime = station.created_at;
          onEstimated = true;
        }
      } else if (!onTime) {
        onTime = station.created_at;
        onEstimated = true;
      }
      if (!onTime) return { ...row, map_status_started_at: null, map_status_started_estimated: false };
      startedAt = laterTime(startedAt, onTime);
      estimated = estimated || onEstimated;
    }
    return { ...row, map_status_started_at: startedAt, map_status_started_estimated: estimated };
  });
};

module.exports = { attachMapStatusTimes };
