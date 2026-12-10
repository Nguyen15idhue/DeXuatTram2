const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const reports = require('../src/modules/proposals/services/proposalReportService');
const approval = require('../src/modules/proposals/services/proposalApprovalService');
const users = require('../src/modules/identity/accounts/adminUser.service');
const documents = require('../src/modules/proposals/services/proposalReportDocumentService');
const lifecycle = require('../src/modules/proposals/services/proposalLifecycle');
const requests = require('../src/modules/proposals/services/proposalRequestService');

const user = (id, department, chuc_vu, role = 'SALES') => ({
  id, full_name: `User ${id}`, role, custom_data: { department, chuc_vu }
});

test('review receives preview signer positions without creating an active signature configuration', async (t) => {
  const draft = [{ user_id: 7, full_name: 'Người phụ trách', page: 1, pos_x: 0.3 }];
  const initialDraft = [{
    user_id: 8,
    full_name: 'Người ký nháy',
    boxes: [{ id: 1, page: 2, pos_x: 0.1, pos_y: 0.2, box_width: 0.12, box_height: 0.05 }],
  }];
  t.mock.method(reports, 'resolveScope', async () => ({ isAdmin: true }));
  t.mock.method(documents, 'listDocuments', async () => [
    {
      id: 91,
      signing_file: { id: 11 },
      signature_anchor_snapshot: JSON.stringify({
        draft_signers: draft,
        draft_initial_signers: initialDraft,
      }),
    },
    { id: 92, signing_file: { id: 12 }, signature_anchor_snapshot: JSON.stringify({ draft_signers: [] }) }
  ]);
  t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM station_proposals')) return [[{ id: 71, status: 'PROPOSAL_REPORT_REVIEWING' }]];
    if (sql.includes('FROM proposal_signature_configs')) return [[]];
    if (sql.includes('FROM users')) return [[]];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const result = await approval.getSignatureConfig({ user: { id: 1 }, id: 71 });
  assert.deepEqual(result.documents[0].signers, draft);
  assert.equal(result.documents[0].has_signature_draft, true);
  assert.deepEqual(result.documents[0].initial_signers, initialDraft);
  assert.equal(result.documents[1].has_signature_draft, true);
  assert.deepEqual(result.documents[1].signers, []);
  assert.deepEqual(result.signers, []);
});

