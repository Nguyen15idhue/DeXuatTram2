const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');
const cmsApi = require('../src/services/cmsApiService');
const reports = require('../src/modules/reports/services/cmsReportService');
const areas = require('../src/services/cmsAreaSheetService');
const { createKeyedSheetWriter } = require('../src/services/cmsVehicleSheetService');

const config = { spreadsheetId: 'fixture', credentialsFile: 'fixture', tabName: areas.TAB_NAME };
const mockSheets = (t, rows, grid = {}) => {
  const writes = [];
  t.mock.method(google.auth.GoogleAuth.prototype, 'getClient', async () => ({}));
  t.mock.method(google, 'sheets', () => ({ spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: {
      sheetId: 9, title: areas.TAB_NAME, gridProperties: { rowCount: 100, columnCount: 26, ...grid }
    } }] } }),
    batchUpdate: async request => { writes.push(request); },
    values: {
      get: async () => ({ data: { values: rows } }),
      update: async request => { writes.push(request); },
      batchUpdate: async request => { writes.push(request); }
    }
  } }));
  return writes;
};
const writer = () => createKeyedSheetWriter(config, {
  headers: areas.HEADERS, key: 'areaId', keyLabel: 'mã khu vực', toRow: row => row.values
});
const waitRun = async run => {
  while (run.status === 'RUNNING') await new Promise(resolve => setImmediate(resolve));
};
const withEnv = (t, name, value) => {
  const old = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
};
const areaFixture = () => ({
  areaId: 1,
  parentId: null,
  name: 'Việt Nam',
  typeCode: 'C',
  latitude: 21.1436235,
  longitude: 105.8167173,
  radius: 500000,
  description: null,
  createdAt: '2025-07-01T09:12:27.330Z',
  updatedAt: '2025-07-01T09:12:27.330Z',
  taxAreaId: null,
  subAreas: [
    {
      areaId: 35396,
      parentId: 1,
      name: 'Thành phố Hà Nội',
      typeCode: 'P',
      radius: 50000,
      description: null,
      createdAt: '2025-07-01T09:12:27.369Z',
      updatedAt: '2025-07-01T09:12:27.369Z',
      taxAreaId: '101',
      subAreas: [
        {
          areaId: 35397,
          parentId: 35396,
          name: 'Phường Hoàn Kiếm',
          typeCode: 'W',
          radius: 5000,
          description: null,
          createdAt: '2025-07-01T09:12:27.400Z',
          updatedAt: '2025-07-01T09:12:27.400Z',
          taxAreaId: '10105001',
          subAreas: []
        }
      ]
    },
    {
      areaId: 35898,
      parentId: 1,
      name: 'Tỉnh Ninh Bình',
      typeCode: 'P',
      radius: 50000,
      description: null,
      createdAt: '2025-07-01T09:12:28.271Z',
      updatedAt: '2025-07-01T09:12:28.271Z',
      taxAreaId: '117',
      subAreas: [
        {
          areaId: 35899,
          parentId: 35898,
          name: 'Xã Gia Viễn',
          typeCode: 'W',
          radius: 5000,
          description: null,
          createdAt: '2025-07-01T09:12:28.300Z',
          updatedAt: '2025-07-01T09:12:28.300Z',
          taxAreaId: '11707001',
          subAreas: []
        }
      ]
    }
  ]
});

test('flattens the area tree pre-order into 11 columns and inherits the province', () => {
  assert.equal(areas.HEADERS.length, 11);
  const rows = areas.flattenAreaTree(areaFixture());
  assert.deepEqual(rows.map(row => row.areaId), [1, 35396, 35397, 35898, 35899]);
  const [root, hn, hoanKiem, ninhBinh, giaVien] = rows;
  assert.equal(root.values.length, 11);
  assert.deepEqual(root.values, [
    1, '', 'Việt Nam', 'C', '', '', '', 500000, '',
    '2025-07-01T09:12:27.330Z', '2025-07-01T09:12:27.330Z'
  ]);
  assert.deepEqual(hn.values, [
    35396, 1, 'Thành phố Hà Nội', 'P', 35396, 'Thành phố Hà Nội', '101', 50000, '',
    '2025-07-01T09:12:27.369Z', '2025-07-01T09:12:27.369Z'
  ]);
  assert.deepEqual(hoanKiem.values.slice(0, 7), [
    35397, 35396, 'Phường Hoàn Kiếm', 'W', 35396, 'Thành phố Hà Nội', '10105001'
  ]);
  assert.deepEqual(giaVien.values.slice(0, 7), [
    35899, 35898, 'Xã Gia Viễn', 'W', 35898, 'Tỉnh Ninh Bình', '11707001'
  ]);
  assert.equal(ninhBinh.values[4], 35898);
  assert.equal(ninhBinh.values[5], 'Tỉnh Ninh Bình');
  assert.equal(hoanKiem.values[7], 5000);
  assert.equal(hoanKiem.values[8], '');
});

