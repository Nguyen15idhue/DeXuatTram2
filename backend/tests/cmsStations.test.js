const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');
const cmsApi = require('../src/services/cmsApiService');
const reports = require('../src/modules/reports/services/cmsReportService');
const stations = require('../src/services/cmsStationSheetService');
const { createKeyedSheetWriter } = require('../src/services/cmsVehicleSheetService');

const config = { spreadsheetId: 'fixture', credentialsFile: 'fixture', tabName: stations.TAB_NAME };
const mockSheets = (t, rows, { columnCount = 29 } = {}) => {
  const writes = [];
  t.mock.method(google.auth.GoogleAuth.prototype, 'getClient', async () => ({}));
  t.mock.method(google, 'sheets', () => ({ spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: {
      sheetId: 9, title: stations.TAB_NAME, gridProperties: { rowCount: 100, columnCount }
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
  headers: stations.HEADERS, key: 'stationId', keyLabel: 'mã trạm', toRow: row => row.values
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
const stationFixture = (overrides = {}) => ({
  stationId: 108,
  stationCode: 'E.AGI0019',
  name: 'TS_LK HKD THIỆN TRÍ',
  status: 'NORMAL',
  address: 'Số 0947, tổ 5F',
  latitude: 10.20482165,
  longitude: 104.90040829,
  areaId: 38563,
  operationalDate: null,
  vehicleTypes: ['CAR'],
  contactName: 'Mr Đẩu',
  contactPhone: '0919355515',
  phone: '0900000000',
  chargeOperator: { name: 'TMT' },
  chargePoints: [
    { type: 'DC', power: 60000, connected: 1, chargeConnectors: [{ status: 'AVAILABLE' }, { status: 'CHARGING' }] },
    { type: 'AC', power: 30000, connected: 0, chargeConnectors: [{ status: 'AVAILABLE' }] },
    { type: 'AC', power: 3000, connected: 1, chargeConnectors: [{ status: 'AVAILABLE' }, { status: 'AVAILABLE' }] }
  ],
  connectors: { totalDCConnectors: 4, totalACConnectors: 4, availableDCConnectors: 0, availableACConnectors: 0 },
  totalTransactions: 6,
  totalEnergy: 11500,
  createdAt: '2026-12-21T07:40:58.645Z',
  updatedAt: '2026-12-21T08:57:01.268Z',
  ...overrides
});

test('projects 29 columns and drops poles at or below 3kW from every pole and connector count', () => {
  assert.equal(stations.HEADERS.length, 29);
  const row = stations.projectStation(stationFixture());
  assert.equal(row.stationId, '108');
  assert.deepEqual(row.values, [
    '108', 'E.AGI0019', 'TS_LK HKD THIỆN TRÍ', 'Đang hoạt động', 'Số 0947, tổ 5F',
    10.20482165, 104.90040829, 38563,
    null, 'CAR',
    'Mr Đẩu', '0919355515', 'TMT',
    2, 1, 1, 1, 90, 2, 1, 1, 0,
    6, 11.5,
    '2026-12-21T07:40:58.645Z', '2026-12-21T08:57:01.268Z',
    1, 1, ''
  ]);
});

test('computes AA/AB/AC from the sample E.HNO0146 poles: dedup reasons and N = AA + AB', () => {
  const row = stations.projectStation(stationFixture({ chargePoints: [
    { type: 'DC', power: 120000, connected: 0, status: 'FAULT', reason: 'Trạm sạc mất điện do điện lực' },
    { type: 'DC', power: 60000, connected: 0, status: 'FAULT', reason: 'Trạm sạc mất điện do điện lực' },
    { type: 'AC', power: 3000, connected: 1, status: 'AVAILABLE' },
    { type: 'DC', power: 120000, connected: 0, status: 'FAULT', reason: 'Lỗi khách quan. CĐT đề nghị trả trụ vì NPP tư vấn không rõ ràng' },
    { type: 'AC', power: 3000, connected: 0, status: 'FAULT', reason: 'Lỗi khách quan. CĐT đề nghị trả trụ vì NPP tư vấn không rõ ràng' },
    { type: 'DC', power: 120000, connected: 0, status: 'FAULT', reason: 'Lỗi khách quan. CĐT đề nghị trả trụ vì NPP tư vấn không rõ ràng' }
  ] }));
  const [aa, ab, ac] = row.values.slice(26, 29);
  assert.equal(aa, 0);
  assert.equal(ab, 4);
  assert.equal(ac, 'Trạm sạc mất điện do điện lực | Lỗi khách quan. CĐT đề nghị trả trụ vì NPP tư vấn không rõ ràng');
  assert.equal(row.values[13], aa + ab);
  assert.equal(row.values[13], 4);
});

test('counts unknown active statuses as healthy, connected faults as broken and keeps AA <= Q', () => {
  const row = stations.projectStation(stationFixture({ chargePoints: [
    { type: 'DC', power: 60000, connected: 1, status: 'CHARGING' },
    { type: 'DC', power: 60000, connected: 1, status: 'FAULT', reason: 'Lỗi' },
    { type: 'DC', power: 60000, connected: 1, status: 'MAINTENANCE' },
    { type: 'AC', power: 30000, connected: 0, status: 'AVAILABLE' }
  ] }));
  assert.deepEqual(row.values.slice(26, 29), [1, 3, 'Lỗi']);
  assert.equal(row.values[13], 4);
  assert.equal(row.values[13], row.values[26] + row.values[27]);
  assert.ok(row.values[16] >= row.values[26], 'Q (So_tru_ket_noi) >= AA');
});

test('maps CMS station status codes to Vietnamese labels and keeps unknown values', () => {
  const label = status => stations.projectStation(stationFixture({ status })).values[3];
  assert.equal(label('NORMAL'), 'Đang hoạt động');
  assert.equal(label('MAINTAINING'), 'Đang bảo trì');
  assert.equal(label('DELETED'), 'Đã xóa');
  assert.equal(label('STOPPED'), 'Ngừng hoạt động');
  assert.equal(label('normal'), 'Đang hoạt động');
  assert.equal(label('PAUSED'), 'PAUSED');
  assert.equal(label(null), null);
  assert.equal(label('  '), null);
});

test('keeps stations whose poles are all at or below 3kW with zero pole and connector counts', () => {
  const row = stations.projectStation(stationFixture({
    chargePoints: [{ type: 'AC', power: 3000, connected: 1, chargeConnectors: [{ status: 'AVAILABLE' }] }]
  }));
  assert.equal(row.values.length, 29);
  assert.deepEqual(row.values.slice(13, 22), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(row.values.slice(26, 29), [0, 0, '']);
  assert.equal(row.values[23], 11.5);
});

test('falls back to phone, tolerates missing arrays and keeps zero energy', () => {
  assert.equal(stations.projectStation(stationFixture({ contactPhone: null })).values[11], '0900000000');
  assert.equal(stations.projectStation(stationFixture({ contactPhone: '', phone: null })).values[11], null);
  const noPoles = stations.projectStation(stationFixture({ chargePoints: null }));
  assert.deepEqual(noPoles.values.slice(13, 22), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const noTypes = stations.projectStation(stationFixture({ vehicleTypes: null, chargeOperator: null, connectors: null }));
  assert.equal(noTypes.values[9], '');
  assert.equal(noTypes.values[12], null);
  assert.equal(stations.projectStation(stationFixture({ totalEnergy: 0, totalTransactions: 0 })).values[23], 0);
});

test('rejects invalid CMS station payloads with 502', () => {
  assert.throws(() => stations.projectStation(stationFixture({ stationId: 0 })), /mã trạm/);
  assert.throws(() => stations.projectStation(stationFixture({ stationId: null })), /mã trạm/);
  assert.throws(() => stations.projectStation(stationFixture({ createdAt: 'invalid' })), /ngày trạm sạc/);
  assert.throws(() => stations.projectStation(stationFixture({ operationalDate: 'invalid' })), /ngày trạm sạc/);
  assert.throws(() => stations.projectStation(stationFixture({ name: 123 })), /trường trạm sạc/);
});

test('station sheet config honors flag and rejects tab conflicts', t => {
  withEnv(t, 'CMS_STATION_SHEET_ENABLED', undefined);
  let baseTab = 'Tổng hợp';
  t.mock.method(reports, 'getConfig', () => ({
    configured: true, spreadsheetId: 'fixture', credentialsFile: 'fixture', tabName: baseTab
  }));
  let config = stations.getConfig();
  assert.equal(config.enabled, false);
  assert.equal(config.configured, false);
  assert.match(config.message, /CMS_STATION_SHEET_ENABLED/);
  process.env.CMS_STATION_SHEET_ENABLED = 'true';
  config = stations.getConfig();
  assert.equal(config.configured, true);
  assert.equal(config.tabName, 'Danh_sach_tram_sac');
  baseTab = 'Danh_sach_tram_sac';
  config = stations.getConfig();
  assert.equal(config.configured, false);
  assert.match(config.message, /trùng/);
});

test('fetches all station pages from CMS and rejects duplicate ids', async t => {
  withEnv(t, 'CMS_API_KEY', 'fixture');
  let duplicate = false;
  const requests = [];
  t.mock.method(global, 'fetch', async url => {
    requests.push(url);
    const page = Number(url.searchParams.get('page'));
    return Response.json({ result: 'success', page, limit: 100, total: 2,
      chargeStations: page === 0 ? [{ stationId: 1 }] : [{ stationId: duplicate ? 1 : 2 }] });
  });
  const client = cmsApi.createClient();
  const rows = await client.getStations();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].pathname, '/api/v1/admin/cs');
  assert.equal(requests[0].searchParams.get('isTestStation'), '0');
  assert.equal(requests[0].searchParams.get('status'), 'ALL');
  assert.equal(requests[0].searchParams.get('limit'), '100');
  assert.deepEqual(rows.map(row => row.stationId), [1, 2]);
  duplicate = true;
  await assert.rejects(client.getStations(), /ID thiếu hoặc trùng/);
});

test('manual run refuses when the feature flag is off', t => {
  withEnv(t, 'CMS_STATION_SHEET_ENABLED', undefined);
  assert.throws(() => stations.startRun(), { statusCode: 503 });
});

test('manual and scheduled runs share a lock and expose only counts and errors', async t => {
  withEnv(t, 'CMS_STATION_SHEET_ENABLED', 'true');
  t.mock.method(reports, 'getConfig', () => ({ ...config, configured: true, tabName: 'Tổng hợp' }));
  t.mock.method(cmsApi, 'createClient', () => ({
    renewKey: async () => {},
    getStations: async () => [stationFixture()]
  }));
  const writes = mockSheets(t, [stations.HEADERS]);
  const run = stations.startRun({ trigger: 'manual' });
  assert.throws(() => stations.startRun(), { statusCode: 409 });
  await waitRun(run);
  assert.equal(run.status, 'SUCCESS');
  assert.deepEqual(run.result, { total: 1, added: 1, updated: 0, skipped: 0 });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].requestBody.data[0].range.endsWith('!A2:AC2'), true);
  assert.doesNotMatch(JSON.stringify(stations.getStatus()), /Mr Đẩu|0919355515/);
  assert.equal(stations.getStatus().tabName, 'Danh_sach_tram_sac');
});

test('writes by station ID, preserves empty cells and is idempotent', async t => {
  const writes = mockSheets(t, [stations.HEADERS, ['108', 'E.OLD', 'Tên cũ']]);
  const sheet = await writer();
  const rows = [
    stations.projectStation(stationFixture({ name: 'Tên mới' })),
    stations.projectStation(stationFixture({ stationId: 109, name: 'Trạm hai' }))
  ];
  assert.deepEqual(await sheet.write(rows), { added: 1, updated: 1, skipped: 0 });
  const data = writes[0].requestBody.data;
  assert.deepEqual(data.find(item => item.range.endsWith('!C2')).values, [['Tên mới']]);
  assert.equal(data.some(item => item.range.endsWith('!A3:AC3')), true);
  assert.deepEqual(await sheet.write(rows), { added: 0, updated: 0, skipped: 2 });
  assert.equal(writes.length, 1);
});

test('refuses duplicate Sheet keys and invalid headers before writing', async t => {
  const badWrites = mockSheets(t, [stations.HEADERS, ['108'], ['108']]);
  await assert.rejects(writer(), /A2 và A3/);
  assert.equal(badWrites.length, 0);
  const headerWrites = mockSheets(t, [['Sai'], ['108']]);
  await assert.rejects(writer(), /Header.*không khớp/);
  assert.equal(headerWrites.length, 0);
});

test('extends a 26-column header prefix to AC and writes cells past Z', async t => {
  const writes = mockSheets(t, [stations.HEADERS.slice(0, 26), ['108', 'E.AGI0019']], { columnCount: 26 });
  const sheet = await writer();
  assert.deepEqual(await sheet.write([stations.projectStation(stationFixture())]), {
    added: 0, updated: 1, skipped: 0
  });
  const expand = writes.find(request => request.requestBody?.requests?.[0]?.appendDimension);
  assert.equal(expand.requestBody.requests[0].appendDimension.length, 3);
  const header = writes.find(request => request.requestBody?.values?.[0]?.length === 29);
  assert.ok(header.range.endsWith('!A1:AC1'), `header range ${header.range}`);
  const ranges = writes.flatMap(request => (request.requestBody?.data || []).map(item => item.range));
  assert.ok(ranges.some(range => range.endsWith('!AA2')), 'AA cell written for existing row');
  assert.ok(!ranges.some(range => /[[\]]/.test(range)), 'no invalid column letters');
});

test('worker runs once per Vietnam day at 06:00 and honors the flag', t => {
  const calls = [];
  let enabled = false;
  t.mock.method(stations, 'getConfig', () => ({ enabled, configured: enabled }));
  t.mock.method(stations, 'startRun', options => calls.push(options));
  const worker = require('../src/workers/cmsStationSheetWorker');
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
