import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateContractExpiry, getContractTermYears, parseContractDateInput, formatContractDateInput } from './contractDates.js';

test('parses and formats contract dates without changing calendar day', () => {
  assert.equal(parseContractDateInput('29/02/2024'), '2024-02-29');
  assert.equal(formatContractDateInput('2024-02-29'), '29/02/2024');
  for (const value of ['29/02/2025', '31/04/2024', '1/02/2024', '29/02/', '2024-02-29', '']) {
    assert.equal(parseContractDateInput(value), '');
  }
});

test('calculates whole calendar years and clamps leap day', () => {
  assert.equal(calculateContractExpiry('2024-02-29', '1'), '2025-02-28');
  assert.equal(calculateContractExpiry('2024-02-29', '4'), '2028-02-29');
  assert.equal(calculateContractExpiry('2026-11-12', '5'), '2031-11-12');
  assert.equal(getContractTermYears('2024-02-29', '2025-02-28'), '1');
  assert.equal(getContractTermYears('2024-03-01', '2025-09-01'), '');
});

test('rejects malformed dates, nonpositive or fractional terms and overflow', () => {
  for (const [date, years] of [
    ['2026-02-29', '1'], ['', '1'], ['2026-01-01', '0'],
    ['2026-01-01', '-1'], ['2026-01-01', '1.5'], ['9999-12-31', '1']
  ]) assert.equal(calculateContractExpiry(date, years), '');
});