test('passes unknown type codes through and keeps empty optional fields', () => {
  const tree = areaFixture();
  const ward = tree.subAreas[0].subAreas[0];
  ward.typeCode = 'D';
  ward.taxAreaId = null;
  ward.parentId = null;
  const row = areas.flattenAreaTree(tree).find(item => item.areaId === 35397);
  assert.equal(row.values[3], 'D');
  assert.equal(row.values[1], '');
  assert.equal(row.values[6], '');
  assert.equal(row.values[4], 35396);
  assert.equal(row.values[5], 'Thành phố Hà Nội');
});

test('tolerates nodes without a usable subAreas array', () => {
  const missing = areaFixture();
  delete missing.subAreas;
  assert.equal(areas.flattenAreaTree(missing).length, 1);
  const wrongType = areaFixture();
  wrongType.subAreas = 'oops';
  assert.equal(areas.flattenAreaTree(wrongType).length, 1);
});

test('rejects invalid CMS area payloads with 502', () => {
  assert.throws(() => areas.flattenAreaTree(null), /cây khu vực/);
  assert.throws(() => areas.flattenAreaTree([]), /cây khu vực/);
  assert.throws(() => areas.flattenAreaTree(areaFixture().subAreas), /cây khu vực/);
  assert.throws(() => areas.flattenAreaTree({ ...areaFixture(), areaId: 0 }), /mã khu vực/);
  assert.throws(() => areas.flattenAreaTree({ ...areaFixture(), areaId: null }), /mã khu vực/);
  assert.throws(() => areas.flattenAreaTree({ ...areaFixture(), areaId: 'abc' }), /mã khu vực/);
  assert.throws(() => areas.flattenAreaTree({ ...areaFixture(), createdAt: 'invalid' }), /ngày khu vực/);
  assert.throws(() => areas.flattenAreaTree({ ...areaFixture(), updatedAt: 'invalid' }), /ngày khu vực/);
  assert.throws(() => areas.flattenAreaTree({ ...areaFixture(), name: 123 }), /trường khu vực/);
  const nested = areaFixture();
  nested.subAreas[0].subAreas[0].areaId = 'abc';
  assert.throws(() => areas.flattenAreaTree(nested), /mã khu vực/);
});

test('area sheet config honors flag and rejects tab conflicts', t => {
  withEnv(t, 'CMS_AREA_SHEET_ENABLED', undefined);
  let baseTab = 'Tổng hợp';
  t.mock.method(reports, 'getConfig', () => ({
    configured: true, spreadsheetId: 'fixture', credentialsFile: 'fixture', tabName: baseTab
  }));
  let sheetConfig = areas.getConfig();
  assert.equal(sheetConfig.enabled, false);
  assert.equal(sheetConfig.configured, false);
  assert.match(sheetConfig.message, /CMS_AREA_SHEET_ENABLED/);
  process.env.CMS_AREA_SHEET_ENABLED = 'true';
  sheetConfig = areas.getConfig();
  assert.equal(sheetConfig.configured, true);
  assert.equal(sheetConfig.tabName, 'Danh_sach_dia_diem');
  baseTab = 'Danh_sach_dia_diem';
  sheetConfig = areas.getConfig();
  assert.equal(sheetConfig.configured, false);
  assert.match(sheetConfig.message, /trùng/);
});

test('fetches the area tree in one request without pagination params', async t => {
  withEnv(t, 'CMS_API_KEY', 'fixture');
  const requests = [];
  t.mock.method(global, 'fetch', async url => {
    requests.push(url);
    return Response.json({ result: 'success', tree: areaFixture() });
  });
  const client = cmsApi.createClient();
  const tree = await client.getAreaTree();
  assert.equal(tree.areaId, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, '/api/v1/admin/area');
  assert.equal(requests[0].searchParams.get('page'), null);
  assert.equal(requests[0].searchParams.get('limit'), null);
});

test('rejects an area response without a tree object', async t => {
  withEnv(t, 'CMS_API_KEY', 'fixture');
  t.mock.method(global, 'fetch', async () => Response.json({ result: 'success', areas: [] }));
  const client = cmsApi.createClient();
  await assert.rejects(client.getAreaTree(), /cây khu vực/);
});

