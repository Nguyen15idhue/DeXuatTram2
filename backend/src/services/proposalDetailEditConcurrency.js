const enabled = () => process.env.PROPOSAL_DETAIL_EDIT_ENABLED === 'true';

const versionColumn = active => active
  ? `, (SELECT CAST(COALESCE(MAX(a.id), 0) AS CHAR)
          FROM proposal_detail_edit_audits a WHERE a.proposal_id = station_proposals.id) AS detail_edit_version`
  : '';

const assertUnchanged = async (connection, proposalId, version, active) => {
  if (!active) return;
  if (typeof version !== 'string' || !/^\d+$/.test(version)) {
    throw new Error('Không xác định được phiên bản sửa chi tiết của đề xuất');
  }
  const [proposals] = await connection.query('SELECT id FROM station_proposals WHERE id = ? FOR UPDATE', [proposalId]);
  if (!proposals.length) throw Object.assign(new Error('Không tìm thấy đề xuất'), { statusCode: 404 });
  const [audits] = await connection.query(
    'SELECT CAST(id AS CHAR) AS id FROM proposal_detail_edit_audits WHERE proposal_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE',
    [proposalId]
  );
  if ((audits[0]?.id || '0') !== version) {
    throw Object.assign(new Error('Đề xuất vừa được sửa chi tiết; hãy tải lại trước khi lưu'), { statusCode: 409 });
  }
};

module.exports = { enabled, versionColumn, assertUnchanged };
