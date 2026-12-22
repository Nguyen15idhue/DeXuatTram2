const { values } = require('../../../utils/multiValueFilter');

// Chuẩn hóa không dấu + lower (bỏ đ/Đ) — khớp mặt phẳng so sánh CI của utf8mb4
const normalizeText = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/Đ/g, 'D')
  .toLowerCase()
  .trim();

// Value miền (Bắc/Trung/Nam, nhãn "Miền Bắc..." hoặc "Bac" không dấu) -> pattern LIKE.
// Pattern so sánh dưới collation CI của utf8mb4 nên '%bac%' khớp cả "Bắc"/"bắc".
const regionPattern = (value) => {
  const normalized = normalizeText(value);
  if (normalized.includes('bac')) return '%bac%';
  if (normalized.includes('trung')) return '%trung%';
  if (normalized.includes('nam')) return '%nam%';
  return null;
};

const regionLikeSql = (patternCount) => Array.from({ length: patternCount },
  () => "LOWER(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(ur.custom_data, '$.vung_mien')) USING utf8mb4)) LIKE ?")
  .join(' OR ');

// id người phụ trách đọc từ custom_data.nguoi_phu_trach — chấp nhận OBJECT {id|user_id|value},
// chuỗi JSON kép ('{"id":5}') và số thuần; giá trị không phải số -> NULL (chỉ xét người tạo).
const responsibleIdSql = (alias) => {
  const raw = `JSON_EXTRACT(${alias}.custom_data, '$.nguoi_phu_trach')`;
  const unquoted = `JSON_UNQUOTE(${raw})`;
  const parsed = `CASE WHEN JSON_VALID(${unquoted}) THEN CAST(${unquoted} AS JSON) ELSE NULL END`;
  const candidate = `COALESCE(
    JSON_UNQUOTE(JSON_EXTRACT(${parsed}, '$.id')),
    JSON_UNQUOTE(JSON_EXTRACT(${parsed}, '$.user_id')),
    JSON_UNQUOTE(JSON_EXTRACT(${parsed}, '$.value')),
    CASE WHEN ${unquoted} REGEXP '^[1-9][0-9]{0,9}$' THEN ${unquoted} END)`;
  return `CAST(${candidate} AS UNSIGNED)`;
};

// EXISTS: CÓ người (tạo HOẶC phụ trách) khớp danh sách pattern miền (semantics OR).
const userRegionExistsSql = (creatorExpr, responsibleExpr, patterns) =>
  `EXISTS (SELECT 1 FROM users ur WHERE ur.id IN (${creatorExpr}, ${responsibleExpr})
    AND (${regionLikeSql(patterns.length)}))`;

// Đẩy điều kiện lọc miền theo USER (người tạo hoặc người phụ trách) vào where.
// - regions rỗng / toàn giá trị lạ -> không đẩy clause (bỏ lọc), như hành vi cũ của
//   proposalAdvancedFilters; option `missing` chỉ trang Trình ký tự xử lý riêng.
// - options.creatorExpr/responsibleExpr: ghi đè expression (mặc định theo alias đề xuất).
const addUserRegionFilter = (where, params, regions, options = {}) => {
  const patterns = [...new Set(values(regions).map(regionPattern).filter(Boolean))];
  if (!patterns.length) return;
  const alias = options.alias || 'p';
  const creator = options.creatorExpr || `${alias}.user_id`;
  const responsible = options.responsibleExpr || responsibleIdSql(alias);
  where.push(userRegionExistsSql(creator, responsible, patterns));
  params.push(...patterns);
};

// Không user nào (tạo/phụ trách) có miền — dùng cho option "__missing__" của Trình ký.
const userRegionMissingSql = (creatorExpr, responsibleExpr) =>
  `NOT EXISTS (SELECT 1 FROM users ur WHERE ur.id IN (${creatorExpr}, ${responsibleExpr})
    AND JSON_UNQUOTE(JSON_EXTRACT(ur.custom_data, '$.vung_mien')) IS NOT NULL
    AND JSON_UNQUOTE(JSON_EXTRACT(ur.custom_data, '$.vung_mien')) NOT IN ('', 'null'))`;

module.exports = {
  normalizeText, regionPattern, responsibleIdSql,
  userRegionExistsSql, addUserRegionFilter, userRegionMissingSql
};
