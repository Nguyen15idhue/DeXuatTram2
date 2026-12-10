const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { google } = require("googleapis");
const cmsApi = require("../src/services/cmsApiService");
const reports = require("../src/modules/reports/services/cmsReportService");
const sheetHeaders = [...reports.HEADERS, "Tháng báo cáo", "Số khách hàng mới", reports.OBJECTIVE_FAULT_HEADER];

const setEnv = (t, values) => {
  const before = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
};
const fixture = () => ({
  date: "2026-11-16",
  fetchedAt: "2026-11-17T00:00:00.000Z",
  points: [
    { id: "1", createdAt: "2026-10-15T16:59:59Z", connected: 1 },
    { id: "2", createdAt: "2026-10-15T17:00:00Z", connected: 0 },
    { id: "3", createdAt: "2026-11-01T00:00:00Z", connected: 1 },
    { id: "4", createdAt: "2026-11-17T00:00:00Z", connected: 1 },
  ],
  customers: [
    { createdAt: "2026-01-01T00:00:00Z" },
    { createdAt: "2026-11-16T16:59:59Z" },
    { createdAt: "2026-11-16T17:00:00Z" },
  ],
  transactions: [
    {
      pointId: "1",
      status: "FINISHED",
      startTime: "2026-11-16T16:30:00Z",
      endTime: "2026-11-16T18:30:00Z",
      totalCost: 20000,
    },
    {
      pointId: "2",
      status: "FINISHED",
      startTime: "2026-11-15T17:00:00Z",
      endTime: "2026-11-15T18:00:00Z",
      totalCost: 0,
    },
    { pointId: "3", status: "CANCELLED", totalCost: 999 },
    { pointId: "3", status: "CHARGING", totalCost: 100 },
    { pointId: "1", status: "FINISHED", startTime: "2026-11-16T17:00:00Z" },
  ],
});

test("calendar-month age, Vietnam dates, positive-cost and cross-midnight sessions use the agreed formulas", () => {
  const row = reports.aggregate(fixture());
  assert.deepEqual(row.slice(0, 22), [
    "2026-11-16",
    "2026-11-17T00:00:00.000Z",
    1,
    2,
    3,
    2,
    1,
    1,
    0,
    1,
    1,
    0,
    0.3333,
    2,
    0,
    2,
    0,
    0.6667,
    20000,
    0,
    20000,
    2,
  ]);
  assert.equal(row.length, reports.HEADERS.length + 1);
  assert.equal(reports.monthCutoff("2026-03-31"), "2026-02-28");
  assert.equal(reports.monthCutoff("2024-03-31"), "2024-02-29");
  assert.equal(reports.monthCutoff("2026-01-31"), "2025-12-31");
  assert.equal(
    reports.yesterday(new Date("2026-11-16T17:01:00Z")),
    "2026-11-16",
  );
  assert.deepEqual(
    reports
      .aggregate({ ...fixture(), points: [], transactions: [] })
      .slice(8, 14),
    [0, 0, "N/A", "N/A", "N/A", 0],
  );
});

test("invalid ranges and incomplete source data fail explicitly rather than producing zero reports", () => {
  const now = new Date("2026-11-17T00:00:00Z");
  for (const [from, to] of [
    ["2026-02-30", "2026-03-01"],
    ["2026-11-17", "2026-11-17"],
    ["2026-11-16", "2026-11-15"],
    ["", "2026-11-16"],
  ]) {
    assert.throws(() => reports.validateRange(from, to, now), {
      statusCode: 400,
    });
  }
  assert.equal(
    reports.validateRange("2026-11-10", "2026-11-16", now).totalDays,
    7,
  );
  for (const changes of [
    { points: [{ id: "1", createdAt: null, connected: 1 }] },
    { customers: [{ createdAt: "bad" }] },
    {
      points: [{ id: "1", createdAt: "2026-01-01T00:00:00Z", connected: null }],
    },
    { transactions: [{ ...fixture().transactions[0], endTime: "invalid" }] },
    { transactions: [{ ...fixture().transactions[0], totalCost: "20000" }] },
    { transactions: [{ ...fixture().transactions[0], pointId: "missing" }] },
  ])
    assert.throws(() => reports.aggregate({ ...fixture(), ...changes }), {
      statusCode: 502,
    });
});

test("FINISHED transactions without endTime are excluded from all session metrics with an exported warning", () => {
  const input = fixture();
  const row = reports.aggregate({
    ...input,
    transactions: [
      ...input.transactions,
      { ...input.transactions[0], endTime: null, totalCost: 99999 },
    ],
  });
  assert.deepEqual(row.slice(2, 22), reports.aggregate(input).slice(2, 22));
  assert.match(row[23], /Đã loại 1 phiên FINISHED/);
});

test("objective faults count only matching FAULT points, exclude 3kW and do not infer from connectivity", () => {
  const input = {
    ...fixture(), fetchedAt: "2026-11-16T10:00:00+07:00", transactions: [],
    points: [
      { id: "1", status: "FAULT", reason: " Trạm sạc mất điện do điện lực ", connected: 1 },
      { id: "2", status: "FAULT", reason: "Mất mạng internet do nhà cung cấp", connected: 0 },
      { id: "3", status: "AVAILABLE", reason: "Trạm sạc mất điện do điện lực", connected: 1 },
      { id: "4", status: "DISCONNECTED", reason: "Mất mạng internet do nhà cung cấp", connected: 0 },
      { id: "5", status: "FAULT", reason: "Lỗi khác", connected: 0 },
      { id: "6", status: "FAULT", reason: null, connected: 0 },
      { id: "7", status: "FAULT", reason: "Trạm sạc mất điện do điện lực", connected: 0, power: 3000 },
      { id: "8", status: "FAULT", reason: "Mất mạng internet do nhà cung cấp", connected: 0, createdAt: "2026-11-17T00:00:00Z" },
      { id: "9", status: "FAULT", reason: "Trụ sạc mất điện do điện lực", connected: 0 },
    ].map(point => ({ createdAt: "2026-01-01T00:00:00Z", power: 60000, ...point })),
  };
  const row = reports.aggregate(input);
  assert.equal(row[24], 2);
  assert.equal(reports.aggregate({
    ...input,
    date: "2026-12-08",
    fetchedAt: "2026-12-08T20:00:00+07:00",
    points: [{ ...input.points[0], createdAt: "2026-12-04T02:51:10.850Z", power: 120000 }],
  })[24], 1);
  assert.equal(reports.aggregate({ ...input, points: [] })[24], 0);
  assert.equal(reports.aggregate({ ...input, fetchedAt: "2026-11-16T17:00:00Z" })[24], null);
  const processedLater = reports.aggregate({
    ...input,
    fetchedAt: "2026-11-16T17:00:00Z",
    faultFetchedAt: "2026-11-16T16:59:00Z",
  });
  assert.equal(processedLater[1], "2026-11-16T17:00:00Z");
  assert.equal(processedLater[24], 2);
  assert.throws(() => reports.aggregate({ ...input, points: [{ ...input.points[0], status: undefined }] }), /trạng thái trụ/);
  assert.throws(() => reports.aggregate({ ...input, points: [{ ...input.points[0], reason: undefined }] }), /mô tả lỗi/);
  assert.equal(reports.aggregate({ ...input, date: "2026-11-15", points: [{ ...input.points[0], status: undefined }] })[24], null);
});

