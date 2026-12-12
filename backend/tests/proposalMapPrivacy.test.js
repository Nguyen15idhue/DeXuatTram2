const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET ||= 'proposal-map-privacy-test';
const pool = require('../src/utils/db');
const proposalService = require('../src/modules/proposals/services/proposalService');
const router = require('../src/modules/proposals/routes/proposals');
const { forMap } = require('../src/modules/proposals/de-xuat/services/proposalMapDisplay');

const proposal = {
  id: 10, latitude: 21, longitude: 105, status: 'PENDING',
  address: 'Địa chỉ riêng', mo_hinh_dau_tu: 'NQ_LK', ma_de_xuat: 'DX10',
  owner_name: 'Chủ đề xuất', owner_phone: '0999999999', loai_tru: '',
  tdt_tru: JSON.stringify([{ loai_tru: 'AC 7', so_luong: 5 }]),
  loai_tru_nq: JSON.stringify([{ loai_tru: 'DC 30', so_luong: 1 }]),
  loai_tru_lk: [{ loai_tru: 'DC 60', so_luong: 2 }],
  chot_so_luong_tru: JSON.stringify([
    { mo_hinh: 'NQ', loai_tru: 'DC 120', so_luong: 2, gia_chot: 123456 },
    { mo_hinh: 'NQ', loai_tru: 'DC 120', so_luong: 1, gia_chot: 123456 },
    { mo_hinh: 'LK', loai_tru: 'DC 60', so_luong: 6, gia_chot: 999999 }
  ])
};

test('map pole summaries preserve the two popup calculations without exposing model tables', () => {
  const result = forMap({ ...proposal, map_pole_groups: [{ label: 'Trụ NQ', value: 'bí mật' }] }, { role: 'SALES' });
  assert.equal(result.map_pole_summary, '1× DC 30 + 2× DC 60 (tổng 3 trụ)');
  assert.equal(result.nearby_pole_summary, '5× AC 7 + 1× DC 30 + 2× DC 60 (tổng 8 trụ)');
  for (const key of ['address', 'mo_hinh_dau_tu', 'tdt_tru', 'loai_tru_nq', 'loai_tru_lk', 'chot_so_luong_tru', 'map_pole_groups']) {
    assert.equal(Object.hasOwn(result, key), false, key);
  }
  assert.equal(proposal.address, 'Địa chỉ riêng');
  assert.equal(forMap({ ...proposal, mo_hinh_dau_tu: 'LK', loai_tru_lk: [] }, { role: 'CTV' }).map_pole_summary, '');
  assert.equal(forMap({ ...proposal, mo_hinh_dau_tu: 'NQ', loai_tru_nq: null, loai_tru: 'DC 20' }, { role: 'CTV' }).map_pole_summary, 'DC 20');
});

test('admin map groups prefer committed rows and never expose their price data', () => {
  for (const role of ['ADMIN', 'SUPER_ADMIN']) {
    const result = forMap(proposal, { role });
    assert.deepEqual(result.map_pole_groups, [
      { label: 'Trụ NQ', value: '3× DC 120' },
      { label: 'Trụ LK', value: '6× DC 60' }
    ]);
    assert.equal(Object.hasOwn(result, 'chot_so_luong_tru'), false);
    assert.doesNotMatch(JSON.stringify(result), /:123456|:999999|gia_chot/);
  }
  const partial = forMap({ ...proposal, chot_so_luong_tru: [{ mo_hinh: 'NQ', loai_tru: 'DC 120', so_luong: 1 }] }, { role: 'ADMIN' });
  assert.deepEqual(partial.map_pole_groups, [{ label: 'Trụ NQ', value: '1× DC 120' }]);
  const legacy = forMap({ ...proposal, chot_so_luong_tru: [{ mo_hinh: 'NQ_LK', loai_tru: 'DC 60', so_luong: 2 }] }, { role: 'ADMIN' });
  assert.deepEqual(legacy.map_pole_groups, [{ label: 'Trụ chưa xác định mô hình', value: '2× DC 60' }]);
});

