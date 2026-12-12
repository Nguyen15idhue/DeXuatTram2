const test = require('node:test');
const assert = require('node:assert/strict');
const { token } = require('../src/modules/proposals/admin-proposals/sua-chi-tiet/services/proposalDetailEditSnapshot');

test('snapshot token ignores object key order but preserves types and row order', () => {
  const current = {
    proposal: { id: 1, total: '10.05', updated_at: new Date('2026-01-01T00:00:00.000Z') },
    documents: [{ id: 3 }, { id: 4 }]
  };
  assert.equal(token(current), token({
    documents: [{ id: 3 }, { id: 4 }],
    proposal: { updated_at: new Date('2026-01-01T00:00:00.000Z'), total: '10.05', id: 1 }
  }));
  assert.notEqual(token(current), token({ ...current, documents: [{ id: 4 }, { id: 3 }] }));
  assert.notEqual(token({ value: 0 }), token({ value: '0' }));
  assert.notEqual(token({ value: null }), token({}));
  assert.notEqual(token({ value: new Date('2026-01-01T00:00:00.000Z') }), token({ value: '2026-01-01T00:00:00.000Z' }));
});

test('snapshot token fails explicitly for unsupported or incomplete values', () => {
  const extraArrayProperty = [1];
  extraArrayProperty.extra = 2;
  const hiddenProperty = {};
  Object.defineProperty(hiddenProperty, 'hidden', { value: 1 });
  for (const value of [undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 1n, Array(1),
    new Date('invalid'), new Set([1]), { [Symbol('hidden')]: 1 }, extraArrayProperty, hiddenProperty]) {
    assert.throws(() => token({ value }), TypeError);
  }
  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => token(cycle), TypeError);
});