test("objective faults also include reasons beginning with Lỗi khách quan", () => {
  const point = { createdAt: "2026-01-01T00:00:00Z", power: 60000, connected: 1, status: "FAULT" };
  const points = [
    { ...point, id: "1", reason: "Lỗi khách quan" },
    { ...point, id: "2", reason: " Lỗi khách quan. Mất điện " },
    { ...point, id: "3", reason: "Lỗi khách quan - sự cố mạng" },
    { ...point, id: "4", reason: "Khác: Lỗi khách quan" },
    { ...point, id: "5", reason: "lỗi khách quan" },
    { ...point, id: "6", reason: "Lỗi khách quan", status: "AVAILABLE" },
    { ...point, id: "7", reason: "Lỗi khách quan", power: 3000 },
  ];
  assert.equal(reports.aggregate({
    ...fixture(), fetchedAt: "2026-11-16T10:00:00+07:00", transactions: [], points,
  })[24], 3);
});

test("CMS client uses the server key, reads every page and discards private fields", async (t) => {
  setEnv(t, { CMS_API_KEY: "Bearer fixture-private-key" });
  const requested = [];
  t.mock.method(global, "fetch", async (url, options) => {
    requested.push(url);
    assert.equal(url.origin, "https://api.tmt-egreen.com");
    assert.equal(options.headers.authorization, "Bearer fixture-private-key");
    assert.equal(options.redirect, "error");
    const page = Number(url.searchParams.get("page"));
    return Response.json({
      result: "success",
      page,
      limit: 2,
      total: 3,
      chargePoints: (page ? [3] : [1, 2]).map((pointId) => ({
        pointId,
        createdAt: "2026-01-01T00:00:00Z",
        connected: 1,
        status: "FAULT",
        reason: "Mất mạng internet do nhà cung cấp",
        ocppPassword: "never-retain",
        phoneNumber: "never-retain",
      })),
    });
  });
  const points = await cmsApi.createClient().getPoints();
  assert.equal(requested.length, 2);
  assert.deepEqual(
    points.map((point) => point.id),
    ["1", "2", "3"],
  );
  assert.equal(requested[0].searchParams.has("status"), false);
  assert.equal(requested[0].searchParams.get("isTestChargePoint"), "0");
  assert.equal(points[0].status, "FAULT");
  assert.equal(points[0].reason, "Mất mạng internet do nhà cung cấp");
  assert.doesNotMatch(
    JSON.stringify(points),
    /never-retain|phoneNumber|ocppPassword/,
  );
});

test("CMS denies expired keys, business errors and broken/repeated pagination", async (t) => {
  setEnv(t, { CMS_API_KEY: "fixture-private-key" });
  let response = () => new Response("", { status: 401 });
  let calls = 0;
  t.mock.method(global, "fetch", async () => {
    calls++;
    return response();
  });
  const client = cmsApi.createClient();
  await assert.rejects(client.getPoints(), /CMS từ chối key/);
  assert.equal(calls, 1);
  response = () =>
    Response.json({ result: "error", message: "do-not-echo-private-payload" });
  await assert.rejects(client.getPoints(), (cause) => {
    assert.doesNotMatch(cause.message, /do-not-echo/);
    return cause.statusCode === 502;
  });
  response = () =>
    Response.json({
      result: "success",
      total: 2,
      page: 0,
      limit: 100,
      chargePoints: [],
    });
  await assert.rejects(client.getPoints(), /thiếu hoặc thừa/);
  response = () =>
    Response.json({
      result: "success",
      total: 2,
      page: 0,
      limit: 100,
      chargePoints: [{ pointId: 1 }, { pointId: 1 }],
    });
  await assert.rejects(client.getPoints(), /ID thiếu hoặc trùng/);
});

test("CMS transactions preserve zero-cost query and Profile renews without exposing credentials", async (t) => {
  setEnv(t, { CMS_API_KEY: "fixture-key" });
  t.mock.method(global, "fetch", async (url) => {
    if (url.pathname.endsWith("/profile"))
      return Response.json({
        result: "success",
        profile: {
          token: "fixture-key",
          expirationDate: "2099-01-01T00:00:00Z",
          phone: "private",
        },
      });
    assert.equal(url.searchParams.get("from"), "2026-11-16");
    assert.equal(url.searchParams.get("to"), "2026-11-16");
    assert.equal(url.searchParams.get("exclusionZeroCost"), "false");
    assert.equal(url.searchParams.get("isTestTransaction"), "0");
    return Response.json({
      result: "success",
      total: 1,
      page: 0,
      limit: 100,
      chargeTransactions: [
        {
          transactionId: 1,
          chargeConnector: { pointId: 8 },
          status: "FINISHED",
          startTime: "2026-11-16T00:00:00Z",
          endTime: "2026-11-16T01:00:00Z",
          totalCost: 0,
          user: { phone: "private" },
        },
      ],
    });
  });
  const client = cmsApi.createClient();
  assert.equal(await client.renewKey(), undefined);
  const rows = await client.getTransactions("2026-11-16");
  assert.equal(rows[0].pointId, "8");
  assert.doesNotMatch(JSON.stringify(rows), /private|user/);
});

