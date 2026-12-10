const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');
const cmsApi = require('../src/services/cmsApiService');
const reports = require('../src/modules/reports/services/cmsReportService');
const customers = require('../src/services/cmsCustomerSheetService');
const { createKeyedSheetWriter } = require('../src/services/cmsVehicleSheetService');

const config = { spreadsheetId: 'fixture', credentialsFile: 'fixture', tabName: customers.TAB_NAME };
const mockSheets = (t, rows, { failBatch = false } = {}) => {
  const writes = [];
  t.mock.method(google.auth.GoogleAuth.prototype, 'getClient', async () => ({}));
  t.mock.method(google, 'sheets', () => ({ spreadsheets: {
    get: async () => ({ data: { sheets: [{ properties: {
      sheetId: 7, title: customers.TAB_NAME, gridProperties: { rowCount: 100, columnCount: 26 }
    } }] } }),
    batchUpdate: async request => { writes.push(request); },
    values: {
      get: async () => ({ data: { values: rows } }),
      update: async request => { writes.push(request); },
      batchUpdate: async request => {
        if (failBatch) throw Object.assign(new Error('private upstream payload'), { code: 400 });
        writes.push(request);
      }
    }
  } }));
  return writes;
};
const writer = () => createKeyedSheetWriter(config, {
  headers: customers.HEADERS, key: 'userId', keyLabel: 'mã khách hàng', toRow: row => row.values
});
const waitRun = async run => {
  while (run.status === 'RUNNING') await new Promise(resolve => setImmediate(resolve));
};

test('projects only selected fields, multiple plates, and discount including zero', () => {
  const row = customers.projectCustomer({
    userId: 42, userCode: 'LX42', fullname: 'Khách mẫu', phone: '0123', email: 'test@example.invalid',
    status: 'NORMAL', gender: 'MALE', plates: ['TEST-01', 'TEST-02', 'TEST-01', null],
    discountRate: 0.5, createdAt: '2026-01-01T00:00:00Z', wallets: ['private']
  });
  assert.deepEqual(row.values.slice(0, 9), ['42', 'LX42', 'Khách mẫu', '0123', 'test@example.invalid',
    'NORMAL', 'MALE', 'TEST-01, TEST-02', 'Ưu đãi 50%']);
  assert.equal(customers.projectCustomer({ userId: 1, discountRate: 0 }).values[8], 'Tiêu chuẩn');
  assert.equal(customers.projectCustomer({ userId: 1, discountRate: null }).values[8], null);
  assert.throws(() => customers.projectCustomer({ userId: 1, discountRate: 'bad' }), /tỷ lệ giảm giá/);
  assert.throws(() => customers.projectCustomer({ userId: 1, createdAt: 'invalid' }), /ngày khách hàng/);
  assert.doesNotMatch(JSON.stringify(row), /private/);
});

test('fetches all pages with projected data and rejects duplicate or incomplete pagination', async t => {
  const old = process.env.CMS_API_KEY;
  process.env.CMS_API_KEY = 'fixture';
  t.after(() => { if (old === undefined) delete process.env.CMS_API_KEY; else process.env.CMS_API_KEY = old; });
  let duplicate = false;
  let missing = false;
  const requests = [];
  t.mock.method(global, 'fetch', async url => {
    requests.push(url);
    const page = Number(url.searchParams.get('page'));
    return Response.json({ result: 'success', page, limit: 1, total: 2,
      drivers: page === 0 ? [{ userId: 1, vehicles: [{ plate: 'TEST-01', cards: [{ idTag: 'secret' }] }],
        wallets: [{ balance: 100 }], forgotToken: 'secret' }]
        : missing ? [] : [{ userId: duplicate ? 1 : 2, vehicles: [] }] });
  });
  const client = cmsApi.createClient();
  const rows = await client.getCustomerDirectory();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get('limit'), '100');
  assert.deepEqual(rows[0].plates, ['TEST-01']);
  assert.doesNotMatch(JSON.stringify(rows), /secret|wallet|balance|cards/);
  duplicate = true;
  await assert.rejects(client.getCustomerDirectory(), /ID thiếu hoặc trùng/);
  duplicate = false;
  missing = true;
  await assert.rejects(client.getCustomerDirectory(), /thiếu hoặc thừa/);
});

test('writes by customer ID, preserves empty cells and is idempotent', async t => {
  const writes = mockSheets(t, [customers.HEADERS, [1, 'LX1', 'Tên cũ', '099', 'old@example.invalid']]);
  const sheet = await writer();
  const rows = [
    customers.projectCustomer({ userId: 1, fullname: 'Tên mới', phone: '', discountRate: 0 }),
    customers.projectCustomer({ userId: 2, fullname: 'Tên hai', plates: ['TEST-01', 'TEST-02'], discountRate: 0.5 })
  ];
  assert.deepEqual(await sheet.write(rows), { added: 1, updated: 1, skipped: 0 });
  const data = writes[0].requestBody.data;
  assert.deepEqual(data.find(item => item.range.endsWith('!C2')).values, [['Tên mới']]);
  assert.deepEqual(data.find(item => item.range.endsWith('!I2')).values, [['Tiêu chuẩn']]);
  assert.equal(data.some(item => item.range.endsWith('!D2') || item.range.endsWith('!E2')), false);
  assert.deepEqual(data.find(item => item.range.endsWith('!A3:L3')).values[0].slice(7, 9), ['TEST-01, TEST-02', 'Ưu đãi 50%']);
  assert.deepEqual(await sheet.write(rows), { added: 0, updated: 0, skipped: 2 });
  assert.equal(writes.length, 1);
});

