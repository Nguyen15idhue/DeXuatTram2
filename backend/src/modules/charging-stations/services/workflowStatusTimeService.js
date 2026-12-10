const pool = require('../../../utils/db');

const attachProposalStatusTimes = async (rows, { idKey = 'id', statusKey = 'status' } = {}) => {
  const ids = [...new Set(rows.map(row => Number(row[idKey])).filter(id => Number.isInteger(id) && id > 0))];
  if (!ids.length) return rows;
  const [times] = await pool.query(`
    SELECT p.id, p.status,
      DATE_FORMAT(COALESCE(
        IF(BINARY t.status = BINARY p.status, t.changed_at, NULL),
        IF(BINARY l.to_status = BINARY p.status, l.created_at, NULL),
        p.created_at
      ), '%Y-%m-%dT%H:%i:%s+07:00') AS status_started_at,
      IF((BINARY t.status = BINARY p.status AND t.changed_at IS NOT NULL)
         OR (BINARY l.to_status = BINARY p.status AND l.created_at IS NOT NULL), 0, 1) AS status_started_estimated
    FROM station_proposals p
    LEFT JOIN proposal_status_change_times t ON t.proposal_id = p.id
    LEFT JOIN proposal_activity_logs l ON l.id = (
      SELECT log.id FROM proposal_activity_logs log
       WHERE log.proposal_id = p.id AND
         (log.action = 'created' OR log.action = 'historical_import'
          OR (log.action = 'status_change' AND NOT (BINARY log.from_status <=> BINARY log.to_status)))
       ORDER BY log.created_at DESC, log.id DESC LIMIT 1
    )
    WHERE p.id IN (?)`, [ids]);
  const byId = new Map(times.map(time => [Number(time.id), time]));
  return rows.map(row => {
    const time = byId.get(Number(row[idKey]));
    if (!time || time.status !== row[statusKey]) return { ...row, status_started_at: null, status_started_estimated: false };
    return { ...row, status_started_at: time.status_started_at, status_started_estimated: !!time.status_started_estimated };
  });
};

module.exports = { attachProposalStatusTimes };
