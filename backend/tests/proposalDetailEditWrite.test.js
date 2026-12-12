const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const service = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditWriteService');

test.after(() => pool.end());

const actor = { id: 2, role: 'SUPER_ADMIN', tokenVersion: 4 };

const fixture = (t, { role = 'SUPER_ADMIN', version = 4, auditError = false, targetExists = true, ownerId = 10, definitions = [],
  commitments = null, total = null, station = null, listRows = [] } = {}) => {
  const calls = [];
  t.mock.method(pool, 'getConnection', async () => ({
    beginTransaction: async () => calls.push(['begin']),
    query: async (sql, params) => {
      calls.push([sql, params]);
      if (sql.includes('SELECT id, role, status, token_version FROM users')) return [[{ id: 2, role, status: 'ACTIVE', token_version: version }]];
      if (sql.includes('SELECT id FROM users')) return [targetExists ? [{ id: params[0] }] : []];
      if (sql.includes('FROM charging_stations')) return [station ? [station] : []];
      if (sql.includes('FROM field_definitions')) {
        return [sql.includes('AND id = ?') ? definitions.filter(item => item.id === params[1]) : definitions];
      }
      if (sql.includes('FROM data_list_rows')) return [listRows];
      if (sql.includes('FROM station_proposals')) return [[{
        id: 7, user_id: ownerId, description: 'Mới hơn khi mở form', owner_phone: 'invalid legacy',
        address: 'Địa chỉ mới', latitude: '10.00000000', land_type: null, chot_so_luong_tru: commitments, tong_gia_tri_chot: total,
        custom_data: { ma_de_xuat: 'NQ_HCM_0001', legacy: 'preserve' }
      }]];
      if (sql.includes('SELECT id, target_user_id FROM proposal_requests')) {
        return [[{ id: 1, target_user_id: ownerId }, { id: 2, target_user_id: ownerId }]];
      }
      if (sql.includes('INSERT INTO proposal_detail_edit_audits') && auditError) throw new Error('audit failed');
      return [{ insertId: 1, affectedRows: 1 }];
    },
    commit: async () => calls.push(['commit']),
    rollback: async () => calls.push(['rollback']),
    release: () => calls.push(['release'])
  }));
  return calls;
};

test('super admin applies selected fields to the latest locked row and audits the actual old value', async t => {
  const calls = fixture(t);
  const result = await service.update(7, { changes: { description: 'Sửa đặc quyền' }, reason: 'Hiệu chỉnh' }, actor);
  assert.deepEqual(result.changes.description, { old: 'Mới hơn khi mở form', new: 'Sửa đặc quyền' });
  const write = calls.find(([sql]) => sql.startsWith('UPDATE station_proposals'));
  assert.match(write[0], /SET `description` = \? WHERE id = \?/);
  assert.deepEqual(write[1], ['Sửa đặc quyền', 7]);
  const audit = calls.find(([sql]) => sql.includes('INSERT INTO proposal_detail_edit_audits'));
  assert.deepEqual(JSON.parse(audit[1][4]), result.changes);
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['commit', 'release']);
});

test('rejects unsupported fields and invalid changed fields without committing', async t => {
  const calls = fixture(t);
  await assert.rejects(service.update(7, { changes: { status: 'ACTIVE' } }, actor), { statusCode: 400 });
  assert.equal(calls.length, 0);
  await assert.rejects(service.update(7, { changes: { owner_phone: '' } }, actor), { statusCode: 400 });
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['rollback', 'release']);
  await assert.rejects(service.update(7, { changes: { address: ' ' } }, actor), { statusCode: 400 });
  await assert.rejects(service.update(7, { changes: { land_type: 'invalid' } }, actor), { statusCode: 400 });
  await assert.rejects(service.update(7, { changes: { latitude: '1e1' } }, actor), { statusCode: 400 });
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')), false);
});

