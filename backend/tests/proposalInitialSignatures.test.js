const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { PDFDocument } = require('pdf-lib');
const QRCode = require('qrcode');
const signedDocuments = require('../src/modules/documents/services/signedDocumentService');

test('stamps initial signatures as image-only marks on each configured PDF page', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  pdf.addPage([600, 800]);
  const source = Buffer.from(await pdf.save());
  const image = await QRCode.toBuffer('initial signature');
  const sha256 = crypto.createHash('sha256').update(image).digest('hex');
  const output = await signedDocuments._internals.stampPdf(source, [], {
    initials: [{
      image_data: image,
      image_sha256: sha256,
      positions: [
        { page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.12, box_height: 0.05 },
        { page: 2, pos_x: 0.7, pos_y: 0.8, box_width: 0.12, box_height: 0.05 }
      ]
    }]
  });
  assert.notDeepEqual(output, source);
  assert.doesNotMatch(output.toString('latin1'), /Signer Name|Signed at/);
  assert.equal((await PDFDocument.load(output)).getPageCount(), 2);
  await assert.rejects(
    signedDocuments._internals.stampPdf(source, [], {
      initials: [{
        image_data: image,
        image_sha256: sha256,
        positions: [{ page: 3, pos_x: 0, pos_y: 0, box_width: 0.1, box_height: 0.1 }]
      }]
    }),
    /không hợp lệ/
  );
});

test('does not stamp an initial signature when its stored image hash is invalid', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  const image = await QRCode.toBuffer('initial signature');
  await assert.rejects(
    signedDocuments._internals.stampPdf(Buffer.from(await pdf.save()), [], {
      initials: [{
        image_data: image,
        image_sha256: '0'.repeat(64),
        positions: [{ page: 1, pos_x: 0.1, pos_y: 0.2, box_width: 0.12, box_height: 0.05 }]
      }]
    }),
    /không hợp lệ/
  );
});