test('refuses duplicate Sheet keys before writing', async t => {
  const badWrites = mockSheets(t, [customers.HEADERS, [1], [1]]);
  await assert.rejects(writer(), /A2 và A3/);
  assert.equal(badWrites.length, 0);
});

test('rejects invalid header before writing', async t => {
  const writes = mockSheets(t, [['Sai'], [1]]);
  await assert.rejects(writer(), /Header.*không khớp/);
  assert.equal(writes.length, 0);
});

test('failed Sheet batch reports possible partial write without exposing provider details', async t => {
  mockSheets(t, [customers.HEADERS], { failBatch: true });
  const sheet = await writer();
  await assert.rejects(sheet.write([customers.projectCustomer({ userId: 1 })]), err => {
    assert.match(err.message, /Một phần dữ liệu có thể đã ghi/);
    assert.doesNotMatch(err.message, /private upstream payload/);
    return true;
  });
});

test('hourly and manual runs share a lock and expose only counts and errors', async t => {
  const old = process.env.CMS_CUSTOMER_SHEET_ENABLED;
  process.env.CMS_CUSTOMER_SHEET_ENABLED = 'true';
  t.after(() => { if (old === undefined) delete process.env.CMS_CUSTOMER_SHEET_ENABLED; else process.env.CMS_CUSTOMER_SHEET_ENABLED = old; });
  t.mock.method(reports, 'getConfig', () => ({ ...config, configured: true, tabName: 'Tổng hợp' }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(cmsApi, 'createClient', () => ({
    renewKey: () => gate, getCustomerDirectory: async () => [{ userId: 5, fullname: 'Private fixture', discountRate: 0 }]
  }));
  mockSheets(t, [customers.HEADERS]);
  const run = customers.startRun({ trigger: 'scheduled' });
  assert.throws(() => customers.startRun(), { statusCode: 409 });
  release();
  await waitRun(run);
  assert.equal(run.status, 'SUCCESS');
  assert.deepEqual(run.result, { total: 1, added: 1, updated: 0, skipped: 0 });
  assert.doesNotMatch(JSON.stringify(customers.getStatus()), /Private fixture/);
});

test('complete paginated CMS response is synchronized, but an incomplete response writes nothing', async t => {
  const oldKey = process.env.CMS_API_KEY;
  const oldEnabled = process.env.CMS_CUSTOMER_SHEET_ENABLED;
  process.env.CMS_API_KEY = 'fixture';
  process.env.CMS_CUSTOMER_SHEET_ENABLED = 'true';
  t.after(() => {
    if (oldKey === undefined) delete process.env.CMS_API_KEY; else process.env.CMS_API_KEY = oldKey;
    if (oldEnabled === undefined) delete process.env.CMS_CUSTOMER_SHEET_ENABLED; else process.env.CMS_CUSTOMER_SHEET_ENABLED = oldEnabled;
  });
  t.mock.method(reports, 'getConfig', () => ({ ...config, configured: true, tabName: 'Tổng hợp' }));
  const writes = mockSheets(t, [customers.HEADERS]);
  let incomplete = false;
  t.mock.method(global, 'fetch', async url => {
    if (url.pathname.endsWith('/profile')) return Response.json({
      result: 'success', profile: { expirationDate: '2030-01-01T00:00:00Z' }
    });
    const page = Number(url.searchParams.get('page'));
    return Response.json({ result: 'success', page, limit: 1, total: 2,
      drivers: page === 0 ? [{ userId: 1, fullname: 'Fixture', discountRate: 0.5,
        vehicles: [{ plate: 'TEST-01' }] }] : incomplete ? [] : [{ userId: 2, discountRate: 0 }] });
  });
  const run = customers.startRun();
  await waitRun(run);
  assert.equal(run.status, 'SUCCESS');
  assert.equal(run.result.added, 2);
  const payload = writes[0].requestBody.data;
  assert.equal(payload[0].values[0][7], 'TEST-01');
  assert.equal(payload[0].values[0][8], 'Ưu đãi 50%');
  assert.equal(payload[1].values[0][8], 'Tiêu chuẩn');
  const count = writes.length;
  incomplete = true;
  const failed = customers.startRun();
  await waitRun(failed);
  assert.equal(failed.status, 'FAILED');
  assert.match(failed.error, /thiếu hoặc thừa/);
  assert.equal(writes.length, count);
});

test('worker schedules independently once per Vietnam hour, queues while busy, honors flag', t => {
  let enabled = false;
  let running = false;
  const calls = [];
  t.mock.method(customers, 'getConfig', () => ({ enabled, configured: true }));
  t.mock.method(customers, 'getStatus', () => ({ run: running ? { status: 'RUNNING' } : null }));
  t.mock.method(customers, 'startRun', options => calls.push(options));
  const worker = require('../src/workers/cmsCustomerSheetWorker');
  worker.tick(new Date('2026-12-05T00:00:00Z'));
  assert.equal(calls.length, 0);
  enabled = true;
  running = true;
  worker.tick(new Date('2026-12-05T01:00:00Z'));
  assert.equal(calls.length, 0);
  running = false;
  worker.tick(new Date('2026-12-05T01:01:00Z'));
  worker.tick(new Date('2026-12-05T01:02:00Z'));
  assert.deepEqual(calls, [{ trigger: 'scheduled' }]);
});
