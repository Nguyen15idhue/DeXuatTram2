const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const JSZip = require('jszip');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const pool = require('../../../utils/db');
const fileService = require('../../../services/fileService');
const signatureSnapshots = require('./signatureSnapshotService');
const signerTextLayout = require('../../../../assets/signatureTextLayout.json');

const execFileAsync = promisify(execFile);
const IMAGE_TEXT_GAP_PT = 11;
const PDF_POINTS_PER_CSS_PIXEL = 0.75;
const SIGNATURE_BLOCK_MARKER = 'TMT-EGREEN-SIGNATURE-BLOCK-V3';
const IMAGE_CONVERT_TIMEOUT_MS = 15000;
const MAX_CONVERTED_IMAGE_BYTES = 32 * 1024 * 1024;

const xmlEscape = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const clamp = (value) => Math.min(1, Math.max(0, Number(value) || 0));
const invalidDocument = (message) => Object.assign(new Error(message), { statusCode: 400 });

const signerBox = (signer, minHeightRatio = signerTextLayout.minBoxHeightRatio) => {
  const posX = clamp(signer.pos_x);
  const width = Math.min(
    1 - posX,
    Math.max(
      0,
      signer.box_width !== null
        && signer.box_width !== undefined
        && Number.isFinite(Number(signer.box_width))
        ? Number(signer.box_width)
        : 0.25
    )
  );
  const height = Math.min(
    1,
    Math.max(
      minHeightRatio,
      signer.box_height !== null
        && signer.box_height !== undefined
        && Number.isFinite(Number(signer.box_height))
        ? Number(signer.box_height)
        : minHeightRatio
    )
  );
  const posY = Math.min(1 - height, clamp(signer.pos_y));
  return {
    posX,
    posY: Math.min(posY, 1 - height),
    width,
    height
  };
};

const formatSignedTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${get('hour')}:${get('minute')}:${get('second')} ${get('day')}/${get('month')}/${get('year')}`;
};

const fontPaths = () => {
  const fontDirectories = [
    process.env.SIGNATURE_FONT_DIR,
    ...(process.platform === 'win32' ? ['C:\\Windows\\Fonts'] : []),
    '/usr/share/fonts/truetype/msttcorefonts'
  ].filter(Boolean);
  const findFont = (fileNames) => {
    for (const directory of fontDirectories) {
      for (const fileName of fileNames) {
        const candidate = path.join(directory, fileName);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return path.join(fontDirectories[0] || '/app/signature-fonts', fileNames[0]);
  };
  return {
    regular: process.env.SIGNATURE_FONT_REGULAR || findFont([
      'times.ttf',
      'Times_New_Roman.ttf',
      'Times New Roman.ttf'
    ]),
    bold: process.env.SIGNATURE_FONT_BOLD || findFont([
      'timesbd.ttf',
      'Times_New_Roman_Bold.ttf',
      'Times New Roman Bold.ttf'
    ])
  };
};

const getSignerFonts = async (pdf) => {
  const paths = fontPaths();
  const fonts = {};
  pdf.registerFontkit(fontkit);
  for (const font of ['regular', 'bold']) {
    const filePath = paths[font];
    if (!fs.existsSync(filePath)) {
      throw new Error(
        `Không tìm thấy font Times New Roman (${font}). Hãy mount thư mục font hợp lệ vào SIGNATURE_FONT_DIR hoặc cấu hình SIGNATURE_FONT_${font.toUpperCase()}.`
      );
    }
    const fontBytes = await fs.promises.readFile(filePath);
    fonts[font] = {
      metrics: fontkit.create(fontBytes),
      embedded: await pdf.embedFont(fontBytes, { subset: true })
    };
  }
  return fonts;
};

const parseColor = (hex) => {
  const value = String(hex || '').replace(/^#/, '');
  if (!/^[\da-f]{6}$/i.test(value)) {
    throw new Error(`Màu chữ ký không hợp lệ: ${hex}`);
  }
  return rgb(
    Number.parseInt(value.slice(0, 2), 16) / 255,
    Number.parseInt(value.slice(2, 4), 16) / 255,
    Number.parseInt(value.slice(4, 6), 16) / 255
  );
};

const drawSignerLine = (page, signer, box, pageWidth, pageHeight, fonts, key, value, topPt) => {
  const line = signerTextLayout.lines[key];
  const font = fonts[line.font];
  const metrics = font.metrics;
  const fontSize = line.fontSizePt;
  const metricHeight = ((metrics.ascent - metrics.descent) / metrics.unitsPerEm) * fontSize;
  const baselineFromTop = signerTextLayout.topPaddingPx * PDF_POINTS_PER_CSS_PIXEL
    + (signerTextLayout.lineHeightPt - metricHeight) / 2
    + (metrics.ascent / metrics.unitsPerEm) * fontSize;
  const leftPadding = signerTextLayout.leftPaddingPx * PDF_POINTS_PER_CSS_PIXEL;
  const rightPadding = signerTextLayout.rightPaddingPx * PDF_POINTS_PER_CSS_PIXEL;
  if (!value) return;

  const text = String(value).normalize('NFC');
  const innerLeft = box.posX * pageWidth + leftPadding;
  const innerWidth = box.width * pageWidth - leftPadding - rightPadding;
  const textWidth = measureSignerText(fonts, key, text);

  page.drawText(text, {
    x: innerLeft,
    y: pageHeight - topPt - baselineFromTop,
    size: fontSize,
    font: font.embedded,
    color: parseColor(line.color)
  });
};

const signerTextValues = (signer) => ({
  name: signer.recovery_manual ? `Hoàn tất thủ công: ${signer.full_name || ''}` : `Đã ký bởi: ${signer.full_name || ''}`,
  time: signer.recovery_manual ? '' : `Đã ký lúc: ${formatSignedTime(signer.signed_at) || 'Thời gian ký'}`
});

const measureSignerText = (fonts, key, text) => {
  const line = signerTextLayout.lines[key];
  const metrics = fonts[line.font].metrics;
  return (metrics.layout(text).advanceWidth / metrics.unitsPerEm) * line.fontSizePt;
};

const expandSignerBox = (signer, box, pageWidthPt, fonts) => {
  const padding = (signerTextLayout.leftPaddingPx + signerTextLayout.rightPaddingPx) * PDF_POINTS_PER_CSS_PIXEL;
  const textWidth = Math.max(0, ...Object.entries(signerTextValues(signer)).map(([key, text]) => (
    text ? measureSignerText(fonts, key, String(text).normalize('NFC')) : 0
  )));
  const maxWidth = (1 - box.posX) * pageWidthPt;
  const width = Math.min(maxWidth, Math.max(box.width * pageWidthPt, textWidth + padding));
  return { ...box, width: width / pageWidthPt };
};

const loadSignerFontMetrics = async () => {
  const paths = fontPaths();
  const fonts = {};
  for (const font of ['regular', 'bold']) {
    fonts[font] = { metrics: fontkit.create(await fs.promises.readFile(paths[font])) };
  }
  return fonts;
};

const drawSignerDetails = (page, signer, box, pageWidth, pageHeight, fonts) => {
  const boxTopPt = box.posY * pageHeight;
  const boxHeightPt = box.height * pageHeight;
  const lineHeightPt = signerTextLayout.lineHeightPt;
  const footerTopPt = boxTopPt + boxHeightPt - lineHeightPt * 2;
  const values = signerTextValues(signer);

  drawSignerLine(page, signer, box, pageWidth, pageHeight, fonts, 'name', values.name, footerTopPt);
  drawSignerLine(page, signer, box, pageWidth, pageHeight, fonts, 'time', values.time, footerTopPt + lineHeightPt);
};

const signerImageRegion = (boxTop, boxHeight, ptScale = 1) => {
  const lineHeight = signerTextLayout.lineHeightPt * ptScale;
  const footerTop = boxTop + boxHeight - lineHeight * 2;
  const top = boxTop;
  const height = Math.max(0, footerTop - top - IMAGE_TEXT_GAP_PT * ptScale);
  return { top, height };
};

const convertSignatureImage = async (filePath) => {
  const inputPath = `${path.resolve(filePath)}[0]`;
  const { stdout } = await execFileAsync('convert', [
    '-limit', 'thread', '1',
    '-limit', 'memory', '64MiB',
    '-limit', 'map', '128MiB',
    '-limit', 'disk', '256MiB',
    inputPath,
    '-auto-orient',
    '-strip',
    '-resize', '2048x2048>',
    'png:-'
  ], {
    encoding: 'buffer',
    maxBuffer: MAX_CONVERTED_IMAGE_BYTES,
    timeout: IMAGE_CONVERT_TIMEOUT_MS
  });
  if (!Buffer.isBuffer(stdout) || stdout.length === 0) {
    throw invalidDocument('Không thể chuyển đổi ảnh chữ ký');
  }
  return stdout;
};

const parsePngDimensions = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null;
  if (buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4E || buffer[3] !== 0x47) return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height) return null;
  return { width, height };
};

const readSignature = async (signer) => {
  const snapshot = await signatureSnapshots.read(signer.id);
  if (snapshot) {
    const dims = parsePngDimensions(snapshot);
    if (!dims) throw invalidDocument('Bản chụp chữ ký không phải ảnh PNG hợp lệ');
    return { bytes: snapshot, extension: 'png', contentType: 'image/png', width: dims.width, height: dims.height };
  }
  const [rows] = await pool.query(
    'SELECT file_path FROM signatures WHERE id = ? LIMIT 1',
    [signer.signature_id]
  );
  const filePath = rows[0]?.file_path;
  return readSignatureFile(filePath, signer.full_name);
};

const readSignatureFile = async (filePath, fullName) => {
  if (!filePath || !fs.existsSync(filePath)) {
    throw Object.assign(new Error(`Không tìm thấy ảnh chữ ký của ${fullName || 'người ký'}`), { statusCode: 404 });
  }
  let bytes;
  try {
    bytes = await convertSignatureImage(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('Không tìm thấy ImageMagick trong image backend', { cause: error });
    }
    if (error.killed || error.code === 'ETIMEDOUT') {
      throw new Error('Xử lý ảnh chữ ký vượt quá thời gian cho phép', { cause: error });
    }
    throw invalidDocument(`Ảnh chữ ký của ${fullName || 'người ký'} không hợp lệ`);
  }
  const dims = parsePngDimensions(bytes);
  if (!dims) throw invalidDocument('Ảnh chữ ký không phải ảnh PNG hợp lệ');
  return { bytes, extension: 'png', contentType: 'image/png', width: dims?.width, height: dims?.height };
};

exports.validateSignature = async (signatureId) => readSignature({ signature_id: signatureId });
exports.readSignature = readSignature;
exports.readSignatureFile = readSignatureFile;

const stampPdf = async (source, signers, { includeImages = true, signatureImages = null, initials = [] } = {}) => {
  let pdf;
  try {
    pdf = await PDFDocument.load(source);
  } catch {
    throw invalidDocument('Không đọc được file PDF BCĐX');
  }
  const fonts = signers.length ? await getSignerFonts(pdf) : null;
  const keywords = String(pdf.getKeywords() || '')
    .split(/\s+/)
    .filter(Boolean);
  pdf.setKeywords([...new Set([...keywords, SIGNATURE_BLOCK_MARKER])]);
  for (const signer of signers) {
    const pageIndex = Number(signer.page) - 1;
    if (pageIndex < 0 || pageIndex >= pdf.getPageCount()) {
      throw invalidDocument(`Trang ký của ${signer.full_name || 'người ký'} không tồn tại trong file PDF`);
    }
    const page = pdf.getPage(pageIndex);
    const { width, height } = page.getSize();
    const box = signatureImages ? signerBox(signer) : expandSignerBox(signer, signerBox(signer), width, fonts);
    if (signatureImages) {
      const requiredWidth = expandSignerBox(signer, box, width, fonts).width * width;
      const textWidth = Math.max(...Object.entries(signerTextValues(signer)).map(([key, value]) =>
        measureSignerText(fonts, key, String(value).normalize('NFC'))));
      if (textWidth + signerTextLayout.leftPaddingPx * PDF_POINTS_PER_CSS_PIXEL > (1 - box.posX) * width
        || box.height * height < signerTextLayout.lineHeightPt * 3) {
        throw invalidDocument(`Ô ký ${signer.full_name} quá nhỏ hoặc thông tin ký vượt mép trang; tăng kích thước/đổi vị trí`);
      }
      box.width = requiredWidth / width;
    }
    if (includeImages && !(signatureImages && !signatureImages.has(Number(signer.id)))) {
      const signature = signatureImages
        ? { bytes: signatureImages.get(Number(signer.id)) }
        : await readSignature(signer);
      const image = await pdf.embedPng(signature.bytes);
      const boxWidth = box.width * width;
      const boxHeight = box.height * height;
      const imageLeftPadding = signerTextLayout.leftPaddingPx * PDF_POINTS_PER_CSS_PIXEL;
      const imageRightPadding = signerTextLayout.rightPaddingPx * PDF_POINTS_PER_CSS_PIXEL;
      const region = signerImageRegion(box.posY * height, boxHeight);
      const imageRegionHeight = region.height;
      const imageTop = region.top;
      const availableImageWidth = Math.max(0, boxWidth - imageLeftPadding - imageRightPadding);
      const scale = Math.min((availableImageWidth * 0.88) / image.width, imageRegionHeight / image.height);
      const drawWidth = image.width * scale;
      const drawHeight = image.height * scale;
      page.drawImage(image, {
        x: box.posX * width + imageLeftPadding + (availableImageWidth - drawWidth) / 2,
        y: height - imageTop - (imageRegionHeight + drawHeight) / 2,
        width: drawWidth,
        height: drawHeight
      });
    }
    drawSignerDetails(
      page,
      signer,
      box,
      width,
      height,
      fonts
    );
  }
  const embeddedInitials = new Map();
  for (const initial of initials) {
    const bytes = Buffer.isBuffer(initial.image_data)
      ? initial.image_data
      : Buffer.from(initial.image_data || '');
    if (!bytes.length || crypto.createHash('sha256').update(bytes).digest('hex') !== initial.image_sha256) {
      throw invalidDocument('Ảnh chữ ký nháy đã ký không hợp lệ');
    }
    let image = embeddedInitials.get(initial.image_sha256);
    if (!image) {
      try {
        image = await pdf.embedPng(bytes);
      } catch {
        throw invalidDocument('Ảnh chữ ký nháy không phải PNG hợp lệ');
      }
      embeddedInitials.set(initial.image_sha256, image);
    }
    const positions = Array.isArray(initial.positions) ? initial.positions : [];
    for (const box of positions) {
      const pageNumber = Number(box.page);
      const posX = Number(box.pos_x);
      const posY = Number(box.pos_y);
      const boxWidth = Number(box.box_width);
      const boxHeight = Number(box.box_height);
      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.getPageCount()
        || ![posX, posY, boxWidth, boxHeight].every(Number.isFinite)
        || posX < 0 || posY < 0 || boxWidth <= 0 || boxHeight <= 0
        || posX + boxWidth > 1 || posY + boxHeight > 1) {
        throw invalidDocument('Vị trí chữ ký nháy không hợp lệ trong file PDF');
      }
      const page = pdf.getPage(pageNumber - 1);
      const { width, height } = page.getSize();
      const availableWidth = boxWidth * width;
      const availableHeight = boxHeight * height;
      const scale = Math.min(availableWidth / image.width, availableHeight / image.height);
      const drawWidth = image.width * scale;
      const drawHeight = image.height * scale;
      page.drawImage(image, {
        x: posX * width + (availableWidth - drawWidth) / 2,
        y: height - (posY + boxHeight) * height + (availableHeight - drawHeight) / 2,
        width: drawWidth,
        height: drawHeight
      });
    }
  }
  return Buffer.from(await pdf.save());
};

const imageDrawing = ({ relationshipId, signer, box, imageId, pageWidth, pageHeight, imageWidth, imageHeight }) => {
  const boxWidthTwips = Math.max(1, Math.round(box.width * pageWidth));
  const boxHeightTwips = Math.max(1, Math.round(box.height * pageHeight));
  const leftPaddingTwips = signerTextLayout.leftPaddingPx * PDF_POINTS_PER_CSS_PIXEL * 20;
  const rightPaddingTwips = signerTextLayout.rightPaddingPx * PDF_POINTS_PER_CSS_PIXEL * 20;
  const availableWidthTwips = Math.max(1, boxWidthTwips - leftPaddingTwips - rightPaddingTwips);
  const region = signerImageRegion(0, boxHeightTwips, 20);
  const regionHeightTwips = Math.max(1, region.height);
  const regionTopTwips = region.top;

  let drawWidthTwips = availableWidthTwips;
  let drawHeightTwips = regionHeightTwips;
  if (imageWidth && imageHeight) {
    const scale = Math.min(
      (availableWidthTwips * 0.88) / imageWidth,
      regionHeightTwips / imageHeight
    );
    drawWidthTwips = Math.max(1, Math.round(imageWidth * scale));
    drawHeightTwips = Math.max(1, Math.round(imageHeight * scale));
  }
  const xTwips = Math.round(box.posX * pageWidth) + leftPaddingTwips + Math.max(0, Math.round((availableWidthTwips - drawWidthTwips) / 2));
  const yTwips = Math.round(regionTopTwips + Math.max(0, (regionHeightTwips - drawHeightTwips) / 2));

  const width = drawWidthTwips;
  const height = drawHeightTwips;
  const x = xTwips;
  const y = yTwips;
  const name = xmlEscape(`Chữ ký ${signer.full_name || signer.user_id}`);
  return `<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${imageId}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${x * 635}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${y * 635}</wp:posOffset></wp:positionV><wp:extent cx="${width * 635}" cy="${height * 635}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${imageId}" name="${name}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${imageId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relationshipId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width * 635}" cy="${height * 635}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
};