const fakeSheets = (t, existing, options = {}) => {
  const writes = [];
  const requests = [];
  const reads = [];
  const properties = {
    sheetId: 7,
    title: options.title || "CMS's report",
    gridProperties: { rowCount: options.rowCount || 1000, columnCount: options.columnCount || 27 },
  };
  t.mock.method(
    google.auth.GoogleAuth.prototype,
    "getClient",
    async () => ({}),
  );
  t.mock.method(google, "sheets", () => ({
    spreadsheets: {
      get: async () => ({
        data: { sheets: options.missing ? [] : [{ properties }] },
      }),
      batchUpdate: async (request) => {
        requests.push(request);
        return { data: { replies: [{ addSheet: { properties } }] } };
      },
      values: {
        batchUpdate: async (request) => { writes.push(request); return {}; },
        get: async (request) => {
          reads.push(request);
          if (request.range.endsWith("!AA:AA"))
            return { data: { values: options.aaFormulaRows || existing.map(row => [row[26]]) } };
          return { data: { values: existing } };
        },
        update: async (request) => {
          writes.push(request);
          if (
            request.range === options.failRange
          )
            throw { code: 403 };
          if (options.failOnce) {
            options.failOnce = false;
            throw { code: 503 };
          }
          options.onUpdate?.(request);
          return {};
        },
      },
    },
  }));
  return {
    writes,
    requests,
    reads,
    config: {
      credentialsFile: "fixture.json",
      spreadsheetId: "fixture-sheet",
      tabName: "CMS's report",
    },
  };
};

test("Sheet retries write the same explicit row; reruns update dates and new days never append twice", async (t) => {
  const { config, writes } = fakeSheets(t, [sheetHeaders, ["2026-11-15"]], {
    failOnce: true,
  });
  const writer = await reports.createSheetWriter(config);
  const row = reports.aggregate(fixture());
  await writer.write(row);
  await writer.write(row);
  await writer.write(["2026-11-15", ...row.slice(1)]);
  assert.deepEqual(
    writes.map((item) => item.range),
    [
      "'CMS''s report'!A3:X3",
      "'CMS''s report'!A3:X3",
      "'CMS''s report'!B3:X3",
      "'CMS''s report'!B2:X2",
    ],
  );
  assert.ok(writes.every((item) => item.valueInputOption === "RAW"));
});

test("a failed or ambiguous date write reserves its own row and the grid grows for later dates", async (t) => {
  const { config, writes, requests } = fakeSheets(
    t,
    [sheetHeaders, ["2026-11-15"]],
    { failRange: "'CMS''s report'!A3:X3", rowCount: 2 },
  );
  const writer = await reports.createSheetWriter(config);
  const row = reports.aggregate(fixture());
  await assert.rejects(writer.write(row), { statusCode: 502 });
  await writer.write(["2026-11-17", ...row.slice(1)]);
  assert.deepEqual(
    writes.map((item) => item.range),
    ["'CMS''s report'!A3:X3", "'CMS''s report'!A4:X4"],
  );
  assert.equal(
    requests[0].requestBody.requests[0].updateSheetProperties.properties
      .gridProperties.rowCount,
    502,
  );
});

test("empty destination gets a dedicated tab and the full header", async (t) => {
  const { config, writes, requests } = fakeSheets(t, [], { missing: true });
  await reports.createSheetWriter(config);
  assert.equal(
    requests[0].requestBody.requests[0].addSheet.properties.title,
    config.tabName,
  );
  assert.equal(writes[0].range, "'CMS''s report'!A1:X1");
  assert.deepEqual(writes[0].requestBody.values, [reports.HEADERS]);
  assert.equal(writes[1].range, "'CMS''s report'!AA1");
  assert.deepEqual(writes[1].requestBody.values, [[reports.OBJECTIVE_FAULT_HEADER]]);
});

test("mixed Sheet dates reconcile by calendar day and new rows use a native date", async (t) => {
  const { config, writes, reads, requests } = fakeSheets(t, [
    sheetHeaders, ["01/10/2026"], [], [46318], ["2026-11-18"],
  ]);
  const writer = await reports.createSheetWriter(config);
  for (const date of ["2026-10-01", "2026-10-23", "2026-11-18", "2026-11-19"]) {
    await writer.write(reports.aggregate({ ...fixture(), date, transactions: [] }));
  }
  assert.equal(reads[0].range, "'CMS''s report'!A:AA");
  assert.equal(reads[0].dateTimeRenderOption, "SERIAL_NUMBER");
  assert.deepEqual(writes.map(item => item.range), [
    "'CMS''s report'!B2:X2", "'CMS''s report'!B4:X4",
    "'CMS''s report'!B5:X5", "'CMS''s report'!A6:X6",
  ]);
  assert.deepEqual(writes.map(item => item.requestBody.values[0].length), [23, 23, 23, 24]);
  assert.equal(writes[3].requestBody.values[0][0], 46345);
  const format = requests[0].requestBody.requests[0].repeatCell;
  assert.equal(format.range.startRowIndex, 5);
  assert.equal(format.range.endColumnIndex, 1);
  assert.deepEqual(format.cell.userEnteredFormat.numberFormat, { type: "DATE", pattern: "dd/MM/yyyy" });
});

test("an A:X report extends columns at the end and initializes only the empty AA header", async (t) => {
  const { config, writes, reads, requests } = fakeSheets(
    t, [reports.HEADERS, ["01/10/2026"]], { columnCount: 24 },
  );
  await reports.createSheetWriter(config);
  assert.equal(reads[0].range, "'CMS''s report'!A:X");
  assert.deepEqual(requests[0].requestBody.requests, [
    { appendDimension: { sheetId: 7, dimension: "COLUMNS", length: 3 } },
  ]);
  assert.deepEqual(writes.map(write => write.range), ["'CMS''s report'!AA1"]);
});

test("summary updates and new rows preserve occupied Y/Z, historical AA and AB", async (t) => {
  const { config, writes, reads } = fakeSheets(t, [
    [...sheetHeaders, "Giữ AB"],
    ["2026-11-15", ...Array(23).fill(""), 11, 5, 99, "=external_formula"],
    [...Array(24).fill(""), "dữ liệu khác", 7]
  ]);
  const writer = await reports.createSheetWriter(config);
  const row = reports.aggregate(fixture());
  await writer.write(["2026-11-15", ...row.slice(1), "không ghi Y", "không ghi Z"]);
  await writer.write([...row, "không ghi Y", "không ghi Z"]);
  assert.equal(reads[0].range, "'CMS''s report'!A:AA");
  assert.deepEqual(writes.map(item => item.range), [
    "'CMS''s report'!B2:X2", "'CMS''s report'!A4:X4",
  ]);
  assert.deepEqual(writes.map(item => item.requestBody.values[0].length), [23, 24]);
});

