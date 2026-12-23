const test = require('node:test');
const assert = require('node:assert/strict');
const {
  regionPattern, responsibleIdSql, userRegionExistsSql,
  addUserRegionFilter, userRegionMissingSql
} = require('../src/modules/proposals/utils/userRegionFilter');
const { addProposalAdvancedFilters } = require('../src/modules/proposals/utils/proposalAdvancedFilters');

test('regionPattern nhận value có dấu, không dấu và nhãn Miền', () => {
  assert.equal(regionPattern('Bắc'), '%bac%');
  assert.equal(regionPattern('Bac'), '%bac%');
  assert.equal(regionPattern('Miền Bắc'), '%bac%');
  assert.equal(regionPattern('Trung'), '%trung%');
  assert.equal(regionPattern('Miền Trung'), '%trung%');
  assert.equal(regionPattern('Nam'), '%nam%');
  assert.equal(regionPattern('Miền Nam'), '%nam%');
  assert.equal(regionPattern(''), null);
  assert.equal(regionPattern('xyz'), null);
  assert.equal(regionPattern(undefined), null);
});

test('addUserRegionFilter không đẩy clause khi rỗng hoặc toàn giá trị lạ', () => {
  const where = [];
  const params = [];
  addUserRegionFilter(where, params, []);
  addUserRegionFilter(where, params, ['', null, undefined]);
  addUserRegionFilter(where, params, ['xyz']);
  assert.equal(where.length, 0);
  assert.equal(params.length, 0);
});

test('addUserRegionFilter sinh EXISTS theo người tạo OR người phụ trách', () => {
  const where = [];
  const params = [];
  addUserRegionFilter(where, params, ['Bắc'], { alias: 'p' });
  assert.equal(where.length, 1);
  assert.match(where[0], /EXISTS \(SELECT 1 FROM users ur WHERE ur\.id IN \(p\.user_id, CAST\(/);
  assert.match(where[0], /nguoi_phu_trach/);
  assert.match(where[0], /LIKE \?\)/);
  assert.deepEqual(params, ['%bac%']);
});

test('addUserRegionFilter dedupe pattern và nhận nhãn "Miền ..."', () => {
  const where = [];
  const params = [];
  addUserRegionFilter(where, params, ['Miền Bắc', 'Bac', 'Bắc'], { alias: 'p' });
  assert.equal(where.length, 1);
  assert.equal((where[0].match(/LIKE \?/g) || []).length, 1);
  assert.deepEqual(params, ['%bac%']);
});

test('addUserRegionFilterOR nhiều miền theo đúng thứ tự params', () => {
  const where = [];
  const params = [];
  addUserRegionFilter(where, params, ['Nam', 'Trung'], { alias: 'p' });
  assert.equal((where[0].match(/LIKE \?/g) || []).length, 2);
  assert.deepEqual(params, ['%nam%', '%trung%']);
});

test('addUserRegionFilter cho phép ghi đè creator/responsible expr (dataset Trình ký)', () => {
  const where = [];
  const params = [];
  addUserRegionFilter(where, params, ['Trung'], {
    creatorExpr: 'proposer_id', responsibleExpr: 'responsible_id'
  });
  assert.match(where[0], /ur\.id IN \(proposer_id, responsible_id\)/);
  assert.deepEqual(params, ['%trung%']);
});

test('responsibleIdSql xử lý OBJECT / chuỗi JSON / số thuần', () => {
  const sql = responsibleIdSql('p');
  assert.match(sql, /JSON_EXTRACT\(p\.custom_data, '\$\.nguoi_phu_trach'\)/);
  assert.match(sql, /JSON_VALID/);
  assert.match(sql, /'\$\.id'/);
  assert.match(sql, /'\$\.user_id'/);
  assert.match(sql, /'\$\.value'/);
  assert.match(sql, /\^\[1-9\]\[0-9\]\{0,9\}\$/);
  assert.match(sql, /CAST\([\s\S]* AS UNSIGNED\)/);
});

test('userRegionMissingSql là NOT EXISTS loại region rỗng/null', () => {
  const sql = userRegionMissingSql('proposer_id', 'responsible_id');
  assert.match(sql, /^NOT EXISTS/);
  assert.match(sql, /ur\.id IN \(proposer_id, responsible_id\)/);
  assert.match(sql, /NOT IN \('', 'null'\)/);
});

test('userRegionExistsSql đếm đúng số placeholder khớp params', () => {
  const sql = userRegionExistsSql('p.user_id', '0', ['%bac%', '%trung%']);
  assert.equal((sql.match(/LIKE \?/g) || []).length, 2);
});

test('addProposalAdvancedFilters dùng user-region clause thay vì vung_mien của đề xuất', async () => {
  const where = [];
  const params = [];
  await addProposalAdvancedFilters(where, params, { region: ['Bắc'] });
  assert.equal(where.length, 1);
  assert.doesNotMatch(where[0], /p\.custom_data, '\$\.vung_mien'/);
  assert.match(where[0], /EXISTS \(SELECT 1 FROM users ur/);
  assert.deepEqual(params, ['%bac%']);
});

test('addProposalAdvancedFilters bỏ lọc miền khi giá trị lạ (không lọc hết)', async () => {
  const where = [];
  const params = [];
  await addProposalAdvancedFilters(where, params, { region: ['no-such-region'] });
  assert.equal(where.length, 0);
  assert.equal(params.length, 0);
});
