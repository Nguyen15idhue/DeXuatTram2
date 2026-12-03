const test = require('node:test');
const assert = require('node:assert/strict');
const pool = require('../src/utils/db');
const service = require('../src/services/proposalSignatureService');
const reports = require('../src/services/proposalReportService');
const review = require('../src/services/proposalReviewService');
const documents = require('../src/services/proposalReportDocumentService');
const signedDocuments = require('../src/services/signedDocumentService');
const lifecycle = require('../src/services/proposalLifecycle');
const notification = require('../src/services/notificationService');

test('signing initials commits once and returns success after writing the audit log', async (t) => {
  const imageBytes = Buffer.from('signature-image');
  const proposal = {
    id: 1148,
    status: 'SIGNATURE_PENDING',
    user_id: 7,
    ma_de_xuat: 'DX-1148',
    custom_data: {},
  };
  const initialConfig = {
    id: 31,
    proposal_id: 1148,
    document_id: 91,
    file_id: 11,
    user_id: 5,
    positions: [{ page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.12, box_height: 0.05 }],
    status: 'PENDING',
    created_by: 4,
    full_name: 'Người ký nháy',
  };
  const document = {
    id: 91,
    conversion_status: 'READY',
    signing_file: { id: 11, mime_type: 'application/pdf', original_name: 'report.pdf' },
  };
  const auditEntries = [];
  let committed = 0;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed += 1; },
    rollback: async () => {},
    release: () => {},
    query: async (sql) => {
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }]];
      if (sql.includes('SELECT id FROM users')) return [[]];
      if (sql.includes('SELECT id, file_url FROM signatures')) {
        return [[{ id: 22, file_url: '/signature.png' }]];
      }
      if (sql.includes('SELECT status FROM station_proposals')) {
        return [[{ status: 'SIGNATURE_PENDING' }]];
      }
      if (sql.includes('UPDATE proposal_initial_signature_configs')) {
        if (initialConfig.status !== 'PENDING') return [{ affectedRows: 0 }];
        initialConfig.status = 'SIGNED';
        initialConfig.signature_id = 22;
        initialConfig.image_data = imageBytes;
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };

  t.mock.method(reports, 'resolveScope', async (user) => ({
    userId: user.id,
    role: user.role,
    department: 'Back Office',
    isAdmin: false,
    isBackOffice: true,
    isFinance: false,
  }));
  t.mock.method(review, 'resolveRoleKey', () => 'BACK_OFFICE');
  t.mock.method(documents, 'getSigningDocuments', async () => [document]);
  t.mock.method(signedDocuments, 'validateSignature', async () => ({ bytes: imageBytes }));
  t.mock.method(lifecycle, 'logActivity', async (entry) => { auditEntries.push(entry); });
  t.mock.method(notification, 'getUserName', async () => 'Người ký nháy');
  t.mock.method(notification, 'statusMessage', () => 'Đã ký nháy');
  t.mock.method(notification, 'create', async () => {});
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('FROM station_proposals p')) return [[proposal]];
    if (sql.includes('FROM proposal_signature_configs')) return [[]];
    if (sql.includes('FROM proposal_initial_signature_configs')) return [[{ ...initialConfig }]];
    if (sql.includes('FROM proposal_requests')) return [[]];
    if (sql.includes('FROM signatures WHERE user_id')) return [[{ id: 22, file_url: '/signature.png' }]];
    if (sql.includes('AS total')) return [[{ total: 1, pending: 1 }]];
    throw new Error(`Unexpected pool query: ${sql}`);
  });

  const result = await service.signInitials({
    user: { id: 5, role: 'SALES' },
    id: 1148,
    documentId: 91,
  });

  assert.equal(committed, 1);
  assert.equal(initialConfig.status, 'SIGNED');
  assert.equal(result.documents[0].initial_signatures[0].status, 'SIGNED');
  assert.equal(auditEntries.length, 1);
  assert.match(auditEntries[0].changedFields.initial_signature.new, /15 bytes$/);
  await assert.rejects(
    service.signInitials({
      user: { id: 5, role: 'SALES' },
      id: 1148,
      documentId: 91,
    }),
    { statusCode: 403, message: 'Bạn không có chữ ký nháy đang chờ trên tài liệu này' },
  );
  assert.equal(committed, 1, 'A retry must not commit a second signature');
  assert.equal(auditEntries.length, 1, 'A retry must not write a second audit entry');
});
