const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const access = require('../src/modules/leads/services/leadAccessService');
const assignment = require('../src/modules/leads/services/leadAssignmentService');
const leadService = require('../src/modules/leads/services/leadService');
const journeyActivity = require('../src/modules/leads/services/journeyActivityService');
const journeySync = require('../src/modules/leads/services/journeySyncService');
const { isGdtt, isGdkv } = require('../src/constants/salesRanks');

const user = (department, chuc_vu = '', role = 'SALES') => ({
  id: 7, role, status: 'ACTIVE',
  custom_data: { department, chuc_vu }
});

const users = [
  { id: 7, full_name: 'GĐTTKD mới', role: 'SALES', status: 'ACTIVE',
    custom_data: JSON.stringify({ department: 'Phòng kinh doanh bán lẻ', chuc_vu: 'Giám đốc Trung tâm Kinh doanh' }) },
  { id: 8, full_name: 'GĐKV mới', role: 'SALES', status: 'ACTIVE',
    custom_data: JSON.stringify({ department: 'Phòng kinh doanh bán lẻ', chuc_vu: 'Giám đốc Khu vực' }) },
  { id: 9, full_name: 'Nhân viên khác', role: 'SALES', status: 'ACTIVE',
    custom_data: JSON.stringify({ department: 'Phòng Nhân sự', chuc_vu: 'Chuyên viên' }) }
];

test('business access accepts the merged sales department', () => {
  const gdttkd = access.context(user('Phòng kinh doanh bán lẻ', 'Giám đốc Trung tâm Kinh doanh'));
  assert.equal(gdttkd.canAccess, true);
  assert.equal(gdttkd.isBusiness, true);
  assert.equal(gdttkd.isGdtt, true);
  const gdkv = access.context(user('Phòng kinh doanh bán lẻ', 'Giám đốc Khu vực'));
  assert.equal(gdkv.canAccess, true);
  assert.equal(gdkv.isGdkv, true);
  const renamedGdtt = access.context(user('Trung tâm kinh doanh bán lẻ và bán hàng dự án', 'Giám đốc Trung tâm Kinh doanh'));
  assert.equal(renamedGdtt.canAccess, true);
  assert.equal(renamedGdtt.isBusiness, true);
  assert.equal(renamedGdtt.isGdtt, true);
  const renamedGdkv = access.context(user('Trung tâm kinh doanh bán lẻ và bán hàng dự án', 'Giám đốc Khu vực'));
  assert.equal(renamedGdkv.isGdkv, true);
});

test('business access keeps old departments and excludes non-sales departments', () => {
  const oldGdkv = access.context(user('Trung tâm KD miền Bắc', 'Giám đốc Khu vực'));
  assert.equal(oldGdkv.canAccess, true);
  assert.equal(oldGdkv.isGdkv, true);
  assert.equal(access.context(user('Phòng Nhân sự', 'Chuyên viên')).canAccess, false);
  assert.equal(access.context(user('Kênh Nhà phân phối', 'Trưởng kênh', 'SALES')).canAccess, true);
});

test('NPP channel accepts both old and new department names', () => {
  for (const dept of ['Kênh Nhà phân phối', 'Phòng kinh doanh bán buôn', 'Trung tâm kinh doanh bán buôn']) {
    const ctx = access.context(user(dept, 'Trưởng phòng phụ trách kênh NPP'));
    assert.equal(ctx.canViewAll, true, dept);
    assert.equal(isGdkv('Trưởng phòng phụ trách kênh NPP', dept), true, dept);
    assert.equal(isGdtt('Phó Tổng Giám đốc Quản lý và Phát triển Nhà phân phối', dept), true, dept);
  }
  const renamed = access.context(user('Phòng kinh doanh bán buôn', 'Trưởng phòng phụ trách kênh NPP'));
  assert.equal(renamed.isBusiness, true);
  assert.equal(renamed.isGdkv, true);
  assert.equal(access.context(user('Phòng kinh doanh bán buôn', 'Trưởng kênh', 'CTV')).canViewAll, false);
});

test('getSalesCandidates filters by department or returns every business sales account', async (t) => {
  t.mock.method(pool, 'query', async () => [users]);
  const inDept = await assignment.getSalesCandidates('Phòng kinh doanh bán lẻ');
  assert.deepEqual(inDept.map((row) => row.id), [7, 8]);
  const anyDept = await assignment.getSalesCandidates(null);
  assert.deepEqual(anyDept.map((row) => row.id), [7, 8]);
});

test('auto-route falls back to any active GĐTTKD when routing department has none', async (t) => {
  const lead = {
    id: 42, customer_classification: 'TIEM_NANG', assigned_user_id: null,
    assigned_department: null, region: 'Bac', journey_id: 'j1', stage: 'NEW',
    external_crm_id: null, consultation_status: null, first_contact_at: null,
    custom_data: {}
  };
  t.mock.method(leadService, 'getRoutingDepartment', async () => 'Trung tâm KD miền Bắc');
  t.mock.method(journeyActivity, 'log', async () => {});
  t.mock.method(journeySync, 'recomputeStage', async () => {});
  const conn = {
    async query(sql) {
      if (sql.includes('ORDER BY id')) return [users];
      if (sql.includes('FOR UPDATE')) return [[lead]];
      if (sql.includes("SELECT id, full_name, role, status, custom_data FROM users WHERE id = ?")) {
        return [[users[0]]];
      }
      if (sql.includes('INSERT INTO lead_assignments')) return [{ insertId: 1 }, undefined];
      if (sql.includes('SELECT * FROM leads WHERE id = ?')) return [[{ ...lead, assigned_user_id: 7 }]];
      return [[], undefined];
    },
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    async release() {}
  };
  const result = await assignment.tryAutoRoute(lead, { id: 99, role: 'SYSTEM' }, { conn });
  assert.equal(result.routed, true);
  assert.equal(result.department, 'Trung tâm KD miền Bắc');
  assert.equal(result.autoAssigned.id, 7);
});