test('initial signature layout rejects stale document versions before reading or saving the PDF', async (t) => {
  const snapshot = { draft_initial_signers: [] };
  t.mock.method(reports, 'resolveScope', async () => ({ role: 'SUPER_ADMIN', isAdmin: true }));
  t.mock.method(documents, 'listDocuments', async () => [{
    id: 91,
    is_current: 1,
    conversion_status: 'READY',
    signing_file: { id: 11, mime_type: 'application/pdf' },
    signature_anchor_snapshot: JSON.stringify(snapshot),
  }]);
  t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM station_proposals')) {
      return [[{ id: 71, status: 'PROPOSAL_REPORT_REVIEWING' }]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  await assert.rejects(
    approval.updateInitialSignatureLayout({
      user: { id: 1, role: 'SUPER_ADMIN' },
      id: 71,
      documentId: 91,
      fileId: 11,
      expectedVersion: '0'.repeat(64),
      initialSigners: [],
    }),
    { statusCode: 409 },
  );
});

test('Back Office can save an eligible initial signer and validated positions without advancing proposal status', async (t) => {
  const crypto = require('crypto');
  const fs = require('fs/promises');
  const PDFDocument = require('pdf-lib').PDFDocument;
  const files = require('../src/services/fileService');
  const snapshot = { anchors: [], draft_initial_signers: [] };
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const pdfBytes = Buffer.from(await pdf.save());
  const updateCalls = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async (sql, params) => {
      if (sql.includes('FROM station_proposals')) {
        return [[{ id: 71, status: 'PROPOSAL_REPORT_REVIEWING' }]];
      }
      if (sql.includes('FROM proposal_report_documents')) {
        return [[{
          id: 91,
          signing_file_id: 11,
          conversion_status: 'READY',
          signature_anchor_snapshot: snapshot,
          mime_type: 'application/pdf',
        }]];
      }
      if (sql.includes('FROM proposal_signature_configs')) return [[]];
      if (sql.includes('FROM proposal_initial_signature_configs')) return [[]];
      if (sql.includes('FROM users')) return [[{ id: 8 }]];
      if (sql.includes('UPDATE proposal_report_documents')) {
        updateCalls.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected transaction SQL: ${sql}`);
    },
  };
  t.mock.method(reports, 'resolveScope', async () => ({
    role: 'ADMIN',
    isAdmin: true,
    isBackOffice: true,
  }));
  t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM station_proposals')) {
      return [[{ id: 71, user_id: 7, status: 'PROPOSAL_REPORT_REVIEWING' }]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(documents, 'listDocuments', async () => [{
    id: 91,
    is_current: 1,
    conversion_status: 'READY',
    signing_file: { id: 11, mime_type: 'application/pdf' },
    signature_anchor_snapshot: snapshot,
  }]);
  t.mock.method(approval, 'getDocumentSignerCandidates', async () => [
    { id: 8, full_name: 'Người ký nháy', chuc_vu: 'GĐKV' },
  ]);
  t.mock.method(files, 'getFilePath', async () => ({
    file: { mime_type: 'application/pdf' },
    filePath: 'mock.pdf',
  }));
  t.mock.method(fs, 'readFile', async () => pdfBytes);
  t.mock.method(lifecycle, 'logActivity', async () => {});

  const expectedVersion = crypto.createHash('sha256')
    .update(JSON.stringify(snapshot))
    .digest('hex');
  const result = await approval.updateInitialSignatureLayout({
    user: { id: 5, role: 'ADMIN' },
    id: 71,
    documentId: 91,
    fileId: 11,
    expectedVersion,
    initialSigners: [{
      user_id: 8,
      boxes: [{ page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.12, box_height: 0.05 }],
    }],
  });

  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].params[1], 91);
  assert.deepEqual(JSON.parse(updateCalls[0].params[0]).draft_initial_signers, result.initial_signers);
  assert.equal(result.initial_signers[0].user_id, 8);
  assert.equal(result.initial_signers[0].boxes[0].page, 1);
  assert.equal(result.initial_layout_version, crypto.createHash('sha256')
    .update(JSON.stringify({ ...snapshot, draft_initial_signers: result.initial_signers }))
    .digest('hex'));
});

test('preview signer candidates include active template users and reject inactive template users', async (t) => {
  const proposal = { id: 71, user_id: 7, custom_data: { nguoi_phu_trach: { id: 8 } } };
  const snapshot = { anchors: [
    { mode: 'field', field: 'nguoi_phu_trach' },
    { mode: 'fixed', user_id: 9 },
    { mode: 'fixed', user_id: 10 }
  ] };
  t.mock.method(pool, 'query', async (sql, params) => {
    assert.match(sql, /status = 'ACTIVE'/);
    assert.deepEqual(params, [8, 9, 10]);
    return [[user(8, 'Kinh doanh', 'GĐKV'), user(9, 'Phòng kỹ thuật', 'Giám đốc')]];
  });
  const result = await approval.getDocumentSignerCandidates(proposal, snapshot, [user(7, 'Kinh doanh', 'SALES')]);
  assert.deepEqual(result.map((candidate) => candidate.id), [7, 8, 9]);
});

test('anchor detection is tied to the selected document and resolves active responsible user', async (t) => {
  const fs = require('fs/promises');
  const files = require('../src/services/fileService');
  const detector = require('../src/modules/documents/services/pdfAnchorDetector');
  const proposal = { id: 71, user_id: 7, status: 'PROPOSAL_REPORT_REVIEWING', custom_data: { nguoi_phu_trach: { id: 7 } } };
  const snapshot = { box: { width: 0.3, height: 0.1 }, anchors: [
    { anchor_token: 'sign_gdkv', label: 'Ký GĐKV', mode: 'field', field: 'nguoi_phu_trach' },
    { anchor_token: 'sign_tgd', label: 'Ký TGĐ', mode: 'fixed', user_id: 9 }
  ] };
  let docs = [
    { id: 91, conversion_status: 'READY', signing_file: { id: 11, mime_type: 'application/pdf' }, signature_anchor_snapshot: JSON.stringify(snapshot) },
    { id: 92, conversion_status: 'READY', signing_file: { id: 12, mime_type: 'application/pdf' }, signature_anchor_snapshot: null }
  ];
  t.mock.method(reports, 'resolveScope', async () => ({ isAdmin: true }));
  t.mock.method(documents, 'listDocuments', async () => docs);
  t.mock.method(files, 'getFilePath', async id => { assert.equal(id, 11); return { filePath: 'mock' }; });
  t.mock.method(fs, 'readFile', async () => Buffer.from('PDF'));
  t.mock.method(detector, 'detectAnchors', async (_pdf, anchors) => anchors.map(item => ({ ...item, found: true, page: 2, pos_x: 0.2, pos_y: 0.3 })));
  t.mock.method(pool, 'query', async sql => {
    if (sql.includes('FROM station_proposals')) return [[proposal]];
    if (sql.includes('SELECT id, full_name FROM users')) return [[{ id: 7, full_name: 'Người phụ trách' }]];
    if (sql.includes('FROM users')) return [[user(7, 'Kinh doanh', 'GĐKV')]];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  await assert.rejects(approval.detectSignatureAnchors({ user: { id: 1 }, id: 71 }), { statusCode: 400 });
  const result = await approval.detectSignatureAnchors({ user: { id: 1 }, id: 71, documentId: 91 });
  assert.equal(result.anchors[0].user_id, 7);
  assert.equal(result.anchors[1].user_id, null);
  assert.equal(result.anchors[0].page, 2);
  assert.equal((await approval.detectSignatureAnchors({ user: { id: 1 }, id: 71, documentId: 92 })).reason, 'missing_snapshot');
  await assert.rejects(approval.detectSignatureAnchors({ user: { id: 1 }, id: 71, documentId: 93 }), { statusCode: 404 });
  proposal.custom_data.nguoi_phu_trach = null;
  assert.equal((await approval.detectSignatureAnchors({ user: { id: 1 }, id: 71, documentId: 91 })).anchors[0].user_id, null);
});

test('signer groups prioritize department/title, then owner, assignee and all CTV ancestors without duplicates', async (t) => {
  const rows = [
    user(1, 'Ban Tổng giám đốc', 'Tổng giám đốc'),
    user(2, 'Ban Tổng giám đốc', 'Phó Tổng giám đốc'),
    user(3, 'Ban Tổng giám đốc', 'Chuyên viên'),
    user(4, 'Phòng Tài chính', 'Trưởng phòng'),
    user(5, 'Phòng Back Office', 'Chuyên viên'),
    user(6, 'Kinh doanh', 'CTV', 'CTV'),
    user(7, 'Kinh doanh', 'GĐKV'),
    user(8, 'Kinh doanh', 'GĐTT'),
    user(9, 'Kinh doanh', 'CTV', 'CTV'),
  ];
  let proposal = { id: 71, user_id: 9, custom_data: { nguoi_phu_trach: { id: 6 } } };
  t.mock.method(reports, 'resolveScope', async () => ({ isAdmin: true }));
  const ancestors = t.mock.method(users, 'getAncestorIds', async id => {
    assert.equal(id, 6);
    return [7, 8, 1, 4, 5, 9];
  });
  t.mock.method(pool, 'query', async sql =>
    [sql.includes('FROM users') ? rows : [proposal]]);
  const candidates = async () => (await approval.getSignerCandidates({ user: { id: 1 }, id: 71 })).candidates;
  const initial = await candidates();
  assert.deepEqual(initial.map(row => [row.id, row.category]), [
    [1, 'Tổng giám đốc'], [4, 'Phòng Tài chính'], [5, 'Back Office'],
    [9, 'Người đề xuất'], [6, 'Người phụ trách'], [7, 'Người quản lý'], [8, 'Người quản lý']
  ]);
  assert.equal(new Set(initial.map(row => row.id)).size, initial.length);
  proposal.user_id = 1;
  assert.equal((await candidates()).find(row => row.id === 1).category, 'Tổng giám đốc');
  proposal.user_id = 6;
  assert.equal((await candidates()).find(row => row.id === 6).category, 'Người đề xuất');
  proposal.custom_data = JSON.stringify({ nguoi_phu_trach: { id: 7 } });
  const calls = ancestors.mock.callCount();
  assert.equal((await candidates()).some(row => row.category === 'Người quản lý'), false);
  assert.equal(ancestors.mock.callCount(), calls);
  proposal.custom_data = {};
  assert.equal((await candidates()).some(row => row.category === 'Người phụ trách'), false);
});

test('report submission derives model from committed poles, keeps TDT amounts and preserves code/source tables', async (t) => {
  const file = { id: 11, original_name: 'report.pdf', mime_type: 'application/pdf' };
  const originalCustom = {
    ma_de_xuat: 'TDT_HNO_0001', mo_hinh_dau_tu: 'TDT', loai_uu_tien: 1,
    tdt_tru: [{ so_luong: 10, loai_tru: 'DC60' }], other_field: 'preserve',
  };
  let stage;
  let saved;
  let log;
  const query = async (sql, params = []) => {
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
    if (sql.includes('FROM users WHERE id')) return [[{ custom_data: {} }]];
    if (sql.includes('FROM station_proposals')) {
      return [[{ id: 71, user_id: 1, status: stage, custom_data: originalCustom }]];
    }
    if (sql.includes('FROM files')) return [[file]];
    if (sql.includes('FROM data_list_rows')) return [[{ data: { ten: 'DC60', gia: 100 } }]];
    if (sql.includes('UPDATE station_proposals')) {
      saved = { custom: JSON.parse(params[0]), rows: JSON.parse(params[1]), total: params[2] };
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'getConnection', async () => ({
    query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {}
  }));
  t.mock.method(documents, 'prepareDocuments', async () => [{ id: 91, signing_file: file }]);
  t.mock.method(documents, 'activateDocuments', async () => {});
  t.mock.method(lifecycle, 'logActivity', async event => { log = event; });
  t.mock.method(lifecycle, 'transition', async () => ({}));
  t.mock.method(requests, 'closeRequests', async () => {});
  const submit = models => reports.uploadReport({
    user: { id: 1, role: 'SUPER_ADMIN' }, id: 71, files: [file],
    chotSoLuongTru: models.map(mo_hinh => ({ mo_hinh, so_luong: 2, loai_tru: 'DC60' })),
  });
  for (stage of ['PROPOSAL_REPORT_CREATING', 'PROPOSAL_REPORT_RE_CREATING', 'PROPOSAL_REPORT_UPDATING']) {
    for (const [models, expected] of [
      [['TDT'], 'TDT'], [['LK'], 'LK'], [['NQ'], 'NQ'], [['LK', 'NQ'], 'NQ_LK'],
      [['TDT', 'LK'], 'LK'], [['TDT', 'NQ'], 'NQ'], [['TDT', 'LK', 'NQ'], 'NQ_LK'],
    ]) {
      const result = await submit(models);
      assert.equal(saved.custom.mo_hinh_dau_tu, expected);
      assert.equal(result.mo_hinh_dau_tu, expected);
      assert.equal(saved.custom.loai_uu_tien, expected === 'TDT' ? 1 : 2);
      assert.equal(saved.total, models.length * 200);
      assert.equal(saved.rows.length, models.length);
      assert.equal(saved.custom.ma_de_xuat, originalCustom.ma_de_xuat);
      assert.deepEqual(saved.custom.tdt_tru, originalCustom.tdt_tru);
      assert.equal(saved.custom.other_field, 'preserve');
      if (expected !== 'TDT') assert.equal(log.changedFields.mo_hinh_dau_tu.new, expected);
    }
  }
  saved = null;
  await assert.rejects(submit(['NQ_LK']), /sửa hoặc tách NQ_LK/);
  await assert.rejects(submit(['INVALID']), /chỉ chọn TDT, LK hoặc NQ/);
  await assert.rejects(submit([]), /Vui lòng nhập số lượng trụ chốt/);
  assert.equal(saved, null);
});

test('saving signature config rejects users excluded by the updated candidate rules', async (t) => {
  const signature = require('../src/modules/proposals/services/proposalSignatureService');
  t.mock.method(reports, 'resolveScope', async () => ({ role: 'SUPER_ADMIN', isAdmin: true }));
  t.mock.method(signature._internals, 'withSignatureMutationLock', async (_id, action) => action());
  t.mock.method(documents, 'listDocuments', async () => [{
    id: 91, conversion_status: 'READY', signing_file: { id: 11, mime_type: 'application/pdf', original_name: 'report.pdf' }
  }]);
  t.mock.method(pool, 'query', async sql => [sql.includes('FROM users')
    ? [user(2, 'Ban Tổng giám đốc', 'Phó Tổng giám đốc')]
    : [{ id: 71, user_id: 7, status: 'PROPOSAL_REPORT_REVIEWING', custom_data: {} }]]);
  await assert.rejects(approval.configureSignature({
    user: { id: 1, role: 'SUPER_ADMIN' }, id: 71, backOfficeNote: 'Ghi chú kiểm tra',
    documents: [{ document_id: 91, file_id: 11, signers: [{ user_id: 2 }] }]
  }), /Chỉ được chọn người ký thuộc các nhóm được phép/);
});

test('paired submission checks retained documents under lock and activates both models together', async (t) => {
  const rows = [
    { mo_hinh: 'NQ', so_luong: 1, loai_tru: 'DC60', gia_chot: 80, gia_niem_yet: 100, gia_uu_dai: 80, thanh_tien: 80, ghi_chu: '' },
    { mo_hinh: 'LK', so_luong: 1, loai_tru: 'DC60', gia_chot: 100, gia_niem_yet: 100, gia_uu_dai: 80, thanh_tien: 100, ghi_chu: '' }
  ];
  const proposal = { id: 71, user_id: 1, status: 'PROPOSAL_REPORT_RE_CREATING',
    custom_data: { mo_hinh_dau_tu: 'NQ_LK', file_bc_dx: [{ id: 11 }], file_bc_dx_sources: [{ id: 11 }] },
    chot_so_luong_tru: rows, tong_gia_tri_chot: 180, ngay_du_kien_on: '2026-12-01' };
  const files = [
    { id: 11, original_name: 'old.pdf', mime_type: 'application/pdf', size: 10 },
    { id: 12, original_name: 'new.pdf', mime_type: 'application/pdf', size: 10 }
  ];
  let retainedCurrent = 1;
  let activations = 0;
  let commits = 0;
  let rollbacks = 0;
  const labeled = [];
  const resetRecoveries = [];
  const query = async (sql, params = []) => {
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
    if (sql.includes('FROM users WHERE id')) return [[{ custom_data: {} }]];
    if (sql.includes('FROM station_proposals')) {
      return [[sql.includes('DATE_FORMAT') ? { ...proposal, saved_on_date: '2026-12-01' } : proposal]];
    }
    if (sql.includes('FROM files')) return [files];
    if (sql.includes('FROM data_list_rows')) return [[{ data: { ten: 'DC60', gia: 100, gia_uu_dai: 80 } }]];
    if (sql.startsWith('SELECT id, is_current, report_model')) return [[{
      id: params[0], is_current: params[0] === 91 ? retainedCurrent : 0, report_model: null, signed_file_id: null
    }]];
    if (sql.startsWith('UPDATE proposal_document_recoveries')) {
      resetRecoveries.push(params[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE proposal_report_documents SET report_model')) {
      labeled.push(params);
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('UPDATE station_proposals')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected SQL: ${sql}`);
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'getConnection', async () => ({
    query, beginTransaction: async () => {}, commit: async () => { commits++; },
    rollback: async () => { rollbacks++; }, release() {}
  }));
  t.mock.method(documents, 'prepareDocuments', async () => files.map((file, index) => ({
    id: 91 + index, source_file_id: file.id, signing_file: file
  })));
  t.mock.method(documents, 'activateDocuments', async () => { activations++; });
  t.mock.method(lifecycle, 'logActivity', async () => {});
  t.mock.method(lifecycle, 'transition', async () => ({}));
  t.mock.method(requests, 'closeRequests', async () => {});
  const generation = require('../src/modules/proposals/services/proposalReportGenerationService');
  const draft = await reports.getGenerationDraft(71);
  const input = {
    user: { id: 1, role: 'SUPER_ADMIN' }, id: 71, files, chotSoLuongTru: rows,
    ngayDuKienOn: '2026-12-01', expectedDraftRevision: draft.revision,
    expectedProposalSnapshot: generation.snapshotHash(proposal),
    pairedDocuments: [
      { model: 'NQ', fileId: 11, retainedDocumentId: 91 },
      { model: 'LK', fileId: 12, signatureAnchorSnapshot: { template_id: 22 } }
    ]
  };
  await reports.uploadReport(input);
  assert.equal(activations, 1);
  assert.equal(commits, 1);
  assert.deepEqual(labeled.map(item => item[0]), ['NQ', 'LK']);
  assert.deepEqual(resetRecoveries, [91]);
  assert.equal(JSON.parse(labeled[1][1]).template_id, 22);
  retainedCurrent = 0;
  await assert.rejects(reports.uploadReport(input), { statusCode: 409 });
  assert.equal(activations, 1);
  assert.equal(commits, 1);
  assert.equal(rollbacks, 1);
  retainedCurrent = 1;
  t.mock.method(require('../src/modules/documents/services/documentService'), 'resolveManagerPhone', async (_proposal, _connection, lock) => {
    assert.equal(lock, true);
    return { id: 8, phone: 'changed' };
  });
  t.mock.method(generation, 'phoneHash', value => value.phone);
  await assert.rejects(reports.uploadReport({ ...input, expectedResponsiblePhoneHash: 'old' }), /SĐT GĐKV quản lý/);
  assert.equal(activations, 1);
  assert.equal(rollbacks, 2);
});

test.after(async () => { await pool.end(); });
