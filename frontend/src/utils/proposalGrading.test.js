import assert from 'node:assert/strict';
import {
  getBlockingMissingLegalDocs,
  getMissingLegalDocs,
  isLegalDocsComplete
} from './proposalGrading.js';

const gcnOnly = { custom_data: { legal_document: [{ id: 1 }] } };
assert.equal(isLegalDocsComplete(gcnOnly), true, 'GCN có → đủ để chấm dù thiếu ĐKKD');
assert.deepEqual(getBlockingMissingLegalDocs(gcnOnly), []);
assert.deepEqual(getMissingLegalDocs(gcnOnly), ['Đăng ký kinh doanh']);

const dkkdOnly = { custom_data: { dkkd_cccd_hkd: [{ id: 2 }] } };
assert.equal(isLegalDocsComplete(dkkdOnly), false, 'thiếu GCN → vẫn chặn');
assert.deepEqual(getBlockingMissingLegalDocs(dkkdOnly), ['Giấy chứng nhận quyền sử dụng đất']);

const none = { custom_data: {} };
assert.equal(isLegalDocsComplete(none), false);
assert.deepEqual(getMissingLegalDocs(none), ['Giấy chứng nhận quyền sử dụng đất', 'Đăng ký kinh doanh']);

const direct = { custom_data: { mo_hinh_dau_tu: 'NQ', chinh_sach_nq: 'Trả thẳng' } };
assert.equal(isLegalDocsComplete(direct), true, 'chính sách Trả thẳng → không bắt buộc');

console.log('proposalGrading legal-docs checks: PASS');
