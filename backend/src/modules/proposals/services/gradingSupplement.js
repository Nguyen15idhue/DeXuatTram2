const DEPARTMENTS = ['QH', 'PL'];
const LABELS = { QH: 'Quy hoạch', PL: 'Back Office (Pháp lý)' };

const parseParts = (value) => {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Dữ liệu yêu cầu bổ sung chấm điểm không hợp lệ');
  }
  const keys = Object.keys(parsed);
  if (!keys.length || keys.some((key) => !DEPARTMENTS.includes(key)
    || !parsed[key] || typeof parsed[key].reason !== 'string' || !parsed[key].reason.trim())) {
    throw new Error('Dữ liệu yêu cầu bổ sung chấm điểm không hợp lệ');
  }
  return parsed;
};

const isBlocked = (requests, department) => requests.some((request) => {
  const parts = parseParts(request.grading_supplement_parts);
  return parts === null || Object.prototype.hasOwnProperty.call(parts, department);
});

const formatDescription = (parts) => DEPARTMENTS
  .filter((department) => parts[department])
  .map((department) => `${LABELS[department]}: ${parts[department].reason}`)
  .join('\n\n');

const blockedSql = (department, alias = 'p') => `EXISTS (
  SELECT 1 FROM proposal_requests rs
  WHERE rs.proposal_id = ${alias}.id AND rs.request_type = 'SUPPLEMENT' AND rs.status = 'OPEN'
    AND (rs.grading_supplement_parts IS NULL
      OR JSON_CONTAINS_PATH(rs.grading_supplement_parts, 'one', '$.${department}') = 1)
)`;

module.exports = { DEPARTMENTS, LABELS, parseParts, isBlocked, formatDescription, blockedSql };