test("the next day's summary retains yesterday's AA when today's fault count is zero", async (t) => {
  const RealDate = Date;
  let now = "2026-11-16T22:00:00+07:00";
  t.mock.method(global, "Date", class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now);
    }
  });
  const rows = [sheetHeaders, ["2026-11-16"]];
  const { config } = fakeSheets(t, rows, {
    onUpdate: request => {
      const match = /!(A|B|AA)(\d+)(?::[A-Z]+\d+)?$/.exec(request.range);
      assert.ok(match);
      const index = Number(match[2]) - 1;
      const start = { A: 0, B: 1, AA: 26 }[match[1]];
      rows[index] ||= [];
      request.requestBody.values[0].forEach((value, i) => { rows[index][start + i] = value; });
    },
  });
  const beforeMidnight = await reports.createSheetWriter(config);
  await beforeMidnight.write(["2026-11-16", ...Array(23).fill(""), 7]);
  assert.equal(rows[1][26], 7);

  now = "2026-11-17T00:01:00+07:00";
  const afterMidnight = await reports.createSheetWriter(config);
  await afterMidnight.write(["2026-11-16", ...Array(23).fill(""), null]);
  await afterMidnight.write(["2026-11-17", ...Array(23).fill(""), 0]);
  assert.equal(rows[1][26], 7);
  assert.equal(rows[2][26], 0);
});

test("today writes numeric zero to explicit AA, retries on the same row and stops AA after midnight", async (t) => {
  const today = reports.dayKey();
  const { config, writes } = fakeSheets(t, [sheetHeaders], { failRange: "'CMS''s report'!AA2" });
  const writer = await reports.createSheetWriter(config);
  const row = [today, ...Array(23).fill(""), 0];
  await assert.rejects(writer.write(row), { statusCode: 502 });
  await assert.rejects(writer.write(row), { statusCode: 502 });
  assert.deepEqual(writes.map(write => write.range), [
    "'CMS''s report'!A2:X2", "'CMS''s report'!AA2",
    "'CMS''s report'!B2:X2", "'CMS''s report'!AA2",
  ]);
  assert.deepEqual(writes[1].requestBody.values, [[0]]);
  await assert.rejects(writer.write([today, ...Array(23).fill(""), null]), /số trụ lỗi/);

  const RealDate = Date;
  t.mock.method(global, "Date", class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(`${reports.offsetDay(today, 1)}T00:00:00+07:00`);
    }
  });
  await writer.write(row);
  assert.equal(writes.at(-1).range, "'CMS''s report'!B2:X2");
  assert.equal(row[24], null);
});

test("crossing Vietnam midnight between the summary write and AA leaves the old AA untouched", async (t) => {
  const today = reports.dayKey();
  const RealDate = Date;
  let currentDate = today;
  t.mock.method(global, "Date", class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(`${currentDate}T23:59:59+07:00`);
    }
  });
  const { config, writes } = fakeSheets(t, [sheetHeaders], {
    onUpdate: () => { currentDate = reports.offsetDay(today, 1); },
  });
  const writer = await reports.createSheetWriter(config);
  const row = [today, ...Array(23).fill(""), 2];
  await writer.write(row);
  assert.deepEqual(writes.map(write => write.range), ["'CMS''s report'!A2:X2"]);
  assert.equal(row[24], null);
});

test("an AA retry crossing midnight does not issue a second write for yesterday", async (t) => {
  const today = reports.dayKey();
  const RealDate = Date;
  let currentDate = today;
  t.mock.method(global, "Date", class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(`${currentDate}T23:59:59+07:00`);
    }
  });
  const { config, writes } = fakeSheets(t, [sheetHeaders], {
    onUpdate: request => {
      if (request.range.endsWith("!AA2")) {
        currentDate = reports.offsetDay(today, 1);
        throw { code: 503 };
      }
    },
  });
  const writer = await reports.createSheetWriter(config);
  const row = [today, ...Array(23).fill(""), 2];
  await writer.write(row);
  assert.deepEqual(writes.map(write => write.range), ["'CMS''s report'!A2:X2", "'CMS''s report'!AA2"]);
  assert.equal(row[24], null);
});

test("end-of-day fault refresh writes only today's AA using a valid CMS snapshot", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key", CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json",
  });
  t.mock.method(fs, "existsSync", () => true);
  const date = reports.dayKey();
  const { config, writes } = fakeSheets(t, [sheetHeaders, [date]]);
  const reportsWriter = reports.createSheetWriter;
  t.mock.method(reports, "createSheetWriter", () => reportsWriter(config));
  t.mock.method(cmsApi, "createClient", () => ({
    renewKey: async () => {},
    getPoints: async () => [{
      id: "1", createdAt: "2020-01-01T00:00:00Z", power: 120000,
      connected: 0, status: "FAULT", reason: "Trạm sạc mất điện do điện lực",
    }],
  }));
  const run = reports.startFinalFaultRefresh(date);
  for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
    await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.status, "SUCCESS");
  assert.ok(run.fetchedAt);
  assert.deepEqual(writes.map(item => item.range), ["'CMS''s report'!AA2"]);
  assert.deepEqual(writes[0].requestBody.values, [[1]]);
});

test("end-of-day refresh refuses to create a partial summary row", async (t) => {
  const { config, writes } = fakeSheets(t, [sheetHeaders]);
  const writer = await reports.createSheetWriter(config);
  await assert.rejects(writer.writeObjectiveFault(reports.dayKey(), 0), /Chưa có dòng tổng hợp/);
  assert.deepEqual(writes, []);
});

test("end-of-day refresh refuses snapshots collected across midnight", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key", CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json",
  });
  t.mock.method(fs, "existsSync", () => true);
  const RealDate = Date;
  let now = "2026-11-16T23:59:59+07:00";
  t.mock.method(global, "Date", class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(now);
    }
  });
  let writerCalled = false;
  t.mock.method(reports, "createSheetWriter", async () => { writerCalled = true; });
  t.mock.method(cmsApi, "createClient", () => ({
    renewKey: async () => {},
    getPoints: async () => { now = "2026-11-17T00:00:01+07:00"; return []; },
  }));
  const run = reports.startFinalFaultRefresh("2026-11-16");
  for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
    await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.status, "FAILED");
  assert.match(run.error, /chuyển ngày/);
  assert.equal(writerCalled, false);
});

test("a formula evaluating to empty in AA prevents automatic header initialization", async (t) => {
  const { config, writes, requests } = fakeSheets(t, [reports.HEADERS, ["2026-11-15"]], {
    aaFormulaRows: [[], ['=IF(TRUE,"",1)']],
  });
  await assert.rejects(reports.createSheetWriter(config), { statusCode: 409 });
  assert.deepEqual(writes, []);
  assert.deepEqual(requests, []);
});

