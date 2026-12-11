const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const PizZip = require('pizzip');
const pool = require('../src/utils/db');
const fileService = require('../src/services/fileService');
const documentTemplateService = require('../src/modules/documents/services/documentTemplateService');

test('storage paths use the shared upload root and read legacy module files', (t) => {
  const storageKey = 'report-generated/template-check.pdf';
  const canonicalPath = path.resolve(__dirname, '../storage/uploads', storageKey);
  const legacyPath = path.resolve(__dirname, '../src/modules/storage/uploads', storageKey);
  assert.equal(fileService.getStoragePath(storageKey), canonicalPath);
  assert.throws(() => fileService.getStoragePath('../outside.pdf'), /Đường dẫn file không hợp lệ/);

  t.mock.method(fs, 'existsSync', (filePath) => path.resolve(filePath) === legacyPath);
  assert.equal(fileService.getExistingStoragePath(storageKey), legacyPath);
});

test('listTokens includes tokens from the document body, header and footer', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'document-template-test-'));
  const filePath = path.join(dir, 'template.docx');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const zip = new PizZip();
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{body_value}</w:t></w:r></w:p></w:body></w:document>');
  zip.file('word/header1.xml', '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{header_</w:t></w:r><w:r><w:t>value}</w:t></w:r></w:p></w:hdr>');
  zip.file('word/footer1.xml', '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>{footer_value}</w:t></w:r></w:p></w:ftr>');
  fs.writeFileSync(filePath, zip.generate({ type: 'nodebuffer' }));

  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('FROM document_templates')) {
      return [[{
        id: 1, name: 'Template', entity: 'station_proposals', model: 'TDT',
        file_id: 7, mapping: '{}', status: 'active'
      }]];
    }
    if (sql.includes('FROM files WHERE id = ?')) {
      return [[{
        storage_key: 'general/template.docx',
        mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        original_name: 'template.docx',
        status: 'active'
      }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  t.mock.method(fileService, 'getExistingStoragePath', () => filePath);

  const tokens = await documentTemplateService.listTokens(1);
  assert.deepEqual(tokens.map((item) => item.token), ['{body_value}', '{header_value}', '{footer_value}']);
  assert.equal(tokens[1].part, 'word/header1.xml');
  assert.equal(tokens[1].split, true);
  assert.equal(tokens[2].part, 'word/footer1.xml');
});