test('admin map groups use model-specific proposed rows only when committed rows are absent', () => {
  for (const committed of [null, '[]', []]) {
    const result = forMap({ ...proposal, chot_so_luong_tru: committed }, { role: 'ADMIN' });
    assert.deepEqual(result.map_pole_groups, [
      { label: 'Trụ NQ', value: '1× DC 30' },
      { label: 'Trụ LK', value: '2× DC 60' }
    ]);
  }
  for (const [model, label, value] of [
    ['NQ', 'Trụ NQ', '1× DC 30'],
    ['LK', 'Trụ LK', '2× DC 60'],
    ['TDT', 'Trụ TDT', '5× AC 7']
  ]) {
    const result = forMap({ ...proposal, mo_hinh_dau_tu: model, chot_so_luong_tru: null }, { role: 'ADMIN' });
    assert.deepEqual(result.map_pole_groups, [{ label, value }]);
  }
});

test('invalid committed data is reported without substituting proposed rows', () => {
  for (const committed of ['{broken', {}, [{ mo_hinh: 'NQ', loai_tru: 'DC 30', so_luong: 'bad' }]]) {
    const result = forMap({ ...proposal, chot_so_luong_tru: committed }, { role: 'ADMIN' });
    assert.equal(result.map_pole_groups.at(-1).label, 'Trụ chốt');
    assert.match(result.map_pole_groups.at(-1).value, /không hợp lệ/);
    assert.doesNotMatch(JSON.stringify(result.map_pole_groups), /DC 30|DC 60/);
  }
});

test('map queries load committed data only for privileged callers', async () => {
  const oldQuery = pool.query;
  const queries = [];
  pool.query = async (sql) => { queries.push(sql); return [[]]; };
  try {
    await proposalService.getAllProposals();
    await proposalService.getProposalById(10);
    await proposalService.getAllProposals(true, true);
    await proposalService.getProposalById(10, true, true);
    for (const sql of queries.slice(0, 2)) assert.doesNotMatch(sql, /p\.chot_so_luong_tru/);
    for (const sql of queries.slice(2)) assert.match(sql, /p\.chot_so_luong_tru/);
    for (const sql of queries.slice(0, 2)) assert.doesNotMatch(sql, /on_workflow_status/);
    for (const sql of queries.slice(2)) assert.match(sql, /on_workflow_status/);
    const onData = { ...proposal, on_workflow_status: 'ONBOARDING', on_contract_status: 'DONE',
      status_started_at: '2026-12-01T10:00:00+07:00', status_started_estimated: false,
      map_status_started_at: '2026-12-02T10:00:00+07:00', map_status_started_estimated: true };
    for (const key of ['on_workflow_status', 'on_contract_status', 'status_started_at', 'status_started_estimated', 'map_status_started_at', 'map_status_started_estimated']) {
      assert.equal(Object.hasOwn(forMap(onData, null), key), false, key);
    }
    assert.equal(forMap(onData, { role: 'CTV' }).on_workflow_status, 'ONBOARDING');
    assert.equal(forMap(onData, { role: 'CTV' }).map_status_started_at, onData.map_status_started_at);
  } finally {
    pool.query = oldQuery;
  }
});