test('revoked super admin and audit failure rollback without success', async t => {
  const calls = fixture(t, { role: 'ADMIN' });
  await assert.rejects(service.update(7, { changes: { description: 'new' } }, actor), { statusCode: 403 });
  assert.equal(calls.some(([sql]) => sql.includes('FROM station_proposals')), false);
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['rollback', 'release']);
});

test('audit failure rolls back the proposed update', async t => {
  const calls = fixture(t, { auditError: true });
  await assert.rejects(service.update(7, { changes: { description: 'new' } }, actor), /audit failed/);
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['rollback', 'release']);
  assert.equal(calls.some(([name]) => name === 'commit'), false);
});

test('changing proposal code updates only its JSON key and advances its sequence', async t => {
  const calls = fixture(t);
  const result = await service.update(7, { changes: { ma_de_xuat: 'NQ_LK_HCM_0042' } }, actor);
  assert.deepEqual(result.changes.ma_de_xuat, { old: 'NQ_HCM_0001', new: 'NQ_LK_HCM_0042' });
  const write = calls.find(([sql]) => sql.startsWith('UPDATE station_proposals'));
  assert.match(write[0], /JSON_SET\(CASE WHEN custom_data IS NULL OR JSON_TYPE\(custom_data\) = 'NULL'/);
  assert.match(write[0], /'\$\.ma_de_xuat', \?\)/);
  assert.deepEqual(write[1], ['NQ_LK_HCM_0042', 7]);
  const sequence = calls.find(([sql]) => sql.includes('INSERT INTO proposal_sequences'));
  assert.deepEqual(sequence[1], ['NQ_LK_HCM', 42]);
});

test('invalid proposal codes are rejected without writes', async t => {
  const calls = fixture(t);
  for (const code of ['', ' ', ' TEST ', 'TEST\nCODE', 'X'.repeat(51), null]) {
    await assert.rejects(service.update(7, { changes: { ma_de_xuat: code } }, actor), { statusCode: 400 });
  }
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')), false);
});

test('changing the owner transfers only selected open owner tasks in the same transaction', async t => {
  const calls = fixture(t);
  const result = await service.update(7, { changes: { user_id: 11 } }, actor);
  assert.deepEqual(result.changes.user_id, { old: 10, new: 11 });
  assert.deepEqual(result.changes.owner_tasks, {
    old: [{ id: 1, target_user_id: 10 }, { id: 2, target_user_id: 10 }],
    new: [{ id: 1, target_user_id: 11 }, { id: 2, target_user_id: 11 }]
  });
  const taskWrite = calls.find(([sql]) => sql.startsWith('UPDATE proposal_requests'));
  assert.deepEqual(taskWrite[1], [11, 1, 2]);
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['commit', 'release']);
});

test('changing to a missing owner fails before updating the proposal or tasks', async t => {
  const calls = fixture(t, { targetExists: false });
  await assert.rejects(service.update(7, { changes: { user_id: 11 } }, actor), { statusCode: 400 });
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals') || sql.startsWith('UPDATE proposal_requests')), false);
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['rollback', 'release']);
});

test('an ownerless proposal can be assigned while explicitly identified owner tasks move with it', async t => {
  const calls = fixture(t, { ownerId: null });
  const result = await service.update(7, { changes: { user_id: 11 } }, actor);
  assert.deepEqual(result.changes.user_id, { old: null, new: 11 });
  assert.deepEqual(result.changes.owner_tasks.old.map(row => row.target_user_id), [null, null]);
  const query = calls.find(([sql]) => sql.includes('SELECT id, target_user_id FROM proposal_requests'));
  assert.deepEqual(query[1], [7, null, null]);
});

test('the owner cannot be cleared, including on an already ownerless proposal', async t => {
  const calls = fixture(t, { ownerId: null });
  await assert.rejects(service.update(7, { changes: { user_id: null, description: 'new' } }, actor), { statusCode: 400 });
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')), false);
});

