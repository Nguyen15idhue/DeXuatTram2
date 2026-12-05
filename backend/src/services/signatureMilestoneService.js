const record = async (connection, proposalId, kind) => {
  if (!['normal', 'manual', 'chairman'].includes(kind)) throw new Error('Invalid signature milestone');
  if (kind === 'normal') {
    const [[counts]] = await connection.query(`
      SELECT SUM(total) AS total, SUM(pending) AS pending
      FROM (
        SELECT COUNT(*) AS total, COUNT(CASE WHEN status NOT IN ('SIGNED','SKIPPED') THEN 1 END) AS pending
        FROM proposal_signature_configs WHERE proposal_id=? AND status<>'CANCELLED'
        UNION ALL
        SELECT COUNT(*) AS total, COUNT(CASE WHEN status NOT IN ('SIGNED','SKIPPED') THEN 1 END) AS pending
        FROM proposal_initial_signature_configs WHERE proposal_id=? AND status<>'CANCELLED'
      ) signers`, [proposalId, proposalId]);
    if (!Number(counts.total) || Number(counts.pending)) return;
  }
  let [rounds] = await connection.query(
    'SELECT id FROM proposal_signature_rounds WHERE proposal_id=? ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE', [proposalId]);
  if (!rounds.length) {
    const [created] = await connection.query(
      'INSERT INTO proposal_signature_rounds (proposal_id) VALUES (?)', [proposalId]);
    rounds = [{ id: created.insertId }];
  }
  if (kind === 'chairman') {
    await connection.query(
      'UPDATE proposal_signature_rounds SET chairman_uploaded_at=COALESCE(chairman_uploaded_at,NOW()) WHERE id=?',
      [rounds[0].id]);
  } else {
    await connection.query(`UPDATE proposal_signature_rounds
      SET completion_source=IF(signing_completed_at IS NULL,?,completion_source),
          signing_completed_at=COALESCE(signing_completed_at,NOW()) WHERE id=?`, [kind, rounds[0].id]);
  }
};

module.exports = { record };