test('manual area run refuses when the feature flag is off', t => {
  withEnv(t, 'CMS_AREA_SHEET_ENABLED', undefined);
  assert.throws(() => areas.startRun(), { statusCode: 503 });
});

test('manual and scheduled area runs share a lock and expose only counts', async t => {
  withEnv(t, 'CMS_AREA_SHEET_ENABLED', 'true');
  t.mock.method(reports, 'getConfig', () => ({ ...config, configured: true, tabName: 'Tổng hợp' }));
  t.mock.method(cmsApi, 'createClient', () => ({
    renewKey: async () => {},
    getAreaTree: async () => areaFixture()
  }));
  const writes = mockSheets(t, [areas.HEADERS]);
  const run = areas.startRun({ trigger: 'scheduled' });
  assert.throws(() => areas.startRun(), { statusCode: 409 });
  await waitRun(run);
  assert.equal(run.status, 'SUCCESS');
  assert.deepEqual(run.result, { total: 5, added: 5, updated: 0, skipped: 0 });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].requestBody.data[0].range.endsWith('!A2:K2'), true);
  assert.doesNotMatch(JSON.stringify(areas.getStatus()), /Việt Nam|Ninh Bình|Hoàn Kiếm/);
  assert.equal(areas.getStatus().tabName, 'Danh_sach_dia_diem');
});

test('writes by area ID, preserves empty cells and is idempotent', async t => {
  const writes = mockSheets(t, [areas.HEADERS, ['35397', 35396, 'Tên cũ']]);
  const sheet = await writer();
  const rows = areas.flattenAreaTree(areaFixture());
  rows.find(item => item.areaId === 35397).values[2] = 'Phường Hoàn Kiếm mới';
  assert.deepEqual(await sheet.write(rows), { added: 4, updated: 1, skipped: 0 });
  const data = writes[0].requestBody.data;
  assert.deepEqual(data.find(item => item.range.endsWith('!C2')).values, [['Phường Hoàn Kiếm mới']]);
  assert.equal(data.some(item => item.range.endsWith('!A3:K3')), true);
  assert.deepEqual(await sheet.write(rows), { added: 0, updated: 0, skipped: 5 });
  assert.equal(writes.length, 1);
});

test('refuses duplicate area keys and invalid headers before writing', async t => {
  const badWrites = mockSheets(t, [areas.HEADERS, ['35396'], ['35396']]);
  await assert.rejects(writer(), /A2 và A3/);
  assert.equal(badWrites.length, 0);
  const headerWrites = mockSheets(t, [['Sai'], ['35396']]);
  await assert.rejects(writer(), /Header.*không khớp/);
  assert.equal(headerWrites.length, 0);
});

test('expands the sheet grid before appending beyond the current row count', async t => {
  const big = areaFixture();
  big.subAreas[0].subAreas = Array.from({ length: 120 }, (_, i) => ({
    areaId: 40000 + i,
    parentId: 35396,
    name: `Xã ${i}`,
    typeCode: 'W',
    radius: 5000,
    description: null,
    createdAt: '2025-07-01T09:12:27.400Z',
    updatedAt: '2025-07-01T09:12:27.400Z',
    taxAreaId: '10105001',
    subAreas: []
  }));
  const writes = mockSheets(t, [areas.HEADERS], { rowCount: 10 });
  const sheet = await writer();
  const result = await sheet.write(areas.flattenAreaTree(big));
  assert.equal(result.added, 124);
  const expansion = writes[0].requestBody.requests[0].updateSheetProperties;
  assert.equal(expansion.properties.gridProperties.rowCount, 125);
  assert.equal(expansion.fields, 'gridProperties.rowCount');
  assert.equal(writes[1].requestBody.data.length, 124);
});

test('area worker runs once per Vietnam day at 06:00 and honors the flag', t => {
  const calls = [];
  let enabled = false;
  t.mock.method(areas, 'getConfig', () => ({ enabled, configured: enabled }));
  t.mock.method(areas, 'startRun', options => calls.push(options));
  const worker = require('../src/workers/cmsAreaSheetWorker');
  worker.tick(new Date('2026-12-04T23:00:00Z'));
  assert.equal(calls.length, 0);
  enabled = true;
  worker.tick(new Date('2026-12-04T23:00:30Z'));
  assert.equal(calls.length, 0);
  worker.tick(new Date('2026-12-05T23:00:00Z'));
  worker.tick(new Date('2026-12-05T23:00:30Z'));
  assert.deepEqual(calls, [{ trigger: 'scheduled' }]);
  worker.tick(new Date('2026-12-06T01:00:00Z'));
  assert.equal(calls.length, 1);
});