test('map endpoints enforce current account role and session for both list and item', async () => {
  const oldQuery = pool.query;
  const oldAll = proposalService.getAllProposals;
  const oldOne = proposalService.getProposalById;
  const accounts = new Map([
    [1, { id: 1, role: 'SUPER_ADMIN', status: 'ACTIVE', token_version: 0 }],
    [2, { id: 2, role: 'ADMIN', status: 'ACTIVE', token_version: 0 }],
    [3, { id: 3, role: 'SALES', status: 'ACTIVE', token_version: 0 }],
    [4, { id: 4, role: 'CTV', status: 'ACTIVE', token_version: 0 }],
    [5, { id: 5, role: 'NPP', status: 'ACTIVE', token_version: 0 }],
    [6, { id: 6, role: 'MKT', status: 'ACTIVE', token_version: 0 }],
    [7, { id: 7, role: 'ADMIN', status: 'LOCKED', token_version: 0 }],
    [8, { id: 8, role: 'ADMIN', status: 'ACTIVE', token_version: 1 }],
    [9, { id: 9, role: 'SALES', status: 'ACTIVE', token_version: 0, department: 'Ban Tổng Giám đốc' }],
    [10, { id: 10, role: 'MKT', status: 'ACTIVE', token_version: 0, department: '  BAN  TONG GIAM DOC  ' }],
    [11, { id: 11, role: 'CTV', status: 'ACTIVE', token_version: 0, department: 'Phòng khác' }],
    [12, { id: 12, role: 'SALES', status: 'LOCKED', token_version: 0, department: 'Ban Tổng Giám đốc' }],
    [13, { id: 13, role: 'SALES', status: 'ACTIVE', token_version: 1, department: 'Ban Tổng Giám đốc' }],
    [14, { id: 14, role: 'SALES', status: 'ACTIVE', token_version: 0, department: 'Ban Tổng Giám đốc khác' }],
    [15, { id: 15, role: 'SALES', status: 'INACTIVE', token_version: 0, department: 'Ban Tổng Giám đốc' }]
  ]);
  pool.query = async (sql, params) => {
    assert.match(sql, /FROM users WHERE id/);
    const user = accounts.get(params[0]);
    if (sql.includes('JSON_EXTRACT')) return [user?.status === 'ACTIVE' ? [{ department: user.department }] : []];
    return [user ? [user] : []];
  };
  let includeCommitted, includeOnDetails;
  const withStatusTime = { ...proposal, map_status_started_at: '2026-12-01T10:00:00+07:00', map_status_started_estimated: false };
  proposalService.getAllProposals = async (flag, onDetails) => { includeCommitted = flag; includeOnDetails = onDetails; return [withStatusTime]; };
  proposalService.getProposalById = async (id, flag, onDetails) => {
    includeCommitted = flag;
    includeOnDetails = onDetails;
    return id === '10' ? withStatusTime : null;
  };
  const app = express();
  app.use('/api/proposals', router);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/proposals`;
  const token = (id, role = 'ADMIN') => jwt.sign({ id, role, tokenVersion: 0 }, process.env.JWT_SECRET);
  try {
    for (const path of ['', '/10']) {
      for (const id of [null, 1, 2, 3, 4, 5, 6, 9, 10, 11, 14, 15]) {
        const res = await fetch(base + path, id ? { headers: { authorization: `Bearer ${token(id)}` } } : {});
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        const body = await res.json();
        const item = path ? body.data : body.data[0];
        const isAdmin = id === 1 || id === 2;
        const canSeeGroups = isAdmin || id === 9 || id === 10;
        assert.equal(includeCommitted, canSeeGroups);
        assert.equal(includeOnDetails, !!id);
        assert.equal(Object.hasOwn(item, 'map_status_started_at'), !!id);
        assert.equal(Object.hasOwn(item, 'map_status_started_estimated'), !!id);
        assert.equal(Object.hasOwn(item, 'chot_so_luong_tru'), false);
        if (isAdmin) {
          assert.equal(item.address, proposal.address);
          assert.equal(item.mo_hinh_dau_tu, 'NQ_LK');
        } else {
          for (const key of ['address', 'mo_hinh_dau_tu', 'tdt_tru', 'loai_tru_nq', 'loai_tru_lk']) {
            assert.equal(Object.hasOwn(item, key), false, `${path} user ${id}: ${key}`);
          }
          assert.equal(item.map_pole_summary, '1× DC 30 + 2× DC 60 (tổng 3 trụ)');
        }
        if (canSeeGroups) {
          assert.equal(item.map_pole_groups[0].value, '3× DC 120');
          assert.doesNotMatch(JSON.stringify(item), /:123456|:999999|gia_chot/);
        } else {
          assert.equal(Object.hasOwn(item, 'map_pole_groups'), false);
        }
        if (!id) assert.equal(Object.hasOwn(item, 'owner_phone'), false);
      }
      assert.equal((await fetch(base + path, { headers: { authorization: 'Bearer invalid' } })).status, 401);
      const expired = jwt.sign({ id: 2, role: 'ADMIN', tokenVersion: 0 }, process.env.JWT_SECRET, { expiresIn: -1 });
      assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${expired}` } })).status, 401);
      assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${token(7)}` } })).status, 403);
      assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${token(8)}` } })).status, 401);
      assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${token(12)}` } })).status, 403);
      assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${token(13)}` } })).status, 401);
      assert.equal((await fetch(base + path, { headers: { authorization: `Bearer ${token(99)}` } })).status, 401);
    }
    accounts.get(9).department = 'Phòng khác';
    const changed = await fetch(base, { headers: { authorization: `Bearer ${token(9)}` } });
    assert.equal(Object.hasOwn((await changed.json()).data[0], 'map_pole_groups'), false);
    accounts.get(11).department = 'Ban Tổng Giám đốc';
    const granted = await fetch(`${base}/10`, { headers: { authorization: `Bearer ${token(11)}` } });
    assert.equal((await granted.json()).data.map_pole_groups[0].value, '3× DC 120');
    assert.equal((await fetch(`${base}/11`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    pool.query = oldQuery;
    proposalService.getAllProposals = oldAll;
    proposalService.getProposalById = oldOne;
  }
});
