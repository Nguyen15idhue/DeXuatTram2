// backend/src/services/libreOfficeService.js
// Chuyen file Word (.doc/.docx) sang PDF bang LibreOffice headless.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { PDFDocument } = require('pdf-lib');
const { promisify } = require('util');
const crypto = require('crypto');
const PizZip = require('pizzip');
const { DOMParser } = require('@xmldom/xmldom');

const TIMEOUT_MS = 60000;
const CONVERSION_VERSION = 'writer-pdf-v4';
const runFile = promisify(execFile);
const fontHashes = new Map();
let conversionTail = Promise.resolve();

const getConversionSignature = async () => {
  const [office, fonts] = await Promise.all([
    runFile('soffice', ['--version'], { timeout: TIMEOUT_MS, windowsHide: true }),
    runFile('fc-list', ['--format', '%{file}|%{family}|%{style}\n'], { timeout: TIMEOUT_MS, windowsHide: true }),
  ]);
  const fontEntries = fonts.stdout.trim().split('\n').filter(Boolean).sort().map((entry) => {
    const filename = entry.split('|')[0];
    const stat = fs.statSync(filename);
    let cached = fontHashes.get(filename);
    if (!cached || cached.size !== stat.size || cached.mtimeMs !== stat.mtimeMs) {
      cached = { size: stat.size, mtimeMs: stat.mtimeMs, hash: crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex') };
      fontHashes.set(filename, cached);
    }
    return `${entry}|${cached.hash}`;
  });
  return crypto.createHash('sha256').update([CONVERSION_VERSION, office.stdout.trim(), ...fontEntries].join('\n')).digest('hex');
};

const checkDocumentFonts = async (inputBuffer, ext) => {
  if (ext !== '.docx') return [];
  const missingFamilies = [];
  const zip = new PizZip(inputBuffer);
  const families = new Set();
  for (const name of Object.keys(zip.files).filter((name) => /^word\/(?:document|styles|header\d+|footer\d+)\.xml$/.test(name))) {
    const document = new DOMParser().parseFromString(zip.file(name).asText(), 'application/xml');
    const nodes = document.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'rFonts');
    for (let index = 0; index < nodes.length; index += 1) {
      for (const attribute of ['ascii', 'hAnsi', 'eastAsia', 'cs']) {
        const value = nodes[index].getAttribute(`w:${attribute}`);
        if (value) families.add(value);
      }
    }
  }
  for (const family of families) {
    const match = await runFile('fc-match', ['--format', '%{family}', '--', family], { timeout: TIMEOUT_MS, windowsHide: true });
    if (!match.stdout.split(',').some((value) => value.trim().toLowerCase() === family.toLowerCase())) {
      console.warn(`[Word preview] Missing font "${family}"; substituted with "${match.stdout.trim()}". Pagination may differ from Microsoft Word.`);
      missingFamilies.push(`Thiếu font "${family}", dùng "${match.stdout.trim()}"; phân trang có thể khác Word.`);
    }
  }
  return missingFamilies;
};

const injectCompatSettings = (inputBuffer) => {
  let zip;
  try { zip = new PizZip(inputBuffer); } catch { return inputBuffer; }
  if (!zip.file('word/document.xml')) return inputBuffer;
  const documentXml = zip.file('word/document.xml').asText();
  const hasTable = documentXml.includes('<w:tbl');
  const fullCompatLines = [
    '<w:compat xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
    '  <w:doNotExpandShiftReturn/>',
    '  <w:doNotUseHTMLParagraphAutoSpacing/>',
    '  <w:adjustLineHeightInTable/>',
    '  <w:doNotWrapTextWithPunct/>',
    '  <w:useWord2010TableStyleRules/>',
    '</w:compat>',
  ];
  const baseCompatLines = [
    '<w:compat xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
    '  <w:doNotExpandShiftReturn/>',
    '</w:compat>',
  ];
  const newline = String.fromCharCode(10);
  const compatXml = hasTable ? fullCompatLines.join(newline) : baseCompatLines.join(newline);
  const settingsEntry = zip.file('word/settings.xml');
  let settingsXml;
  if (settingsEntry) {
    settingsXml = settingsEntry.asText();
    if (!settingsXml.includes('w:compat')) {
      settingsXml = settingsXml.replace('</w:settings>', compatXml + '</w:settings>');
    }
  } else {
    settingsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + newline +
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + newline +
      compatXml + newline +
      '</w:settings>';
  }
  zip.file('word/settings.xml', settingsXml);
  try { return zip.generate({ type: 'nodebuffer' }); } catch { return inputBuffer; }
};
const forceFixedTableLayout = (inputBuffer) => {
  let zip;
  try { zip = new PizZip(inputBuffer); } catch { return inputBuffer; }
  const entry = zip.file('word/document.xml');
  if (!entry) return inputBuffer;
  let xml = entry.asText();
  // Thêm tblLayout fixed + tblW dxa cho mọi w:tbl nếu chưa có.
  // (Chỉ xử lý đơn giản: chèn tblLayout vào tblPr nếu thiếu; không tính gridCol.)
  xml = xml.replace(/<w:tblPr(\s[^>]*)?>([\s\S]*?)<\/w:tblPr>/g, (match, attrs, inner) => {
    if (inner.includes('w:tblLayout')) return match;
    return `<w:tblPr${attrs || ''}>${inner}<w:tblLayout w:type="fixed"/></w:tblPr>`;
  });
  zip.file('word/document.xml', xml);
  try { return zip.generate({ type: 'nodebuffer' }); } catch { return inputBuffer; }
};
const getCellText = (cellXml) => {
  const parts = [];
  const regex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let m;
  while ((m = regex.exec(cellXml)) !== null) parts.push(m[1]);
  return parts.join("");
};