test('updates selected people and proposal code together without changing ownership or other JSON keys', async t => {
  const calls = fixture(t);
  const result = await service.update(7, { changes: {
    nguoi_de_xuat: { id: 11 }, nguoi_phu_trach: { id: '12' },
    sales_quan_ly: null, ma_de_xuat: 'NQ_HCM_0042', description: 'Cập nhật'
  } }, actor);
  assert.deepEqual(result.changes.nguoi_phu_trach, { old: null, new: { id: 12 } });
  assert.equal(Object.hasOwn(result.changes, 'sales_quan_ly'), false);
  const write = calls.find(([sql]) => sql.startsWith('UPDATE station_proposals'));
  assert.equal((write[0].match(/custom_data = JSON_SET/g) || []).length, 1);
  assert.match(write[0], /'\$\.nguoi_de_xuat', CAST\(\? AS JSON\)/);
  assert.match(write[0], /'\$\.nguoi_phu_trach', CAST\(\? AS JSON\)/);
  assert.deepEqual(write[1], ['Cập nhật', '{"id":11}', '{"id":12}', 'NQ_HCM_0042', 7]);
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE proposal_requests')), false);
});

test('rejects invalid or nonexistent selected person and rolls back before writing', async t => {
  const calls = fixture(t, { targetExists: false });
  for (const value of [0, {}, { id: 0 }, { id: 1, role: 'SUPER_ADMIN' }, { id: 1.5 }]) {
    await assert.rejects(service.update(7, { changes: { nguoi_phu_trach: value } }, actor), { statusCode: 400 });
  }
  await assert.rejects(service.update(7, { changes: { nguoi_phu_trach: { id: 11 } } }, actor), { statusCode: 400 });
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')), false);
});

test('updates selected scalar dynamic fields without replacing other JSON keys', async t => {
  const calls = fixture(t, { definitions: [
    { key: 'legacy', label: 'Ghi chú cũ', source_type: 'json', type: 'text', required: 1 },
    { key: 'so_tien', label: 'Số tiền', source_type: 'json', type: 'number', required: 0 }
  ] });
  const result = await service.update(7, { changes: { description: 'Mới' },
    dynamic_changes: { legacy: 'Mới hơn', so_tien: 0 } }, actor);
  assert.deepEqual(result.changes['custom_data.legacy'], { old: 'preserve', new: 'Mới hơn' });
  assert.deepEqual(result.changes['custom_data.so_tien'], { old: null, new: 0 });
  const write = calls.find(([sql]) => sql.startsWith('UPDATE station_proposals'));
  assert.match(write[0], /custom_data = JSON_SET/);
  assert.deepEqual(write[1], ['Mới', '$.legacy', '"Mới hơn"', '$.so_tien', '0', 7]);
  const audit = calls.find(([sql]) => sql.includes('INSERT INTO proposal_detail_edit_audits'));
  assert.deepEqual(JSON.parse(audit[1][4]), result.changes);
});

test('dynamic fields validate only changed values and reject unsupported or unsafe fields', async t => {
  const calls = fixture(t, { definitions: [
    { key: 'legacy', label: 'Ghi chú cũ', source_type: 'json', type: 'text', required: 1 },
    { key: 'so_tien', label: 'Số tiền', source_type: 'json', type: 'number', required: 0 },
    { key: 'file_khac', label: 'Tệp', source_type: 'json', type: 'file', required: 0 }
  ] });
  for (const dynamic_changes of [
    { status: 'ACTIVE' },
    { loai_tru: 'DC' },
    { file_bc_dx: '1' },
    { ma_de_xuat: 'NEW' },
    { 'a.b': 'x' },
    { legacy: '  ' },
    { so_tien: 'Infinity' },
    { file_khac: '1' },
    { unknown: 'x' }
  ]) {
    await assert.rejects(service.update(7, { dynamic_changes }, actor), { statusCode: 400 });
  }
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')), false);
  const result = await service.update(7, { changes: { description: 'Mới' },
    dynamic_changes: { legacy: 'preserve' } }, actor);
  assert.deepEqual(Object.keys(result.changes), ['description']);
});