const textDrawing = ({ signer, box, drawingId, pageWidth, pageHeight }) => {
  const x = Math.round(box.posX * pageWidth);
  const width = Math.max(1, Math.round(box.width * pageWidth));
  const lineHeightTwips = Math.round(signerTextLayout.lineHeightPt * 20);
  const lineKeys = ['name', 'time'];
  const textByKey = signerTextValues(signer);
  const boxTop = Math.round(box.posY * pageHeight);
  const boxHeight = Math.round(box.height * pageHeight);
  const footerHeight = lineHeightTwips * 2;
  const height = footerHeight;
  const y = boxTop + boxHeight - height;
  const bodyWrap = 'none';
  const paragraphs = lineKeys.map((key) => {
    const line = signerTextLayout.lines[key];
    const value = textByKey[key] || '';
    const fontSize = Math.round(line.fontSizePt * 2);
    const fontFamily = xmlEscape(signerTextLayout.fontFamily);
    const color = line.color.replace(/^#/, '');
    const bold = line.font === 'bold' ? '<w:b/>' : '';
    const run = value
      ? `<w:r><w:rPr><w:rFonts w:ascii="${fontFamily}" w:hAnsi="${fontFamily}" w:eastAsia="${fontFamily}" w:cs="${fontFamily}"/><w:color w:val="${color}"/><w:sz w:val="${fontSize}"/><w:szCs w:val="${fontSize}"/><w:lang w:val="vi-VN"/>${bold}</w:rPr><w:t xml:space="preserve">${xmlEscape(value)}</w:t></w:r>`
      : '';
    return `<w:p><w:pPr><w:jc w:val="left"/><w:spacing w:before="0" w:after="0" w:line="${lineHeightTwips}" w:lineRule="exact"/></w:pPr>${run}</w:p>`;
  }).join('');
  const drawingName = xmlEscape(`Thông tin người ký ${signer.full_name || signer.user_id}`);
  const inset = Math.round(signerTextLayout.leftPaddingPx * PDF_POINTS_PER_CSS_PIXEL * 12700);
  return `<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${drawingId}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${x * 635}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${y * 635}</wp:posOffset></wp:positionV><wp:extent cx="${width * 635}" cy="${height * 635}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${drawingId}" name="${drawingName}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width * 635}" cy="${height * 635}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></wps:spPr><wps:txbx><w:txbxContent>${paragraphs}</w:txbxContent></wps:txbx><wps:bodyPr wrap="${bodyWrap}" lIns="${inset}" rIns="${inset}" tIns="0" bIns="0" anchor="t"/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
};

const stampDocx = async (source, signers, { includeImages = true } = {}) => {
  let zip;
  try {
    zip = await JSZip.loadAsync(source);
  } catch {
    throw invalidDocument('Không đọc được cấu trúc file DOCX BCĐX');
  }
  const documentFile = zip.file('word/document.xml');
  if (!documentFile) {
    throw Object.assign(new Error('File Word không có cấu trúc DOCX hợp lệ'), { statusCode: 400 });
  }
  let documentXml = await documentFile.async('string');
  const paragraphs = [...documentXml.matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)];
  if (paragraphs.length === 0) {
    throw Object.assign(new Error('Không tìm thấy nội dung trong file Word'), { statusCode: 400 });
  }
  const pageSize = documentXml.match(/<w:pgSz\b[^>]*>/)?.[0] || '';
  const pageWidth = Number(pageSize.match(/\bw:w="(\d+)"/)?.[1] || 11906);
  const pageHeight = Number(pageSize.match(/\bw:h="(\d+)"/)?.[1] || 16838);
  const maxPage = Math.max(1, ...signers.map((signer) => Number(signer.page) || 1));
  let relsXml = await zip.file('word/_rels/document.xml.rels')?.async('string');
  if (!relsXml) {
    relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  }
  let nextRelId = Math.max(0, ...[...relsXml.matchAll(/Id="rId(\d+)"/g)].map((match) => Number(match[1]))) + 1;
  let nextImageId = Math.max(0, ...[...documentXml.matchAll(/<wp:docPr[^>]*id="(\d+)"/g)].map((match) => Number(match[1]))) + 1;
  const additions = new Map();
  let contentTypesXml = await zip.file('[Content_Types].xml')?.async('string');
  const fonts = await loadSignerFontMetrics();

  for (const signer of signers) {
    const box = expandSignerBox(
      signer,
      signerBox(signer, signerTextLayout.minDocxBoxHeightRatio),
      pageWidth / 20,
      fonts
    );
    let imageMarkup = '';
    if (includeImages) {
      const signature = await readSignature(signer);
      const extension = signature.extension;
      const imagePath = `word/media/signature-${signer.id}.${extension}`;
      const relationshipId = `rId${nextRelId++}`;
      const imageId = nextImageId++;
      zip.file(imagePath, signature.bytes);
      relsXml = relsXml.replace(
        '</Relationships>',
        `<Relationship Id="${relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/signature-${signer.id}.${extension}"/></Relationships>`
      );
      if (contentTypesXml && !new RegExp(`<Default[^>]*Extension="${extension}"`, 'i').test(contentTypesXml)) {
        contentTypesXml = contentTypesXml.replace(
          '</Types>',
          `<Default Extension="${extension}" ContentType="${signature.contentType}"/></Types>`
        );
      }
      imageMarkup = imageDrawing({
        relationshipId,
        signer,
        box,
        imageId,
        pageWidth,
        pageHeight,
        imageWidth: signature.width,
        imageHeight: signature.height
      });
    }
    let paragraphIndex;
    const anchorText = signer.anchor_token ? (signer.anchor_token) : null;
    const boxText = `Ký: ${signer.full_name || ''}`;
    let anchorIdx = -1;
    if (anchorText || signer.page === null || signer.page === undefined) {
      for (let i = 0; i < paragraphs.length; i++) {
        if (paragraphs[i][0].includes(boxText) || (anchorText && paragraphs[i][0].includes(anchorText))) {
          anchorIdx = i;
          break;
        }
      }
    }
    if (anchorIdx >= 0) {
      paragraphIndex = anchorIdx;
    } else {
      const requestedPage = Math.max(1, Number(signer.page) || 1);
      const pageProgress = maxPage > 1 ? (requestedPage - 1) / (maxPage - 1) : 0;
      paragraphIndex = Math.min(paragraphs.length - 1, Math.round(pageProgress * (paragraphs.length - 1)));
      let renderedPage = 1;
      for (let index = 0; index < paragraphs.length; index++) {
        if (renderedPage >= requestedPage) {
          paragraphIndex = index;
          break;
        }
        const paragraph = paragraphs[index][0];
        const explicitBreaks = (paragraph.match(/<w:lastRenderedPageBreak\b|<w:br\b[^>]*w:type="page"/g) || []).length;
        renderedPage += explicitBreaks;
      }
    }
    const paragraph = paragraphs[paragraphIndex][0];
    const footerMarkup = textDrawing({
      signer,
      box,
      drawingId: nextImageId++,
      pageWidth,
      pageHeight
    });
    additions.set(paragraph, `${additions.get(paragraph) || ''}${imageMarkup}${footerMarkup}`);
  }

  for (const [paragraph, drawings] of additions) {
    documentXml = documentXml.replace(paragraph, paragraph.replace('</w:p>', `${drawings}</w:p>`));
  }
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', relsXml);
  if (contentTypesXml) zip.file('[Content_Types].xml', contentTypesXml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
};

const normalizedText = (value) => String(value || '')
  .normalize('NFC')
  .replace(/\s+/g, '')
  .toLocaleLowerCase('vi-VN');

const hasSignerDetails = (text, signer) => {
  const content = normalizedText(text);
  return [
    `Đã ký bởi: ${signer.full_name || ''}`,
    `Đã ký lúc: ${formatSignedTime(signer.signed_at) || 'Thời gian ký'}`
  ].every((value) => content.includes(normalizedText(value)));
};

const hasPdfSignatureBlock = async (source) => {
  let pdf;
  try {
    pdf = await PDFDocument.load(source);
  } catch {
    throw invalidDocument('Không thể kiểm tra file PDF đã tải lên');
  }
  return String(pdf.getKeywords() || '')
    .split(/\s+/)
    .includes(SIGNATURE_BLOCK_MARKER);
};

const hasDocxSignatureBlock = async (source) => {
  let zip;
  try {
    zip = await JSZip.loadAsync(source);
  } catch {
    throw invalidDocument('Không đọc được cấu trúc file DOCX BCĐX');
  }
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) throw invalidDocument('File Word không có cấu trúc DOCX hợp lệ');
  return /<wp:docPr\b[^>]*\bname="(?:Chữ ký|Thông tin người ký)\s/.test(documentXml);
};

const xmlUnescape = (value) => String(value || '')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&');

const findMissingDocxDetails = async (source, signers) => {
  let zip;
  try {
    zip = await JSZip.loadAsync(source);
  } catch {
    throw invalidDocument('Không đọc được cấu trúc file DOCX đã tải lên');
  }
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) throw invalidDocument('File Word không có cấu trúc DOCX hợp lệ');
  const text = [...documentXml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
    .map((match) => xmlUnescape(match[1]))
    .join(' ');
  return signers.filter((signer) => !hasSignerDetails(text, signer));
};

exports.stampRecoveryPdf = (source, signers, signatureImages) => stampPdf(source, signers, { signatureImages });
exports.readRecoveryImage = async (filePath) => readSignatureFile(filePath, 'ảnh thay thế phục hồi');
exports.hasRecoverySourceSignatures = hasDocxSignatureBlock;
exports._internals = { ...(exports._internals || {}), stampPdf };

exports.build = async ({ reportFileId, signedFileId, signers = [], initials = [] }) => {
  const fileId = signedFileId || reportFileId;
  const fileData = await fileService.getFilePath(fileId);
  if (!fileData) {
    throw Object.assign(new Error('Không tìm thấy file BCĐX'), { statusCode: 404 });
  }
  const source = await fs.promises.readFile(fileData.filePath);
  if (!signers.length && !initials.length) {
    return { ...fileData.file, bytes: source };
  }

  const extension = path.extname(fileData.file.original_name || '').toLowerCase();
  const isPdf = extension === '.pdf' || fileData.file.mime_type === 'application/pdf';
  const isDocx = extension === '.docx' || fileData.file.mime_type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (!isPdf && !isDocx) {
    throw Object.assign(new Error('Ký trực tiếp chỉ hỗ trợ file BCĐX định dạng PDF hoặc DOCX'), { statusCode: 400 });
  }
  if (initials.length && isDocx) {
    const converted = await require('./libreOfficeService').convertToPdf(source, '.docx');
    const bytes = await stampPdf(converted.pdfBuffer, signers, { initials });
    return {
      ...fileData.file,
      original_name: `${path.basename(fileData.file.original_name || 'BCDX.docx', path.extname(fileData.file.original_name || '.docx'))}.pdf`,
      mime_type: 'application/pdf',
      bytes
    };
  }

  let signersToStamp = signers;
  let includeImages = true;
  if (signedFileId) {
    includeImages = false;
    signersToStamp = isPdf
      ? (await hasPdfSignatureBlock(source) ? [] : signers)
      : await findMissingDocxDetails(source, signers);
  } else {
    const alreadyStamped = isPdf
      ? await hasPdfSignatureBlock(source)
      : await hasDocxSignatureBlock(source);
    // Cho phép tải xuất file BCĐX đã có sẵn chữ ký (đã stamped); nếu signer nào còn thiếu chi tiết thì bổ sung theo vị trí cấu hình.
    signersToStamp = isPdf
      ? (alreadyStamped ? [] : signers)
      : await findMissingDocxDetails(source, signers);
  }
  if (signersToStamp.length === 0 && !initials.length) {
    return { ...fileData.file, bytes: source };
  }

  let bytes;
  if (isPdf) bytes = await stampPdf(source, signersToStamp, { includeImages, initials });
  else bytes = await stampDocx(source, signersToStamp, { includeImages });
  return { ...fileData.file, bytes };
};