for (const rows of [
  [[...reports.HEADERS, "", "", "Foreign header"]],
  [reports.HEADERS, ["2026-11-15", ...Array(25).fill(""), "=SUM(A2:A3)"]],
  [sheetHeaders, [...Array(26).fill(""), 2]],
]) {
  test("unrecognized or unanchored AA data is rejected before any Sheet write", async (t) => {
    const { config, writes, requests } = fakeSheets(t, rows);
    await assert.rejects(reports.createSheetWriter(config), { statusCode: 409 });
    assert.deepEqual(writes, []);
    assert.deepEqual(requests, []);
  });
}

for (const { label, rows, message } of [
  { label: "foreign header", rows: [["Another report"]], message: /Header Google Sheet/ },
  { label: "duplicate across text and serial", rows: [
    sheetHeaders, ["01/10/2026"], [], [46296],
  ], message: /2026-10-01 bị trùng tại ô A2 và A4/ },
  { label: "missing date", rows: [sheetHeaders, ["", "orphan data"]], message: /Ô A2 đang trống/ },
  { label: "invalid date", rows: [sheetHeaders, ["31/02/2026"]], message: /Ô A2 không phải ngày hợp lệ/ },
]) {
  test(`Sheet with ${label} is never overwritten`, async (t) => {
    const { config, writes, requests } = fakeSheets(t, rows);
    await assert.rejects(reports.createSheetWriter(config), { statusCode: 409, message });
    assert.deepEqual(writes, []);
    assert.deepEqual(requests, []);
  });
}

