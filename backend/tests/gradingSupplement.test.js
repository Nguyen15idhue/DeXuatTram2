const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const grading = require('../src/modules/proposals/services/proposalGradingService');
const grouped = require('../src/modules/proposals/services/gradingSupplement');
const requests = require('../src/modules/proposals/services/proposalRequestService');
const lifecycle = require('../src/modules/proposals/services/proposalLifecycle');
const notifications = require('../src/modules/notifications/services/notificationService');

test('grouped supplement blocks only requesting departments and legacy requests block both', () => {
  const qh = [{ grading_supplement_parts: JSON.stringify({ QH: { reason: 'Bổ sung ảnh' } }) }];
  assert.equal(grouped.isBlocked(qh, 'QH'), true);
  assert.equal(grouped.isBlocked(qh, 'PL'), false);
  assert.equal(grouped.isBlocked([{ grading_supplement_parts: null }], 'QH'), true);
  assert.equal(grouped.isBlocked([{ grading_supplement_parts: null }], 'PL'), true);
  assert.throws(() => grouped.isBlocked([{ grading_supplement_parts: '[' }], 'PL'));
});

test('simultaneous departments share one task, stale completion is rejected, and later requests start a new round', async t => {
  const proposal = { id: 42, status: 'GRADING', user_id: 9, custom_data: {},
    quy_hoach_score: null, phap_ly_score: null };
  const saved = [];
  let tail = Promise.resolve();
  let nextId = 1;
  t.mock.method(pool, 'getConnection', async () => {
    let unlock;
    return {
      beginTransaction: async () => {},
      commit: async () => { if (unlock) unlock(); unlock = null; },
      rollback: async () => { if (unlock) unlock(); unlock = null; },
      release: () => {},
      query: async (sql, params = []) => {
        if (sql.includes('FROM station_proposals WHERE id = ? FOR UPDATE')) {
          const previous = tail;
          tail = new Promise(resolve => { unlock = resolve; });
          await previous;
          return [[{ ...proposal }]];
        }
        if (sql.includes("request_type = 'SUPPLEMENT'") && sql.includes('FOR UPDATE')) {
          return [saved.filter(item => item.status === 'OPEN').map(item => ({ ...item }))];
        }
        if (sql.includes("COUNT(*) AS n FROM proposal_requests")) return [[{ n: saved.length }]];
        if (sql.includes('INSERT INTO proposal_requests')) {
          const item = {
            id: nextId++, proposal_id: params[0], description: params[1], requested_by: params[2],
            owner_id: params[5], target_user_id: params[5], round_no: params[6],
            grading_supplement_parts: params[7], grading_supplement_version: 1,
            request_type: 'SUPPLEMENT', status: 'OPEN', proposal_status: proposal.status
          };
          saved.push(item);
          return [{ insertId: item.id }];
        }
        if (sql.includes('UPDATE proposal_requests SET description')) {
          const item = saved.find(entry => entry.id === params[2]);
          item.description = params[0];
          item.grading_supplement_parts = params[1];
          item.grading_supplement_version++;
          return [{ affectedRows: 1 }];
        }
        if (sql.startsWith('SELECT status, grading_supplement_version')) {
          const item = saved.find(entry => entry.id === Number(params[0]));
          return [item ? [{ ...item }] : []];
        }
        if (sql.startsWith("UPDATE proposal_requests SET status = 'DONE'")) {
          saved.find(entry => entry.id === Number(params[2])).status = 'DONE';
          return [{ affectedRows: 1 }];
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }
    };
  });
  t.mock.method(requests, 'getRequestById', async id => {
    const item = saved.find(entry => entry.id === Number(id));
    return item && { ...item, proposal_status: proposal.status };
  });
  t.mock.method(lifecycle, 'logActivity', async () => {});
  t.mock.method(lifecycle, 'notifyStepReceivers', async () => {});
  t.mock.method(notifications, 'getUserName', async () => 'Người chấm');
  t.mock.method(notifications, 'create', async () => {});
  const superUser = { id: 1, role: 'SUPER_ADMIN' };
  const create = (department, reason) => grading.requestSupplement({
    id: 42, user: superUser, gradeRole: 'BOTH', department, reason
  });
  const [first, second] = await Promise.all([
    create('QH', 'Bổ sung ảnh vị trí'),
    create('PL', 'Bổ sung giấy chứng nhận')
  ]);
  assert.equal(first.requestId, second.requestId);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].grading_supplement_version, 2);
  assert.match(saved[0].description, /Quy hoạch: Bổ sung ảnh vị trí/);
  assert.match(saved[0].description, /Back Office \(Pháp lý\): Bổ sung giấy chứng nhận/);
  await assert.rejects(() => create('PL', 'Yêu cầu trùng'), { statusCode: 409 });
  await assert.rejects(() => grading.requestSupplement({
    id: 42, user: superUser, gradeRole: 'BOTH', reason: 'Chưa chọn phòng'
  }), { statusCode: 400 });
  await assert.rejects(() => requests.completeRequest(first.requestId, {
    user: superUser, resolutionNote: 'Đã bổ sung', expectedVersion: 1
  }), { statusCode: 409 });
  assert.equal(saved[0].status, 'OPEN');
  await requests.completeRequest(first.requestId, {
    user: superUser, resolutionNote: 'Đã bổ sung', expectedVersion: 2
  });
  assert.equal(saved[0].status, 'DONE');
  const later = await create('PL', 'Bổ sung tài liệu mới');
  assert.notEqual(later.requestId, first.requestId);
  assert.equal(saved[1].round_no, 2);
  assert.doesNotMatch(saved[1].description, /ảnh vị trí/);
  saved[1].status = 'DONE';
  saved.push({ id: 3, status: 'OPEN', grading_supplement_parts: null });
  await assert.rejects(() => create('QH', 'Bổ sung ảnh mới'), { statusCode: 409 });
  await assert.rejects(() => create('PL', 'Bổ sung giấy mới'), { statusCode: 409 });
});