const getCellFontSize = (cellXml) => {
  const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(cellXml);
  const sz = rPr ? /<w:sz w:val="(\d+)"/.exec(rPr[0]) : null;
  return sz ? parseInt(sz[1], 10) : 22;
};

const widenTableColumns = (xml) => {
  const gridM = xml.match(/<w:tblGrid>[\s\S]*?<\/w:tblGrid>/);
  if (!gridM) return xml;
  const gridOpenLen = '<w:tblGrid>'.length;
  const gridClose = '</w:tblGrid>';
  const start = gridM.index + gridOpenLen;
  const end = gridM.index + gridM[0].length - gridClose.length;
  const gridInner = xml.slice(start, end);
  const colRe = /<w:gridCol\b[^>]*\/>/g;
  const cols = [];
  let cm;
  while ((cm = colRe.exec(gridInner)) !== null) {
    const wAttr = /w:w="(\d+)"/.exec(cm[0]);
    cols.push({ width: parseInt(wAttr ? wAttr[1] : "0", 10) });
  }
  const required = new Array(cols.length).fill(0);
  const rowRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowXml = rm[0];
    const cellRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
    let cmm;
    let colCursor = 0;
    while ((cmm = cellRe.exec(rowXml)) !== null) {
      const cellXml = cmm[0];
      const spanM = /<w:gridSpan\b[^>]*\/>/.exec(cellXml);
      const spanVal = spanM ? parseInt(/w:val="(\d+)"/.exec(spanM[0])[1], 10) : 1;
      const text = getCellText(cellXml);
      const size = getCellFontSize(cellXml);
      const factor = /[^\x00-\x7F]/.test(text) ? 0.65 : 0.5;
      const w = Math.max(1, Math.ceil(text.length * size * factor * 20));
      const colStart = colCursor;
      colCursor += spanVal;
      for (let k = 0; k < spanVal; k += 1) {
        const idx = colStart + k;
        if (idx < required.length && w > required[idx]) required[idx] = w;
      }
    }
  }
  const finalW = cols.map((c, i) => c.width);
  const deficits = [];
  for (let i = 0; i < finalW.length; i += 1) {
    const need = required[i] - finalW[i];
    if (need > 0) deficits.push({ i, need });
  }
  if (deficits.length > 0) {
    const surpluses = [];
    for (let i = 0; i < finalW.length; i += 1) {
      const slack = finalW[i] - required[i];
      if (slack > 0) surpluses.push({ i, avail: slack });
    }
    surpluses.sort((a, b) => b.avail - a.avail);
    let remaining = deficits.reduce((s, d) => s + d.need, 0);
    const deficitList = deficits.slice().sort((a, b) => b.need - a.need);
    for (const s of surpluses) {
      if (remaining <= 0) break;
      for (const d of deficitList) {
        if (remaining <= 0) break;
        const give = Math.min(s.avail, d.need);
        finalW[s.i] -= give;
        finalW[d.i] += give;
        d.need -= give;
        remaining -= give;
      }
    }
  }
  const newInner = finalW.map((w) => '<w:gridCol w:w="' + w + '"/>').join("");
  const newGrid = '<w:tblGrid>' + newInner + '</w:tblGrid>';
  const newXml = xml.slice(0, gridM.index) + newGrid + xml.slice(gridM.index + gridM[0].length);
  return newXml;
};

const normalizeTableLayout = (tableXml) => {
  let xml = tableXml;
  const cellMar = '<w:tblCellMar><w:top w:w="0"/><w:left w:w="8"/><w:bottom w:w="0"/><w:right w:w="8"/></w:tblCellMar>';
  xml = xml.replace(/<w:tblCellMar>[\s\S]*?<\/w:tblCellMar>/, cellMar);
  xml = xml.replace(/<w:tblCellMar\/>/, cellMar);
  xml = xml.replace(/<w:ind(?:\s[^>]*)?<\/>/g, "");
  xml = xml.replace(/<w:trPr>/g, '<w:trPr><w:cantSplit/>');
  xml = widenTableColumns(xml);
  return xml;
};