test("raw rows use Vietnam start date, retain charging and zero-cost sessions, and omit customer names", () => {
  const rows = reports.buildRawRows("2026-11-16", [
    { id: "fixture-1", startTime: "2026-11-16T16:30:00Z", endTime: "2026-11-16T18:30:00Z", status: "FINISHED", totalCost: 0, energyCostBeforeDiscount: 12.5 },
    { id: "fixture-2", startTime: "2026-11-15T17:00:00Z", status: "CHARGING", plate: "fixture-plate", customer: "not-exported", totalCost: 99 },
    { id: "fixture-next", startTime: "2026-11-16T17:00:00Z", status: "CHARGING" },
  ]);
  assert.deepEqual(rows, [
    ["fixture-1", "2026-11-16", "11/2026", "16/11/2026 23:30", "17/11/2026 01:30", 2, ...Array(7).fill(null), 12.5, 0, "Đã kết thúc", ...Array(6).fill(null)],
    ["fixture-2", "2026-11-16", "11/2026", "16/11/2026 00:00", "", "", ...Array(5).fill(null), "fixture-plate", null, null, 99, "Đang sạc", ...Array(6).fill(null)],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /not-exported/);
  assert.deepEqual(reports.buildRawRows("2026-11-16", [
    { id: "before", startTime: "2026-11-16T08:00:00Z", status: "CHARGING" },
    { id: "future", startTime: "2026-11-16T09:00:00Z", status: "CHARGING" },
  ], "2026-11-16", Date.parse("2026-11-16T08:30:00Z")).map(row => row[0]), ["before"]);
});

test("raw rows treat CMS second-truncated end times as the same instant instead of failing", () => {
  const base = { id: "raw-truncated", status: "CANCELLED", totalCost: 0 };
  for (const [startTime, endTime] of [
    ["2026-12-09T14:00:10.270Z", "2026-12-09T14:00:10.000Z"],
    ["2026-12-09T06:47:35.189Z", "2026-12-09T06:47:35.000Z"],
  ]) {
    const [row] = reports.buildRawRows("2026-12-09", [
      { ...base, startTime, endTime },
    ]);
    assert.equal(row[4], row[3]);
    assert.equal(row[5], 0);
  }
  assert.throws(
    () =>
      reports.buildRawRows("2026-12-09", [
        {
          ...base,
          startTime: "2026-12-09T14:00:10Z",
          endTime: "2026-12-09T13:58:00Z",
        },
      ]),
    /Thời gian kết thúc phiên raw trước giờ bắt đầu \(phiên raw-truncated/,
  );
});

test("summary counts a positive-cost session whose CMS end time is truncated to the same second", () => {
  const input = fixture();
  input.transactions = [
    {
      pointId: "1",
      status: "FINISHED",
      startTime: "2026-11-16T16:30:00.500Z",
      endTime: "2026-11-16T16:30:00.000Z",
      totalCost: 1500,
    },
  ];
  const row = reports.aggregate(input);
  assert.equal(row[7], 1);
  assert.equal(row[13], 0);
  assert.equal(row[18], 1500);
});

test("raw writer upserts by ID and preserves existing unverified columns", async (t) => {
  const { config, writes, reads, requests } = fakeSheets(t, [[...reports.RAW_HEADERS, "So_tien_sac_VND"], ["fixture-old"]], {
    title: "Phien_sac_raw", rowCount: 2,
  });
  const writer = await reports.createRawSheetWriter(config);
  const transactions = ["fixture-old", "fixture-new"].map(id => ({
    id, startTime: "2026-11-16T11:00:00Z", status: "CHARGING", totalCost: 7501,
    ...(id === "fixture-new" && { energyCostBeforeDiscount: 0 }),
  }));
  const rows = reports.buildRawRows("2026-11-16", transactions);
  await writer.write(rows);
  await writer.write(rows);
  assert.equal(reads[0].range, "'Phien_sac_raw'!A:V");
  assert.equal(requests[0].requestBody.requests[0].updateSheetProperties.properties.gridProperties.rowCount, 3);
  assert.deepEqual(writes.map(item => item.requestBody.data.map(entry => entry.range)), [
    ["'Phien_sac_raw'!A2:J2", "'Phien_sac_raw'!M2", "'Phien_sac_raw'!O2:V2", "'Phien_sac_raw'!A3:V3"],
    ["'Phien_sac_raw'!A2:J2", "'Phien_sac_raw'!M2", "'Phien_sac_raw'!O2:V2", "'Phien_sac_raw'!A3:J3", "'Phien_sac_raw'!M3", "'Phien_sac_raw'!N3", "'Phien_sac_raw'!O3:V3"],
  ]);
  assert.deepEqual(writes[0].requestBody.data[2].values[0].slice(0, 2), [7501, "Đang sạc"]);
  assert.deepEqual(writes[0].requestBody.data[3].values, [rows[1].map(cell => cell ?? "")]);
  assert.deepEqual(writes[1].requestBody.data[5].values, [[0]]);
  rows[0][13] = 125.5;
  await writer.write([rows[0]]);
  assert.deepEqual(writes[2].requestBody.data.find(item => item.range === "'Phien_sac_raw'!N2").values, [[125.5]]);
});

test("legacy raw tab extends only a blank Q:V and preserves its existing header", async (t) => {
  const row = ["fixture-old"];
  const { config, writes } = fakeSheets(t, [reports.RAW_HEADERS.slice(0, 16), row], { title: "Phien_sac_raw" });
  row[16] = '=IF(TRUE,"","")';
  await assert.rejects(reports.createRawSheetWriter(config), /Q:V đã có dữ liệu/);
  assert.equal(writes.length, 0);
  row.length = 1;
  await reports.createRawSheetWriter(config);
  assert.equal(writes[0].range, "'Phien_sac_raw'!Q1:V1");
  assert.deepEqual(writes[0].requestBody.values, [reports.RAW_HEADERS.slice(16)]);
});

test("raw writer rejects duplicate and incompatible tabs without writing", async (t) => {
  const existing = [reports.RAW_HEADERS, ["fixture-dup"], ["fixture-dup"]];
  const { config, writes } = fakeSheets(t, existing, { title: "Phien_sac_raw" });
  await assert.rejects(reports.createRawSheetWriter(config), /trùng tại ô A2 và A3/);
  existing[0] = ["Header khác"];
  await assert.rejects(reports.createRawSheetWriter(config), /Header Phien_sac_raw/);
  existing[0] = reports.RAW_HEADERS.filter(header => header !== "Chi_phi_truoc_giam_gia");
  await assert.rejects(reports.createRawSheetWriter(config), /Header Phien_sac_raw/);
  assert.equal(writes.length, 0);
});

test("raw cost accepts zero and missing values but rejects invalid CMS values", () => {
  const transaction = { id: "cost-test", startTime: "2026-11-16T00:00:00Z", status: "FINISHED" };
  for (const [value, expected] of [[0, 0], [125.5, 125.5], [null, null], [undefined, null]]) {
    assert.equal(reports.buildRawRows("2026-11-16", [{ ...transaction, energyCostBeforeDiscount: value }])[0][13], expected);
  }
  for (const value of [-1, "100", NaN]) {
    assert.throws(() => reports.buildRawRows("2026-11-16", [{ ...transaction, energyCostBeforeDiscount: value }]),
      /chi phí trước giảm giá không hợp lệ/);
  }
});

test("raw sync writes paginated CMS session API records into the configured spreadsheet", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key", CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json", CMS_RAW_SHEET_ENABLED: "true",
  });
  t.mock.method(fs, "existsSync", () => true);
  const { writes } = fakeSheets(t, [], { title: "Phien_sac_raw", missing: true });
  t.mock.method(reports, "createSheetWriter", async () => ({ write: async () => {} }));
  const pages = [];
  t.mock.method(global, "fetch", async (url) => {
    const body = { result: "success", total: 0, page: 0, limit: 100 };
    if (url.pathname.endsWith("/profile"))
      return Response.json({ ...body, profile: { expirationDate: "2099-01-01T00:00:00Z" } });
    if (url.pathname.endsWith("/admin/cp")) return Response.json({ ...body, chargePoints: [] });
    if (url.pathname.endsWith("/admin/driver")) return Response.json({ ...body, drivers: [] });
    assert.equal(url.pathname, "/api/v1/admin/ct");
    const page = Number(url.searchParams.get("page"));
    if (url.searchParams.get("limit") === "100") {
      assert.equal(url.searchParams.get("limit"), "100");
      assert.equal(url.searchParams.get("from"), url.searchParams.get("to"));
      return Response.json({ ...body, chargeTransactions: [] });
    }
    pages.push(page);
    assert.equal(url.searchParams.has("dateFilter"), false);
    assert.equal(url.searchParams.get("limit"), "10");
    assert.equal(url.searchParams.get("isTestTransaction"), "0");
    assert.equal(url.searchParams.get("exclusionZeroCost"), "false");
    assert.equal(url.searchParams.has("from"), false);
    assert.equal(url.searchParams.has("to"), false);
    return Response.json({ ...body, page, total: 3, limit: 1, chargeTransactions: [{
      transactionId: 1234 + page, startTime: `2026-11-${16 + page}T00:00:00Z`,
      status: "CHARGING", totalCost: 0, transactionCode: `CT-TEST-${page}`,
      energy: 16325, energyCostBeforeDiscount: 12345, startSoc: 0, endSoc: 62, invoiceId: "9999999876543210", invoiceSerial: "123456789",
      vehicle: { model: { name: "Dòng thử" }, plate: "private-fixture" },
      chargeConnector: { name: "Súng thử", chargePoint: {
        name: "Trụ thử", chargeStation: { stationCode: "E.TEST", name: "Trạm thử" }
      } },
      user: { userId: 987654321, phone: "private-fixture", fullname: "private-fixture" },
    }] });
  });
  const run = reports.startRun({ from: "2026-11-16", to: "2026-11-17" });
  for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
    await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.status, "SUCCESS");
  assert.deepEqual(pages, [0, 1, 2]);
  assert.deepEqual(run.rawResults, [{ date: "2026-11-16", count: 1 }, { date: "2026-11-17", count: 1 }]);
  assert.equal(writes[0].range, "'Phien_sac_raw'!A1:V1");
  assert.deepEqual(writes[0].requestBody.values, [reports.RAW_HEADERS]);
  assert.equal(writes[1].spreadsheetId, "fixture-sheet");
  assert.deepEqual(writes.slice(1).flatMap(write => write.requestBody.data.map(({ range, values }) => [range, values[0][0], values[0][15]])), [
    ["'Phien_sac_raw'!A2:V2", "1234", "Đang sạc"],
    ["'Phien_sac_raw'!A3:V3", "1235", "Đang sạc"],
  ]);
  const first = writes[1].requestBody.data[0].values[0];
  assert.deepEqual(first.slice(6, 15), ["E.TEST", "Trạm thử", "Trụ thử", "Súng thử", "", "", 16.325, 12345, 0]);
  assert.deepEqual(first.slice(16), ["CT-TEST-0", "", "Dòng thử", 0, 62, "Đã xuất"]);
  assert.doesNotMatch(JSON.stringify(writes), /private-fixture|9999999876543210|123456789|987654321/);
});

test("only raw permits today's date at Vietnam midnight", () => {
  const now = new Date("2026-11-16T17:00:00Z");
  assert.throws(() => reports.validateRange("2026-11-17", "2026-11-17", now), /ngày hôm qua/);
  assert.equal(reports.validateRange("2026-11-17", "2026-11-17", now, true).totalDays, 1);
  assert.throws(() => reports.validateRange("2026-11-17", "2026-11-18", now, true), /ngày hôm nay/);
});