test('stores committed pole rows with manually selected prices and exact total', async t => {
  const calls = fixture(t);
  const rows = [
    { mo_hinh: 'NQ', loai_tru: 'DC120', so_luong: 3, gia_chot: '0.10' },
    { mo_hinh: 'LK', loai_tru: 'DC60', so_luong: 1, gia_chot: 0 }
  ];
  const result = await service.update(7, { changes: { chot_so_luong_tru: rows } }, actor);
  assert.equal(result.changes.tong_gia_tri_chot.new, '0.30');
  assert.equal(result.changes.chot_so_luong_tru.new[0].thanh_tien, '0.30');
  assert.equal(result.changes.chot_so_luong_tru.new[1].gia_chot, 0);
  const write = calls.find(([sql]) => sql.startsWith('UPDATE station_proposals'));
  assert.deepEqual(write[1], [JSON.stringify(result.changes.chot_so_luong_tru.new), '0.30', 7]);
  assert.equal(calls.some(([sql]) => /UPDATE (charging_stations|charging_station_commitments|warehouse_)/.test(sql)), false);
  assert.ok(calls.some(([sql]) => sql.includes('INSERT INTO proposal_detail_edit_audits')));
});

test('rejects invalid committed pole rows without updating the proposal', async t => {
  const calls = fixture(t);
  const valid = { mo_hinh: 'NQ', loai_tru: 'DC120', so_luong: 1, gia_chot: 0 };
  for (const rows of [
    {}, [null], [{ ...valid, mo_hinh: 'NQ_LK' }], [{ ...valid, loai_tru: ' ' }],
    [{ ...valid, so_luong: 0 }], [{ ...valid, gia_chot: -1 }],
    [{ ...valid, gia_uu_dai: '0.001' }],
    [{ ...valid, source_key: 'x' }, { ...valid, source_key: 'x' }]
  ]) {
    await assert.rejects(service.update(7, { changes: { chot_so_luong_tru: rows } }, actor), { statusCode: 400 });
  }
  assert.equal(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')), false);
});

test('allows price changes for linked ON but blocks changing committed pole structure', async t => {
  const old = [{ source_key: 'line:1', mo_hinh: 'NQ', loai_tru: 'DC120', pole_id: 5,
    so_luong: 2, gia_chot: '1.00', thanh_tien: '2.00' }];
  const calls = fixture(t, { commitments: old, total: '2.00', station: { id: 8 } });
  const result = await service.update(7, { changes: {
    chot_so_luong_tru: [{ ...old[0], gia_chot: '0.10' }]
  } }, actor);
  assert.equal(result.changes.tong_gia_tri_chot.new, '0.20');
  for (const rows of [
    [{ ...old[0], so_luong: 1 }], [{ ...old[0], loai_tru: 'DC60' }], [], null
  ]) {
    await assert.rejects(service.update(7, { changes: { chot_so_luong_tru: rows } }, actor), { statusCode: 409 });
  }
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
  assert.equal(calls.some(([sql]) => /UPDATE (charging_stations|charging_station_commitments|warehouse_)/.test(sql)), false);
});

test('audit failure rolls back committed pole changes', async t => {
  const calls = fixture(t, { auditError: true });
  await assert.rejects(service.update(7, { changes: { chot_so_luong_tru: [
    { mo_hinh: 'NQ', loai_tru: 'DC120', so_luong: 1, gia_chot: 1 }
  ] } }, actor), /audit failed/);
  assert.ok(calls.some(([sql]) => sql.startsWith('UPDATE station_proposals')));
  assert.deepEqual(calls.slice(-2).map(([name]) => name), ['rollback', 'release']);
});

test('validates changed dates and datetimes as real calendar values', async t => {
  const calls = fixture(t, { definitions: [
    { key: 'ngay', label: 'Ngày', source_type: 'json', type: 'date', required: 0 },
    { key: 'thoi_gian', label: 'Thời gian', source_type: 'json', type: 'datetime', required: 0 }
  ] });
  const result = await service.update(7, { dynamic_changes: {
    ngay: '2024-02-29', thoi_gian: '2024-02-29T23:59:59'
  } }, actor);
  assert.equal(result.changes['custom_data.ngay'].new, '2024-02-29');
  for (const dynamic_changes of [
    { ngay: '2025-02-29' }, { ngay: '2024-13-01' }, { ngay: '2024-1-01' },
    { thoi_gian: '2024-02-30T12:00' }, { thoi_gian: '2024-02-29T24:00' },
    { thoi_gian: '2024-02-29T23:60' }, { thoi_gian: '2024-02-29T12:00Z' }
  ]) await assert.rejects(service.update(7, { dynamic_changes }, actor), { statusCode: 400 });
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});

test('validates the changed land type using its current fixed-field options', async t => {
  const calls = fixture(t, { definitions: [{ key: 'land_type', label: 'Loại đất',
    source_type: 'fixed', type: 'select', required: 0,
    options: JSON.stringify([{ value: 'Đất ở' }, { value: 'Đất khác' }]) }] });
  const result = await service.update(7, { changes: { land_type: 'Đất ở' } }, actor);
  assert.equal(result.changes.land_type.new, 'Đất ở');
  await assert.rejects(service.update(7, { changes: { land_type: 'Không hợp lệ' } }, actor), { statusCode: 400 });
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});

test('validates manual selections and cascading data list values against the selected parent', async t => {
  const calls = fixture(t, {
    definitions: [
      { key: 'vung', label: 'Vùng', source_type: 'json', type: 'select', required: 1,
        options: JSON.stringify([{ value: 'Bắc' }, { value: 'Nam' }]) },
      { key: 'tinh', label: 'Tỉnh', source_type: 'json', type: 'select', required: 1,
        data_list_id: 1, data_list_column: 'ten', parent_field: 'vung' },
      { key: 'nhom', label: 'Nhóm', source_type: 'json', type: 'multiselect', required: 1,
        options: JSON.stringify([{ value: 'A' }, { value: 'B' }]) }
    ],
    listRows: [{ data: { vung: 'Bắc', ten: 'Hà Nội' } }, { data: JSON.stringify({ vung: 'Nam', ten: 'HCM' }) }]
  });
  const result = await service.update(7, { dynamic_changes: { vung: 'Bắc', tinh: 'Hà Nội', nhom: ['A', 'B'] } }, actor);
  assert.equal(result.changes['custom_data.tinh'].new, 'Hà Nội');
  for (const dynamic_changes of [
    { vung: 'Khác' }, { vung: 'Bắc', tinh: 'HCM' }, { tinh: 'HCM' },
    { nhom: [] }, { nhom: ['A', 'C'] }, { nhom: 'A' }
  ]) await assert.rejects(service.update(7, { dynamic_changes }, actor), { statusCode: 400 });
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});

test('dynamic user fields verify the target and normalize its id', async t => {
  const calls = fixture(t, { definitions: [{ key: 'nhan_su', label: 'Nhân sự', source_type: 'json', type: 'user' }] });
  const result = await service.update(7, { dynamic_changes: { nhan_su: { id: '12' } } }, actor);
  assert.deepEqual(result.changes['custom_data.nhan_su'].new, { id: 12 });
  for (const value of [12, {}, { id: 0 }, { id: 1, role: 'ADMIN' }]) {
    await assert.rejects(service.update(7, { dynamic_changes: { nhan_su: value } }, actor), { statusCode: 400 });
  }
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});

test('validates selected dynamic table rows without replacing other proposal fields', async t => {
  const calls = fixture(t, {
    definitions: [{ key: 'chi_phi_lk', label: 'Chi phí', source_type: 'json', type: 'table', required: 0,
      source_config: JSON.stringify({ min_rows: 0, max_rows: 2, columns: [
        { key: 'loai', label: 'Loại', column_type: 'select', required: true,
          data_list_id: 1, data_list_column: 'ten' },
        { key: 'tien', label: 'Số tiền', column_type: 'number', required: true }
      ] }) }],
    listRows: [{ data: { ten: 'Vận chuyển' } }]
  });
  const result = await service.update(7, { dynamic_changes: {
    chi_phi_lk: [{ loai: 'Vận chuyển', tien: 0, legacy: 'giữ nguyên' }]
  } }, actor);
  assert.deepEqual(result.changes['custom_data.chi_phi_lk'].new, [{ loai: 'Vận chuyển', tien: 0, legacy: 'giữ nguyên' }]);
  for (const value of [
    [{}], [{ loai: 'Không có', tien: 1 }], [{ loai: 'Vận chuyển', tien: 'abc' }],
    [null], Array(3).fill({ loai: 'Vận chuyển', tien: 1 })
  ]) await assert.rejects(service.update(7, { dynamic_changes: { chi_phi_lk: value } }, actor), { statusCode: 400 });
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});

test('resolves referenced table options and cascading columns using their data-list column names', async t => {
  const calls = fixture(t, {
    definitions: [
      { id: 8, key: 'chi_phi', label: 'Chi phí', source_type: 'json', type: 'table',
        source_config: { columns: [
          { key: 'mien', field_id: 9, column_type: 'select', required: true },
          { key: 'tinh', column_type: 'select', required: true, data_list_id: 1,
            data_list_column: 'ten_tinh', parent_column: 'mien' },
          { key: 'ghi_chu', field_id: 10, options_source: 'manual', required: true }
        ] } },
      { id: 9, key: 'region_ref', type: 'select', data_list_id: 1, data_list_column: 'vung' },
      { id: 10, key: 'choice_ref', type: 'select', data_list_id: 1, data_list_column: 'vung',
        options: [{ value: 'A' }] }
    ],
    listRows: [{ data: { vung: 'Bắc', ten_tinh: 'Hà Nội' } }, { data: { vung: 'Nam', ten_tinh: 'HCM' } }]
  });
  const row = { mien: 'Bắc', tinh: 'Hà Nội', ghi_chu: 'A' };
  const result = await service.update(7, { dynamic_changes: { chi_phi: [row] } }, actor);
  assert.deepEqual(result.changes['custom_data.chi_phi'].new, [row]);
  await assert.rejects(service.update(7, { dynamic_changes: { chi_phi: [{ ...row, tinh: 'HCM' }] } }, actor), { statusCode: 400 });
  await assert.rejects(service.update(7, { dynamic_changes: { chi_phi: [{ ...row, ghi_chu: 'Bắc' }] } }, actor), { statusCode: 400 });
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});

test('basic endpoint rejects unfinished pole and non-scalar edits even when called directly', async t => {
  const calls = fixture(t, { definitions: [
    { key: 'ghi_chu', label: 'Ghi chú', source_type: 'json', type: 'text' },
    { key: 'bang', label: 'Bảng', source_type: 'json', type: 'table' }
  ] });
  const options = { basicOnly: true };
  await assert.rejects(service.update(7, { changes: { chot_so_luong_tru: [] } }, actor, options), { statusCode: 400 });
  await assert.rejects(service.update(7, { dynamic_changes: { bang: [] } }, actor, options), { statusCode: 400 });
  const saved = await service.update(7, { dynamic_changes: { ghi_chu: 'Mới' } }, actor, options);
  assert.equal(saved.changes['custom_data.ghi_chu'].new, 'Mới');
  assert.equal(calls.filter(([sql]) => sql.startsWith('UPDATE station_proposals')).length, 1);
});
