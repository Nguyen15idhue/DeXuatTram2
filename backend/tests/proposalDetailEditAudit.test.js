const test = require('node:test');
const assert = require('node:assert/strict');
const audit = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditAudit');

const actor = { id: 8, role: 'SUPER_ADMIN' };

test('records full before and after values through the caller transaction', async () => {
  const calls = [];
  const connection = { query: async (...args) => { calls.push(args); return [{ insertId: 31 }]; } };
  const changes = {
    user_id: { old: 1, new: null },
    custom_data: { old: { value: 'old', untouched: 0 }, new: { value: 'new', untouched: 0 } },
    price: { old: '10.05', new: 0 }
  };
  const id = await audit.record(connection, { proposalId: 4, actor, reason: '  Điều chỉnh  ', changes });
  assert.equal(id, 31);
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /INSERT INTO proposal_detail_edit_audits/);
  assert.deepEqual(calls[0][1].slice(0, 4), [4, 8, 'SUPER_ADMIN', 'Điều chỉnh']);
  assert.deepEqual(JSON.parse(calls[0][1][4]), changes);
});

test('rejects invalid actors and incomplete audit entries before querying', async () => {
  const connection = { query: async () => assert.fail('invalid entry must not query') };
  for (const input of [
    { proposalId: 4, actor: { id: 8, role: 'ADMIN' }, changes: { x: { old: 1, new: 2 } } },
    { proposalId: 0, actor, changes: { x: { old: 1, new: 2 } } },
    { proposalId: 4, actor, changes: {} },
    { proposalId: 4, actor, changes: { x: { old: 1 } } },
    { proposalId: 4, actor, changes: { x: { old: undefined, new: null } } },
    { proposalId: 4, actor, changes: { x: { old: { nested: undefined }, new: null } } },
    { proposalId: 4, actor, changes: { x: { old: 1, new: NaN } } },
    { proposalId: 4, actor, changes: { x: { old: new Date('invalid'), new: null } } },
    { proposalId: 4, actor, changes: { x: { old: new Map([['lost', 1]]), new: null } } },
    { proposalId: 4, actor, changes: { x: { old: { [Symbol('lost')]: 1 }, new: null } } },
    { proposalId: 4, actor, changes: { x: { old: -0, new: 0 } } },
    { proposalId: 4, actor, reason: 'a'.repeat(5001), changes: { x: { old: 1, new: 2 } } }
  ]) {
    await assert.rejects(audit.record(connection, input), { statusCode: 400 });
  }
});

test('propagates database failures to the transaction caller', async () => {
  const connection = { query: async () => { throw new Error('audit insert failed'); } };
  await assert.rejects(audit.record(connection, {
    proposalId: 4, actor, changes: { status: { old: 'PENDING', new: 'GRADING' } }
  }), /audit insert failed/);
});