test("raw-only uses the selected range and writes only the existing raw tab", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key", CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json", CMS_RAW_SHEET_ENABLED: "true",
  });
  t.mock.method(fs, "existsSync", () => true);
  const { writes } = fakeSheets(t, [reports.RAW_HEADERS], { title: "phien_sac_raw" });
  const createSummary = t.mock.method(reports, "createSheetWriter", async () => assert.fail("summary writer called"));
  const summaryRead = t.mock.fn(async () => assert.fail("summary endpoint called"));
  const rawRead = t.mock.fn(async () => [{
    id: "1234", startTime: "2026-11-16T00:00:00Z", status: "CHARGING",
  }]);
  t.mock.method(cmsApi, "createClient", () => ({
    renewKey: async () => {}, getPoints: summaryRead, getCustomers: summaryRead,
    getTransactions: summaryRead, getRawTransactions: rawRead,
  }));
  const range = { from: "2026-11-16", to: "2026-11-17", rawOnly: true };
  const run = reports.startRun(range);
  assert.throws(() => reports.startRun(range), { statusCode: 409 });
  for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
    await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.status, "SUCCESS");
  assert.equal(run.processed, 2);
  assert.deepEqual(run.rows, []);
  assert.deepEqual(run.rawResults, [{ date: range.from, count: 1 }, { date: range.to, count: 0 }]);
  assert.deepEqual(rawRead.mock.calls.map(call => call.arguments), [[]]);
  assert.equal(summaryRead.mock.callCount(), 0);
  assert.equal(createSummary.mock.callCount(), 0);
  assert.deepEqual(writes.flatMap(write => write.requestBody.data.map(item => item.range)), ["'phien_sac_raw'!A2:V2"]);
  process.env.CMS_RAW_SHEET_ENABLED = "false";
  assert.throws(() => reports.startRun(range), { statusCode: 503 });
  assert.throws(() => reports.startRun({ ...range, rawOnly: "true" }), { statusCode: 400 });
});

test("scheduled run writes only selected summary dates while raw covers both days", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key", CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json", CMS_RAW_SHEET_ENABLED: "true",
  });
  t.mock.method(fs, "existsSync", () => true);
  const today = reports.dayKey();
  const previous = reports.yesterday();
  const summaryDates = [];
  const rawIds = [];
  const makeTx = (id, date) => ({ id, startTime: `${date}T00:00:00+07:00`, status: "CHARGING", totalCost: 0 });
  t.mock.method(cmsApi, "createClient", () => ({
    renewKey: async () => {}, getPoints: async () => [], getCustomers: async () => [],
    getTransactions: async date => { summaryDates.push(date); return []; },
    getRawTransactions: async () => [makeTx("previous", previous), makeTx("today", today)],
  }));
  t.mock.method(reports, "createSheetWriter", async () => ({ write: async () => {} }));
  t.mock.method(reports, "createRawSheetWriter", async () => ({
    write: async rows => rawIds.push(...rows.map(row => row[0])),
  }));
  const run = reports.startRun({ from: previous, to: today, trigger: "scheduled", summaryDates: [today] });
  for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
    await new Promise(resolve => setImmediate(resolve));
  assert.equal(run.status, "SUCCESS");
  assert.deepEqual(summaryDates, [today]);
  assert.deepEqual(rawIds, ["previous", "today"]);
  assert.deepEqual(run.rows.map(row => row[0]), [today]);
  assert.throws(() => reports.startRun({ from: previous, to: today, summaryDates: [today] }), { statusCode: 400 });
});

test("raw init and per-day errors do not prevent summary writes, and status contains counts only", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key", CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json", CMS_RAW_SHEET_ENABLED: "true",
  });
  t.mock.method(fs, "existsSync", () => true);
  const input = fixture();
  const tx = { ...input.transactions[0], id: "fixture-private-row" };
  t.mock.method(cmsApi, "createClient", () => ({
    renewKey: async () => {}, getPoints: async () => input.points,
    getCustomers: async () => input.customers, getTransactions: async () => [tx],
    getRawTransactions: async () => [tx],
  }));
  t.mock.method(reports, "createSheetWriter", async () => ({ write: async () => {} }));
  let initError = true;
  t.mock.method(reports, "createRawSheetWriter", async () => {
    if (initError) throw new Error("Header lỗi");
    return { write: async () => {} };
  });
  const runDay = async () => {
    const run = reports.startRun({ from: "2026-11-16", to: "2026-11-16" });
    for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
      await new Promise(resolve => setImmediate(resolve));
    return run;
  };
  const partial = await runDay();
  assert.equal(partial.status, "PARTIAL");
  assert.equal(partial.rows.length, 1);
  assert.equal(partial.errors[0].target, "raw");
  initError = false;
  const retry = await runDay();
  assert.equal(retry.status, "SUCCESS");
  assert.deepEqual(retry.rawResults, [{ date: "2026-11-16", count: 1 }]);
  assert.doesNotMatch(JSON.stringify(reports.getStatus()), /fixture-private-row|fixture-key/);
});

