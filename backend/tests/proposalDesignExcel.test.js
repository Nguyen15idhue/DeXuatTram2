const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const pool = require('../src/utils/db');
const dynamicUtils = require('../src/modules/dynamic-data/services/dynamicUtils');
const proposalDesignService = require('../src/modules/proposals/services/proposalDesignService');
const { buildWorkbook, mapProposalRow } = require('../src/modules/proposals/danh-gia-layout/services/proposalDesignExcelService');

const fieldDefs = [
  {
    key: 'mo_hinh_dau_tu',
    options: JSON.stringify([{ value: 'NQ_LK', label: 'Nhượng quyền + Liên kết' }])
  },
  {
    key: 'status',
    options: JSON.stringify([{ value: 'DESIGNING', label: 'Đang đánh giá layout' }])
  }
];

test('exports layout rows with display labels and committed pole scale', async () => {
  const proposal = {
    id: 12,
    ma_de_xuat: 'NQ_LK_HCM_0012',
    user_name: 'Nguyễn An',
    owner_department: 'Kênh Nhà phân phối',
    manager_name: 'Trần Bình',
    address: 'Quận 1, TP.HCM',
    created_at: new Date('2026-12-10T02:00:00.000Z'),
    updated_at: new Date('2026-12-10T03:00:00.000Z'),
    supplement_request_count: 2,
    status: 'DESIGNING',
    custom_data: {
      lk_ten_phap_nhan: 'Công ty Ví dụ',
      lk_sdt: '0900000000',
      mo_hinh_dau_tu: 'NQ_LK',
      province: 'TP.HCM',
      vung_mien: 'Nam',
      chot_so_luong_tru: [
        { mo_hinh: 'NQ', so_luong: 2, loai_tru: 'DC120Kw' },
        { mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60Kw' }
      ]
    }
  };

  const values = mapProposalRow(proposal, fieldDefs);
  assert.equal(values[0], 'NQ_LK_HCM_0012');
  assert.equal(values[1], 'Công ty Ví dụ');
  assert.equal(values[2], '0900000000');
  assert.equal(values[3], 'Nhượng quyền + Liên kết');
  assert.equal(values[4], 'NQ_2 DC120Kw + LK_1 DC60Kw');
  assert.equal(values[7], 'Miền Nam');
  assert.equal(values[13], 2);
  assert.equal(values[14], 'Đang đánh giá layout');

  const workbook = buildWorkbook([proposal], fieldDefs);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const parsed = new ExcelJS.Workbook();
  await parsed.xlsx.load(buffer);
  const sheet = parsed.getWorksheet('Đánh giá layout');
  assert.equal(sheet.getRow(1).getCell(1).value, 'Mã đề xuất');
  assert.equal(sheet.getRow(2).getCell(1).value, 'NQ_LK_HCM_0012');
  assert.equal(sheet.rowCount, 2);
});

test('exports every page while forwarding the selected tab, search, and filters', async t => {
  const calls = [];
  t.mock.method(pool, 'query', async () => [[{
    custom_data: JSON.stringify({ department: 'Công nghệ và Quy hoạch' })
  }]]);
  t.mock.method(dynamicUtils, 'getFieldDefinitionsByEntity', async () => []);
  t.mock.method(proposalDesignService, 'listProposals', async options => {
    calls.push(options);
    const proposals = options.page === 1
      ? Array.from({ length: 200 }, (_, index) => ({ id: index + 1, ma_de_xuat: `LAYOUT_${index + 1}` }))
      : [{ id: 201, ma_de_xuat: 'LAYOUT_201' }];
    return { proposals, pagination: { total: 201 } };
  });

  const filters = { proposalStatus: ['DESIGNING'], model: ['NQ', 'LK'] };
  const result = await proposalDesignService.exportProposals({
    user: { id: 10, role: 'SALES' },
    tab: 'pending',
    search: 'LAYOUT',
    filters
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.page), [1, 2]);
  assert.ok(calls.every(call => call.limit === 200));
  assert.ok(calls.every(call => call.tab === 'pending' && call.search === 'LAYOUT'));
  assert.ok(calls.every(call => call.filters === filters));

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.buffer);
  assert.equal(workbook.getWorksheet('Đánh giá layout').rowCount, 202);
  assert.match(result.filename, /^danh-gia-layout_pending_.*\.xlsx$/);
});
