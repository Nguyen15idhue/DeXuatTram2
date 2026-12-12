const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const people = require('../src/modules/proposals/services/proposalPeopleService');
const users = require('../src/modules/identity/accounts/adminUser.service');
const access = require('../src/modules/proposals/services/proposalAccessService');
const stations = require('../src/modules/charging-stations/services/chargingStationService');
const controller = require('../src/modules/proposals/admin-proposals/controllers/adminProposalController');

test.after(() => pool.end());

test('enriches user fields in one query and computes detail access from role and branch', async t => {
  const rows = [
    { id: 1, full_name: 'Super', role: 'SUPER_ADMIN' },
    { id: 2, full_name: 'Quản lý', role: 'SALES' },
    { id: 3, full_name: 'Người đề xuất', role: 'CTV' }
  ];
  let queries = 0;
  t.mock.method(pool, 'query', async () => { queries++; return [rows]; });
  t.mock.method(users, 'getBranchIds', async () => [3]);
  const fields = [{ key: 'nguoi_de_xuat', type: 'user' }, { key: 'sales_quan_ly', type: 'user' },
    { key: 'nguoi_giao_phu_trach', type: 'user' }];
  const proposal = { user_id: 3, nguoi_de_xuat: '{"id":3}', sales_quan_ly: { id: 2 },
    nguoi_giao_phu_trach: { id: 1 },
    custom_data: { nguoi_de_xuat: '{"id":3}', sales_quan_ly: { id: 2 } } };
  const result = await people.enrichProposalPeople(proposal, fields, { id: 3, role: 'NPP' });
  assert.equal(queries, 1);
  assert.equal(result.proposal.nguoi_de_xuat.label, 'Người đề xuất');
  assert.equal(result.proposal.custom_data.sales_quan_ly.label, 'Quản lý');
  assert.equal(result.userDetailAccess[3], true);
  assert.equal(result.userDetailAccess[2], false);
  const admin = await people.enrichProposalPeople(proposal, fields, { id: 4, role: 'ADMIN' });
  assert.equal(admin.userDetailAccess[1], false);
  assert.equal(admin.userDetailAccess[2], true);
  const ctv = await people.enrichProposalPeople(proposal, fields, { id: 3, role: 'CTV' });
  assert.equal(ctv.userDetailAccess[3], false);
  const superAdmin = await people.enrichProposalPeople(proposal, fields, { id: 1, role: 'SUPER_ADMIN' });
  assert.equal(superAdmin.userDetailAccess[1], true);
});

test('missing user remains identifiable and query errors are not hidden', async t => {
  t.mock.method(pool, 'query', async () => [[]]);
  const fields = [{ key: 'nguoi_de_xuat', type: 'user' }];
  const proposal = { nguoi_de_xuat: { id: 99 }, custom_data: {} };
  const result = await people.enrichProposalPeople(proposal, fields, { id: 1, role: 'SUPER_ADMIN' });
  assert.deepEqual(result.proposal.nguoi_de_xuat, { id: 99 });
  assert.equal(result.userDetailAccess[99], undefined);
  pool.query = async () => { throw new Error('database unavailable'); };
  await assert.rejects(people.enrichProposalPeople(proposal, fields, { id: 1, role: 'SUPER_ADMIN' }), /database unavailable/);
});

const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; }
});

test('linked ON detail requires both scopes and handles missing ON records', async t => {
  const req = { params: { id: '10' }, user: { id: 1, role: 'SALES' } };
  t.mock.method(access, 'loadAccessRow', async () => ({ id: 10 }));
  let allowed = true;
  t.mock.method(access, 'canViewProposal', async () => allowed);
  let rows = [];
  t.mock.method(pool, 'query', async () => [rows]);
  let detailCalls = 0;
  let denyStation = true;
  t.mock.method(stations, 'getChargingStationDetail', async (id, user) => {
    detailCalls++;
    assert.equal(id, 50);
    assert.equal(user, req.user);
    if (denyStation) throw Object.assign(new Error('Không có quyền xem ON trạm này'), { statusCode: 403 });
    return { id: 50, proposal_id: 10 };
  });
  let res = response();
  await controller.getChargingStation(req, res);
  assert.equal(res.body.data, null);
  assert.equal(detailCalls, 0);
  rows = [{ id: 50 }];
  res = response();
  await controller.getChargingStation(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
  denyStation = false;
  res = response();
  await controller.getChargingStation(req, res);
  assert.deepEqual(res.body.data, { id: 50, proposal_id: 10 });
  allowed = false;
  res = response();
  await controller.getChargingStation(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(detailCalls, 2);
});