test("background run rejects concurrency, surfaces per-day errors and allows explicit rerun without DB", async (t) => {
  setEnv(t, {
    CMS_API_KEY: "fixture-key",
    CMS_GOOGLE_SHEETS_SPREADSHEET_ID: "fixture-sheet",
    CMS_GOOGLE_SHEETS_TAB_NAME: "fixture",
    CMS_RAW_SHEET_ENABLED: "false",
    GOOGLE_APPLICATION_CREDENTIALS: "fixture.json",
  });
  t.mock.method(fs, "existsSync", () => true);
  t.mock.method(cmsApi, "createClient", () => ({
    renewKey: async () => {},
    getPoints: async () => fixture().points,
    getCustomers: async () => fixture().customers,
    getTransactions: async (date) => {
      if (date === "2026-11-15") throw new Error("CMS dữ liệu thiếu");
      return fixture().transactions;
    },
  }));
  const saved = [];
  t.mock.method(reports, "createSheetWriter", async () => ({
    write: async (row) => saved.push(row[0]),
  }));
  const run = reports.startRun({ from: "2026-11-15", to: "2026-11-16" });
  assert.throws(() => reports.startRun({ from: run.from, to: run.to }), {
    statusCode: 409,
  });
  for (let i = 0; i < 50 && run.status === "RUNNING"; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(run.status, "PARTIAL");
  assert.equal(run.processed, 2);
  assert.deepEqual(saved, ["2026-11-16"]);
  assert.equal(run.errors[0].date, "2026-11-15");
  assert.doesNotMatch(
    JSON.stringify(reports.getStatus()),
    /fixture-key|fixture.json/,
  );
  const retry = reports.startRun({ from: "2026-11-16", to: "2026-11-16" });
  for (let i = 0; i < 50 && retry.status === "RUNNING"; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(retry.status, "SUCCESS");
});

test("hourly worker finalizes yesterday once, retries failures and waits for active runs", (t) => {
  const worker = require("../src/modules/reports/workers/cmsReportWorker");
  const starts = [];
  let busy = false;
  t.mock.method(reports, "getConfig", () => ({ configured: true }));
  t.mock.method(reports, "getStatus", () => ({
    run: { status: busy ? "RUNNING" : "SUCCESS" },
  }));
  t.mock.method(reports, "startRun", (input) => {
    const run = { status: "RUNNING", rows: [] };
    starts.push({ input, run });
    return run;
  });
  worker.tick(new Date("2027-01-01T14:00:00Z"));
  worker.tick(new Date("2027-01-01T14:00:30Z"));
  assert.deepEqual(starts[0].input, {
    from: "2026-12-31", to: "2027-01-01", trigger: "scheduled",
    summaryDates: ["2026-12-31", "2027-01-01"]
  });
  assert.equal(starts.length, 1);
  starts[0].run.status = "PARTIAL";
  starts[0].run.rows = [["2027-01-01"]];
  busy = true;
  worker.tick(new Date("2027-01-01T15:00:00Z"));
  assert.equal(starts.length, 1);
  busy = false;
  worker.tick(new Date("2027-01-01T15:05:00Z"));
  assert.deepEqual(starts[1].input.summaryDates, ["2026-12-31", "2027-01-01"]);
  starts[1].run.status = "SUCCESS";
  starts[1].run.rows = [["2026-12-31"], ["2027-01-01"]];
  worker.tick(new Date("2027-01-01T16:00:00Z"));
  assert.deepEqual(starts[2].input.summaryDates, ["2027-01-01"]);
  starts[2].run.status = "SUCCESS";
  starts[2].run.rows = [["2027-01-01"]];
  worker.tick(new Date("2027-01-01T17:00:00Z"));
  assert.deepEqual(starts[3].input.summaryDates, ["2027-01-01", "2027-01-02"]);
  starts[3].run.status = "SUCCESS";
  starts[3].run.rows = [["2027-01-01"], ["2027-01-02"]];
  worker.tick(new Date("2027-01-01T18:00:00Z"));
  assert.deepEqual(starts[4].input.summaryDates, ["2027-01-02"]);
  starts[4].run.status = "SUCCESS";
  starts[4].run.rows = [["2027-01-02"]];
  worker.tick(new Date("2027-01-02T17:00:00Z"));
  assert.deepEqual(starts[5].input.summaryDates, ["2027-01-02", "2027-01-03"]);
});

test("worker retries the 23:55 fault refresh and warns if no late refresh succeeds", (t) => {
  const worker = require("../src/modules/reports/workers/cmsReportWorker");
  const attempts = [];
  const warnings = [];
  let busy = false;
  t.mock.method(reports, "getConfig", () => ({ configured: true }));
  t.mock.method(reports, "getStatus", () => ({ run: { status: busy ? "RUNNING" : "SUCCESS" } }));
  t.mock.method(reports, "markFaultFinalWarning", date => warnings.push(date));
  t.mock.method(reports, "startRun", () => ({ status: "SUCCESS", rows: [] }));
  t.mock.method(reports, "startFinalFaultRefresh", date => {
    const run = { date, status: "RUNNING" };
    attempts.push(run);
    return run;
  });
  worker.tick(new Date("2027-01-03T16:55:00Z"));
  assert.equal(attempts.length, 1);
  attempts[0].status = "FAILED";
  busy = true;
  worker.tick(new Date("2027-01-03T16:55:30Z"));
  assert.equal(attempts.length, 1);
  busy = false;
  worker.tick(new Date("2027-01-03T16:56:00Z"));
  assert.equal(attempts.length, 2);
  attempts[1].status = "FAILED";
  worker.tick(new Date("2027-01-03T17:00:00Z"));
  assert.deepEqual(warnings, ["2027-01-03"]);
  worker.tick(new Date("2027-01-04T16:55:00Z"));
  assert.equal(attempts.length, 3);
  attempts[2].status = "SUCCESS";
  worker.tick(new Date("2027-01-04T16:58:00Z"));
  assert.equal(attempts.length, 3);
  worker.tick(new Date("2027-01-04T17:00:00Z"));
  assert.deepEqual(warnings, ["2027-01-03"]);
});

test("CMS status/run endpoints reject non-admins and never expose the CMS key", async (t) => {
  process.env.JWT_SECRET ||= "cms-report-route-fixture";
  const express = require("express");
  const jwt = require("jsonwebtoken");
  const pool = require("../src/utils/db");
  t.after(() => pool.end());
  t.mock.method(pool, "query", async (sql, params) => [
    [
      {
        id: params[0],
        role: {
          1: "SUPER_ADMIN",
          2: "ADMIN",
          3: "SALES",
          4: "CTV",
          5: "NPP",
          6: "MKT",
        }[params[0]],
        status: "ACTIVE",
        token_version: 0,
      },
    ],
  ]);
  t.mock.method(reports, "getStatus", () => ({
    configured: false,
    message: "Missing configuration",
  }));
  t.mock.method(reports, "startRun", () => ({ id: "fixture-run" }));
  const customers = require("../src/services/cmsCustomerSheetService");
  t.mock.method(customers, "startRun", () => ({}));
  const app = express();
  app.use(express.json());
  app.use("/api/admin/cms-reports", require("../src/modules/reports/routes/cmsReports"));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/admin/cms-reports`;
    assert.equal((await fetch(`${base}/status`)).status, 401);
    for (let id = 1; id <= 6; id++) {
      const headers = {
        authorization: `Bearer ${jwt.sign({ id, tokenVersion: 0 }, process.env.JWT_SECRET)}`,
        "content-type": "application/json",
      };
      assert.equal(
        (await fetch(`${base}/status`, { headers })).status,
        id <= 2 ? 200 : 403,
      );
      assert.equal(
        (
          await fetch(`${base}/run`, {
            headers,
            method: "POST",
            body: JSON.stringify({ from: "2026-11-16", to: "2026-11-16" }),
          })
        ).status,
        id <= 2 ? 202 : 403,
      );
      assert.equal(
        (await fetch(`${base}/customers/run`, { headers, method: "POST" })).status,
        id <= 2 ? 202 : 403,
      );
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