const normalizeDocxXml = (xml) => {
  const pattern = /<w:tbl[\s\S]*?<\/w:tbl>/g;
  let lastIndex = 0;
  let result = '';
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    result += xml.slice(lastIndex, match.index);
    result += normalizeTableLayout(match[0]);
    lastIndex = pattern.lastIndex;
  }
  return result + xml.slice(lastIndex);
};

const normalizeDocumentTables = (inputBuffer) => {
  let zip;
  try { zip = new PizZip(inputBuffer); } catch { return inputBuffer; }
  const entry = zip.file('word/document.xml');
  if (!entry) return inputBuffer;
  const xml = normalizeDocxXml(entry.asText());
  zip.file('word/document.xml', xml);
  try { return zip.generate({ type: 'nodebuffer' }); } catch { return inputBuffer; }
};
const FONT_FALLBACKS = {
  Times_New_Roman: 'Times New Roman',
  TimesNewRoman: 'Times New Roman',
  'Times New Roman': 'Times New Roman',
  Arial: 'Arial',
  Helvetica: 'Arial',
  Calibri: 'Calibri',
  'Calibri Light': 'Calibri',
  Verdana: 'Verdana',
  Tahoma: 'Tahoma',
};

const resolveFontFallback = (family) => FONT_FALLBACKS[String(family)] || 'Arial';

const replaceFontInXml = (xml, from, to) => {
  const re = /<w:rFonts\b[^>]*>/g;
  return xml.replace(re, (el) => el.split(from).join(to));
};

const replaceFontsInDocument = (inputBuffer, family) => {
  let zip;
  try { zip = new PizZip(inputBuffer); } catch { return inputBuffer; }
  const entry = zip.file('word/document.xml');
  if (!entry) return inputBuffer;
  const xml = entry.asText();
  const next = replaceFontInXml(xml, family, resolveFontFallback(family));
  if (next === xml) return inputBuffer;
  zip.file('word/document.xml', next);
  try { return zip.generate({ type: 'nodebuffer' }); } catch { return inputBuffer; }
};

const performConversion = async (inputBuffer, inputExt = '.docx') => {
  const ext = inputExt.toLowerCase().startsWith('.') ? inputExt.toLowerCase() : '.' + inputExt.toLowerCase();
  if (!['.doc', '.docx'].includes(ext)) throw new Error('Chỉ chuyển đổi Word DOC/DOCX sang PDF');
  if (!Buffer.isBuffer(inputBuffer) || !inputBuffer.length || inputBuffer.length > 20 * 1024 * 1024) {
    throw new Error('File Word phải có nội dung và không vượt quá 20 MB');
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lo-'));
  const inName = 'input' + ext;
  const inPath = path.join(tmpDir, inName);
  const outPath = path.join(tmpDir, 'input.pdf');

  try {
    const fontWarnings = await checkDocumentFonts(inputBuffer, ext);
  let bufferToWrite = inputBuffer;
  if (ext === '.docx') {
    bufferToWrite = injectCompatSettings(inputBuffer);
    bufferToWrite = forceFixedTableLayout(bufferToWrite);
    bufferToWrite = normalizeDocumentTables(bufferToWrite);
    for (const family of fontWarnings) {
      bufferToWrite = replaceFontsInDocument(bufferToWrite, family);
    }
  }
  fs.writeFileSync(inPath, bufferToWrite);

    let conversionError = null;
    let convertedOk = false;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await new Promise((resolve, reject) => {
          execFile(
            'soffice',
            [`-env:UserInstallation=${pathToFileURL(path.join(tmpDir, 'profile')).href}`,
              '--headless', '--convert-to', 'pdf:writer_pdf_Export', '--outdir', tmpDir, inPath],
            { timeout: TIMEOUT_MS, windowsHide: true },
            (err, stdout, stderr) => {
              if (err) {
                reject(new Error('LibreOffice convert failed: ' + (err.message || stderr || stdout)));
                return;
              }
              resolve();
            }
          );
        });
        convertedOk = true;
        break;
      } catch (err) {
        conversionError = err;
      }
    }
    if (!convertedOk) throw conversionError;

    if (!fs.existsSync(outPath)) {
      throw new Error('LibreOffice khong tao duoc file PDF');
    }
    const pdfBuffer = fs.readFileSync(outPath);
    if (pdfBuffer.length > 20 * 1024 * 1024 || pdfBuffer.subarray(0, 5).toString() !== '%PDF-') {
      throw new Error('File PDF chuyển đổi không hợp lệ hoặc vượt quá 20 MB');
    }
    const pdf = await PDFDocument.load(pdfBuffer);
    if (pdf.getPageCount() < 1) throw new Error('File PDF chuyển đổi không có trang');
    return { pdfBuffer, fontWarnings };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

const convertToPdf = (inputBuffer, inputExt) => {
  const result = conversionTail.then(() => performConversion(inputBuffer, inputExt));
  conversionTail = result.then(() => undefined, () => undefined);
  return result;
};

module.exports = { convertToPdf, getConversionSignature, normalizeDocumentTables, widenTableColumns, normalizeTableLayout };
