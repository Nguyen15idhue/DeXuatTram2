const test = require('node:test');
const assert = require('node:assert/strict');
const PizZip = require('pizzip');
const { DOMParser } = require('@xmldom/xmldom');
const converter = require('../src/modules/documents/services/libreOfficeService');

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const directChild = (parent, name) => Array.from(parent.childNodes)
  .find((node) => node.nodeType === 1 && node.localName === name && node.namespaceURI === W_NS);

const makeMargins = (value) => ['top', 'left', 'bottom', 'right']
  .map((side) => `<w:${side} w:w="${value}" w:type="dxa"/>`)
  .join('');

test('normalizes table cell margins to about 4px and preserves signature anchor margins', () => {
  const zip = new PizZip();
  zip.file('word/document.xml', `<w:document xmlns:w="${W_NS}"><w:body>
    <w:tbl><w:tblPr><w:tblCellMar>${makeMargins(0)}</w:tblCellMar></w:tblPr><w:tr>
      <w:tc><w:tcPr><w:tcMar>${makeMargins(0)}</w:tcMar></w:tcPr></w:tc>
    </w:tr></w:tbl>
    <w:tbl><w:tblPr><w:tblCellMar>${makeMargins(0)}</w:tblCellMar>
      <w:tblDescription w:val="tmt-proposal-signature-anchor"/>
    </w:tblPr><w:tr><w:tc><w:tcPr/></w:tc></w:tr></w:tbl>
  </w:body></w:document>`);

  const normalized = new PizZip(converter.normalizeDocumentTables(zip.generate({ type: 'nodebuffer' })));
  const doc = new DOMParser().parseFromString(normalized.file('word/document.xml').asText(), 'application/xml');
  const [regularTable, signatureTable] = Array.from(doc.getElementsByTagNameNS(W_NS, 'tbl'));

  const regularTableMargins = directChild(directChild(regularTable, 'tblPr'), 'tblCellMar');
  const regularCellMargins = directChild(
    directChild(Array.from(regularTable.getElementsByTagNameNS(W_NS, 'tc'))[0], 'tcPr'),
    'tcMar'
  );
  for (const marginContainer of [regularTableMargins, regularCellMargins]) {
    for (const side of ['top', 'left', 'bottom', 'right']) {
      assert.equal(directChild(marginContainer, side).getAttribute('w:w'), '60');
      assert.equal(directChild(marginContainer, side).getAttribute('w:type'), 'dxa');
    }
  }

  const signatureMargins = directChild(directChild(signatureTable, 'tblPr'), 'tblCellMar');
  for (const side of ['top', 'left', 'bottom', 'right']) {
    assert.equal(directChild(signatureMargins, side).getAttribute('w:w'), '0');
  }
});
