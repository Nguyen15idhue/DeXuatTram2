import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatProposalMoney, isProposalMoneyField } from './proposalMoney.js';

test('formats money without rounding or converting empty and invalid values to zero', () => {
  assert.equal(formatProposalMoney('1234567.8900', 'VND'), '1.234.567,8900 VND');
  assert.equal(formatProposalMoney('-12345678901234567890'), '-12.345.678.901.234.567.890');
  assert.equal(formatProposalMoney(0, '₫'), '0 ₫');
  assert.equal(formatProposalMoney(null, '₫'), '—');
  assert.equal(formatProposalMoney('không rõ', '₫'), 'không rõ');
  assert.equal(formatProposalMoney('1.234.567', '₫'), '1.234.567');
});

test('identifies monetary fields without changing non-money values', () => {
  assert.equal(isProposalMoneyField({ key: 'nq_gia_niem_yet', type: 'number' }), true);
  assert.equal(isProposalMoneyField({ key: 'so_tien', column_type: 'number' }), true);
  assert.equal(isProposalMoneyField({ key: 'total', type: 'formula', formula_config: '{"unit":"VND"}' }), true);
  assert.equal(isProposalMoneyField({ key: 'so_luong', column_type: 'number' }), false);
  assert.equal(isProposalMoneyField({ key: 'ghi_chu_dat_coc', type: 'textarea' }), false);
});
