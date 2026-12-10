// backend/src/services/libreOfficeService.js
// Chuyển file Word (.doc/.docx) sang PDF bằng LibreOffice headless,
// giữ sát kích thước/cấu hình Word, margin ô table khoảng 4px và giữ đúng cỡ dấu chấm đầu dòng.
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { PDFDocument } = require("pdf-lib");
const { promisify } = require("util");
const crypto = require("crypto");
const PizZip = require("pizzip");
const { DOMParser, XMLSerializer } = require("@xmldom/xmldom");

const TIMEOUT_MS = 60000;
const CONVERSION_VERSION = "writer-pdf-v7";
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const TABLE_CELL_MARGIN_DXA = 60;
const XML_CONTENT_FILES =
  /^word\/(?:document|styles|numbering|header\d+|footer\d+)\.xml$/;

const BULLET_CIRCLE_CHAR = "\u25CF"; // Ký tự ●
const BULLET_CIRCLE_SCALE = 0.65; // Bù trừ độ lớn glyph ● của DejaVu Sans so với Word

const runFile = promisify(execFile);
const fontHashes = new Map();
let conversionTail = Promise.resolve();

// Ưu tiên font có cùng kích thước ký tự (metric-compatible) với font Microsoft Word
const METRIC_COMPATIBLE_FONTS = {
  "Times New Roman": ["Times New Roman", "Liberation Serif", "DejaVu Serif"],
  TimesNewRoman: ["Times New Roman", "Liberation Serif", "DejaVu Serif"],
  Times_New_Roman: ["Times New Roman", "Liberation Serif", "DejaVu Serif"],
  Arial: ["Arial", "Liberation Sans", "DejaVu Sans"],
  Helvetica: ["Arial", "Liberation Sans", "DejaVu Sans"],
  Calibri: ["Calibri", "Carlito", "Liberation Sans", "DejaVu Sans"],
  "Calibri Light": ["Calibri Light", "Carlito", "Liberation Sans"],
  Cambria: ["Cambria", "Caladea", "Liberation Serif", "DejaVu Serif"],
  Consolas: ["Consolas", "Liberation Mono", "DejaVu Sans Mono"],
  "Courier New": ["Courier New", "Liberation Mono", "DejaVu Sans Mono"],
  Verdana: ["Verdana", "DejaVu Sans", "Liberation Sans"],
  Tahoma: ["Tahoma", "DejaVu Sans", "Liberation Sans"],
  Symbol: ["Symbol", "OpenSymbol", "DejaVu Sans"],
};

const getConversionSignature = async () => {
  const [office, fonts] = await Promise.all([
    runFile("soffice", ["--version"], {
      timeout: TIMEOUT_MS,
      windowsHide: true,
    }),
    runFile("fc-list", ["--format", "%{file}|%{family}|%{style}\n"], {
      timeout: TIMEOUT_MS,
      windowsHide: true,
    }),
  ]);

  const fontEntries = fonts.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .sort()
    .map((entry) => {
      const filename = entry.split("|")[0];
      try {
        const stat = fs.statSync(filename);
        let cached = fontHashes.get(filename);
        if (
          !cached ||
          cached.size !== stat.size ||
          cached.mtimeMs !== stat.mtimeMs
        ) {
          cached = {
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            hash: crypto
              .createHash("sha256")
              .update(fs.readFileSync(filename))
              .digest("hex"),
          };
          fontHashes.set(filename, cached);
        }
        return `${entry}|${cached.hash}`;
      } catch {
        return `${entry}|missing`;
      }
    });

  return crypto
    .createHash("sha256")
    .update(
      [CONVERSION_VERSION, office.stdout.trim(), ...fontEntries].join("\n"),
    )
    .digest("hex");
};

const querySystemFont = async (family) => {
  const match = await runFile(
    "fc-match",
    ["--format", "%{family}", "--", family],
    {
      timeout: TIMEOUT_MS,
      windowsHide: true,
    },
  );
  const families = match.stdout
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const exact = families.some((v) => v.toLowerCase() === family.toLowerCase());
  return { exact, matched: families[0] || match.stdout.trim() };
};

const resolveBestFont = async (family) => {
  const candidates = METRIC_COMPATIBLE_FONTS[family] || [
    "Carlito",
    "Liberation Sans",
    "DejaVu Sans",
  ];
  for (const candidate of candidates) {
    const res = await querySystemFont(candidate);
    if (res.exact) return candidate;
  }
  const fallback = await querySystemFont(family);
  return fallback.matched || "DejaVu Sans";
};

const checkAndResolveFonts = async (zip) => {
  const families = new Set();

  for (const name of Object.keys(zip.files).filter((n) =>
    XML_CONTENT_FILES.test(n),
  )) {
    const doc = new DOMParser().parseFromString(
      zip.file(name).asText(),
      "application/xml",
    );
    const nodes = doc.getElementsByTagNameNS(W_NS, "rFonts");
    for (let i = 0; i < nodes.length; i += 1) {
      for (const attr of ["ascii", "hAnsi", "eastAsia", "cs"]) {
        const val = nodes[i].getAttribute(`w:${attr}`);
        if (val) families.add(val);
      }
    }
  }

  const themeEntry = zip.file("word/theme/theme1.xml");
  if (themeEntry) {
    const themeDoc = new DOMParser().parseFromString(
      themeEntry.asText(),
      "application/xml",
    );
    const latinNodes = themeDoc.getElementsByTagNameNS(A_NS, "latin");
    for (let i = 0; i < latinNodes.length; i += 1) {
      const typeface = latinNodes[i].getAttribute("typeface");
      if (typeface && !typeface.startsWith("+")) families.add(typeface);
    }
  }

  const fontWarnings = [];
  const replacements = new Map();

  for (const family of families) {
    const { exact, matched } = await querySystemFont(family);
    if (!exact) {
      const targetFont = await resolveBestFont(family);
      replacements.set(family, targetFont);
      console.warn(
        `[Word preview] Missing font "${family}"; substituted with "${targetFont}" (system default: "${matched}").`,
      );
      fontWarnings.push(
        `Thiếu font "${family}", dùng "${targetFont}"; phân trang có thể khác Word.`,
      );
    }
  }

  return { fontWarnings, replacements };
};

const replaceFontsInZip = (zip, replacements) => {
  if (!replacements.size) return;

  for (const name of Object.keys(zip.files).filter((n) =>
    XML_CONTENT_FILES.test(n),
  )) {
    const doc = new DOMParser().parseFromString(
      zip.file(name).asText(),
      "application/xml",
    );
    const nodes = doc.getElementsByTagNameNS(W_NS, "rFonts");
    let changed = false;

    for (let i = 0; i < nodes.length; i += 1) {
      for (const attr of ["ascii", "hAnsi", "eastAsia", "cs"]) {
        const current = nodes[i].getAttribute(`w:${attr}`);
        if (current && replacements.has(current)) {
          nodes[i].setAttribute(`w:${attr}`, replacements.get(current));
          changed = true;
        }
      }
    }

    if (changed) {
      zip.file(name, new XMLSerializer().serializeToString(doc));
    }
  }

  const themeEntry = zip.file("word/theme/theme1.xml");
  if (themeEntry) {
    const themeDoc = new DOMParser().parseFromString(
      themeEntry.asText(),
      "application/xml",
    );
    const latinNodes = themeDoc.getElementsByTagNameNS(A_NS, "latin");
    let themeChanged = false;

    for (let i = 0; i < latinNodes.length; i += 1) {
      const typeface = latinNodes[i].getAttribute("typeface");
      if (typeface && replacements.has(typeface)) {
        latinNodes[i].setAttribute("typeface", replacements.get(typeface));
        themeChanged = true;
      }
    }

    if (themeChanged) {
      zip.file(
        "word/theme/theme1.xml",
        new XMLSerializer().serializeToString(themeDoc),
      );
    }
  }
};

const getDirectChild = (parent, localName) => {
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (
      node.nodeType === 1 &&
      node.localName === localName &&
      node.namespaceURI === W_NS
    ) {
      return node;
    }
  }
  return null;
};

const getDirectChildren = (parent, localName) => {
  const list = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (
      node.nodeType === 1 &&
      node.localName === localName &&
      node.namespaceURI === W_NS
    ) {
      list.push(node);
    }
  }
  return list;
};

const ensureDirectChild = (doc, parent, localName) => {
  let child = getDirectChild(parent, localName);
  if (!child) {
    child = doc.createElementNS(W_NS, `w:${localName}`);
    parent.appendChild(child);
  }
  return child;
};

const readHalfPtFromRPr = (rPrEl) => {
  if (!rPrEl) return null;
  const szEl = getDirectChild(rPrEl, "sz") || getDirectChild(rPrEl, "szCs");
  if (!szEl) return null;
  const val = parseInt(szEl.getAttribute("w:val") || "0", 10);
  return val > 0 ? val : null;
};

const setHalfPtOnRPr = (doc, rPrEl, halfPt) => {
  const valStr = String(Math.max(10, Math.round(halfPt)));
  const szEl = ensureDirectChild(doc, rPrEl, "sz");
  szEl.setAttribute("w:val", valStr);
  const szCsEl = ensureDirectChild(doc, rPrEl, "szCs");
  szCsEl.setAttribute("w:val", valStr);
};

// Đọc cỡ chữ gốc từ styles.xml để tính đúng tỷ lệ thu nhỏ cho ● khi run không khai báo w:sz riêng
const buildStyleFontSizeInfo = (zip) => {
  let defaultHalfPt = 24; // 12pt fallback
  const rawStyles = new Map();

  const stylesEntry = zip.file("word/styles.xml");
  if (!stylesEntry) {
    return { defaultHalfPt, resolvedStyles: new Map() };
  }

  const doc = new DOMParser().parseFromString(
    stylesEntry.asText(),
    "application/xml",
  );
  const docDefaults = getDirectChild(doc.documentElement, "docDefaults");
  if (docDefaults) {
    const rPrDefault = getDirectChild(docDefaults, "rPrDefault");
    const rPr = rPrDefault ? getDirectChild(rPrDefault, "rPr") : null;
    const baseSz = readHalfPtFromRPr(rPr);
    if (baseSz) defaultHalfPt = baseSz;
  }

  const styles = getDirectChildren(doc.documentElement, "style");
  for (const style of styles) {
    if (style.getAttribute("w:type") !== "paragraph") continue;
    const styleId = style.getAttribute("w:styleId");
    if (!styleId) continue;

    const rPr = getDirectChild(style, "rPr");
    const sz = readHalfPtFromRPr(rPr);
    const basedOnEl = getDirectChild(style, "basedOn");
    const basedOn = basedOnEl ? basedOnEl.getAttribute("w:val") : null;

    rawStyles.set(styleId, { sz, basedOn });

    if (style.getAttribute("w:default") === "1" && sz) {
      defaultHalfPt = sz;
    }
  }

  const resolvedStyles = new Map();
  const resolveStyle = (styleId, visited = new Set()) => {
    if (!styleId || visited.has(styleId)) return defaultHalfPt;
    if (resolvedStyles.has(styleId)) return resolvedStyles.get(styleId);
    visited.add(styleId);

    const info = rawStyles.get(styleId);
    const result = info
      ? info.sz || resolveStyle(info.basedOn, visited)
      : defaultHalfPt;
    resolvedStyles.set(styleId, result);
    return result;
  };

  for (const styleId of rawStyles.keys()) {
    resolveStyle(styleId);
  }

  return { defaultHalfPt, resolvedStyles };
};

const getEffectiveRunHalfPt = (pEl, rEl, styleInfo) => {
  const runSz = readHalfPtFromRPr(getDirectChild(rEl, "rPr"));
  if (runSz) return runSz;

  const pPr = pEl ? getDirectChild(pEl, "pPr") : null;
  if (pPr) {
    const pRunSz = readHalfPtFromRPr(getDirectChild(pPr, "rPr"));
    if (pRunSz) return pRunSz;

    const pStyleEl = getDirectChild(pPr, "pStyle");
    const styleId = pStyleEl ? pStyleEl.getAttribute("w:val") : null;
    if (styleId && styleInfo.resolvedStyles.has(styleId)) {
      return styleInfo.resolvedStyles.get(styleId);
    }
  }

  return styleInfo.defaultHalfPt;
};

// Tách ký tự ● (U+25CF) ra run riêng và thu nhỏ cỡ chữ ~65% để khớp tỷ lệ hiển thị trong Word
const splitRunForCircleBullets = (doc, pEl, rEl, styleInfo) => {
  const textNodes = getDirectChildren(rEl, "t");
  const hasCircleBullet = textNodes.some((t) =>
    (t.textContent || "").includes(BULLET_CIRCLE_CHAR),
  );
  if (!hasCircleBullet) return false;

  const effectiveHalfPt = getEffectiveRunHalfPt(pEl, rEl, styleInfo);
  const scaledHalfPt = Math.max(
    10,
    Math.round(effectiveHalfPt * BULLET_CIRCLE_SCALE),
  );
  const origRPr = getDirectChild(rEl, "rPr");
  const parent = rEl.parentNode;

  const createClonedRun = (isBullet) => {
    const newRun = doc.createElementNS(W_NS, "w:r");
    if (origRPr) {
      newRun.appendChild(origRPr.cloneNode(true));
    }
    if (isBullet) {
      const rPr = ensureDirectChild(doc, newRun, "rPr");
      setHalfPtOnRPr(doc, rPr, scaledHalfPt);
    }
    return newRun;
  };

  const childNodes = Array.from(rEl.childNodes);
  for (const child of childNodes) {
    if (
      child.nodeType === 1 &&
      child.localName === "rPr" &&
      child.namespaceURI === W_NS
    ) {
      continue;
    }

    if (
      child.nodeType === 1 &&
      child.localName === "t" &&
      child.namespaceURI === W_NS
    ) {
      const rawText = child.textContent || "";
      const segments = rawText
        .split(/(\u25CF)/g)
        .filter((seg) => seg.length > 0);

      for (const seg of segments) {
        const isBullet = seg === BULLET_CIRCLE_CHAR;
        const newRun = createClonedRun(isBullet);
        const newT = doc.createElementNS(W_NS, "w:t");
        if (/^\s|\s$/.test(seg)) {
          newT.setAttribute("xml:space", "preserve");
        }
        newT.textContent = seg;
        newRun.appendChild(newT);
        parent.insertBefore(newRun, rEl);
      }
    } else if (child.nodeType === 1) {
      const newRun = createClonedRun(false);
      newRun.appendChild(child.cloneNode(true));
      parent.insertBefore(newRun, rEl);
    }
  }

  parent.removeChild(rEl);
  return true;
};

const normalizeBulletSizesInZip = (zip, styleInfo) => {
  // 1. Điều chỉnh cỡ dấu chấm ● trong danh sách tự động (word/numbering.xml)
  const numberingEntry = zip.file("word/numbering.xml");
  if (numberingEntry) {
    const numDoc = new DOMParser().parseFromString(
      numberingEntry.asText(),
      "application/xml",
    );
    const levels = numDoc.getElementsByTagNameNS(W_NS, "lvl");
    let numModified = false;

    for (let i = 0; i < levels.length; i += 1) {
      const lvl = levels[i];
      const numFmt = getDirectChild(lvl, "numFmt");
      const lvlText = getDirectChild(lvl, "lvlText");
      const fmtVal = numFmt ? numFmt.getAttribute("w:val") : "";
      const textVal = lvlText ? lvlText.getAttribute("w:val") || "" : "";

      if (fmtVal === "bullet" && textVal.includes(BULLET_CIRCLE_CHAR)) {
        const rPr = ensureDirectChild(numDoc, lvl, "rPr");
        const currentSz = readHalfPtFromRPr(rPr) || styleInfo.defaultHalfPt;
        setHalfPtOnRPr(numDoc, rPr, currentSz * BULLET_CIRCLE_SCALE);
        numModified = true;
      }
    }

    if (numModified) {
      zip.file(
        "word/numbering.xml",
        new XMLSerializer().serializeToString(numDoc),
      );
    }
  }

  // 2. Điều chỉnh ký tự ● gõ/dán trực tiếp trong document.xml, header*.xml, footer*.xml
  const textXmlFiles = /^word\/(?:document|header\d+|footer\d+)\.xml$/;
  for (const name of Object.keys(zip.files).filter((n) =>
    textXmlFiles.test(n),
  )) {
    const xmlStr = zip.file(name).asText();
    if (!xmlStr.includes(BULLET_CIRCLE_CHAR)) continue;

    const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
    const runs = Array.from(doc.getElementsByTagNameNS(W_NS, "r"));
    let modified = false;

    for (const rEl of runs) {
      const pEl =
        rEl.parentNode && rEl.parentNode.localName === "p"
          ? rEl.parentNode
          : null;
      if (splitRunForCircleBullets(doc, pEl, rEl, styleInfo)) {
        modified = true;
      }
    }

    if (modified) {
      zip.file(name, new XMLSerializer().serializeToString(doc));
    }
  }
};

const setTableCellMargins = (doc, marginContainerEl) => {
  while (marginContainerEl.firstChild) {
    marginContainerEl.removeChild(marginContainerEl.firstChild);
  }
  for (const side of ["top", "left", "bottom", "right"]) {
    const sideEl = doc.createElementNS(W_NS, `w:${side}`);
    sideEl.setAttribute("w:w", String(TABLE_CELL_MARGIN_DXA));
    sideEl.setAttribute("w:type", "dxa");
    marginContainerEl.appendChild(sideEl);
  }
};

const normalizeTableElement = (doc, tblEl) => {
  const tblPr = ensureDirectChild(doc, tblEl, "tblPr");

  const tblGrid = getDirectChild(tblEl, "tblGrid");
  if (tblGrid && getDirectChildren(tblGrid, "gridCol").length > 0) {
    const tblLayout = ensureDirectChild(doc, tblPr, "tblLayout");
    tblLayout.setAttribute("w:type", "fixed");
  }

  const rows = getDirectChildren(tblEl, "tr");
  const tblDescription = getDirectChild(tblPr, "tblDescription");
  if (tblDescription?.getAttribute("w:val") === "tmt-proposal-signature-anchor") {
    return;
  }

  const tblCellMar = ensureDirectChild(doc, tblPr, "tblCellMar");
  setTableCellMargins(doc, tblCellMar);

  for (const tr of rows) {
    const cells = getDirectChildren(tr, "tc");
    for (const tc of cells) {
      const tcPr = getDirectChild(tc, "tcPr");
      if (tcPr) {
        const tcMar = getDirectChild(tcPr, "tcMar");
        if (tcMar) {
          setTableCellMargins(doc, tcMar);
        }
      }
    }
  }
};

const normalizeTablesInZip = (zip) => {
  let hasTable = false;

  for (const name of Object.keys(zip.files).filter((n) =>
    XML_CONTENT_FILES.test(n),
  )) {
    if (name === "word/numbering.xml") continue;

    const doc = new DOMParser().parseFromString(
      zip.file(name).asText(),
      "application/xml",
    );
    let modified = false;

    if (name === "word/styles.xml") {
      const tblPrList = doc.getElementsByTagNameNS(W_NS, "tblPr");
      for (let i = 0; i < tblPrList.length; i += 1) {
        const tblCellMar = ensureDirectChild(doc, tblPrList[i], "tblCellMar");
        setTableCellMargins(doc, tblCellMar);
        modified = true;
      }
    } else {
      const tables = doc.getElementsByTagNameNS(W_NS, "tbl");
      if (tables.length > 0) {
        hasTable = true;
        for (let i = tables.length - 1; i >= 0; i -= 1) {
          normalizeTableElement(doc, tables[i]);
        }
        modified = true;
      }
    }

    if (modified) {
      zip.file(name, new XMLSerializer().serializeToString(doc));
    }
  }

  return hasTable;
};

const injectCompatSettings = (zip, hasTable) => {
  const settingsEntry = zip.file("word/settings.xml");
  const doc = settingsEntry
    ? new DOMParser().parseFromString(settingsEntry.asText(), "application/xml")
    : new DOMParser().parseFromString(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}"/>`,
        "application/xml",
      );

  const root = doc.documentElement;
  const compat = ensureDirectChild(doc, root, "compat");

  const existingSettings = getDirectChildren(compat, "compatSetting");
  const hasCompatMode = existingSettings.some(
    (el) => el.getAttribute("w:name") === "compatibilityMode",
  );
  if (!hasCompatMode) {
    const modeEl = doc.createElementNS(W_NS, "w:compatSetting");
    modeEl.setAttribute("w:name", "compatibilityMode");
    modeEl.setAttribute("w:uri", "http://schemas.microsoft.com/office/word");
    modeEl.setAttribute("w:val", "15");
    compat.appendChild(modeEl);
  }

  const flags = hasTable
    ? [
        "doNotExpandShiftReturn",
        "doNotUseHTMLParagraphAutoSpacing",
        "adjustLineHeightInTable",
        "doNotWrapTextWithPunct",
        "useWord2010TableStyleRules",
        "doNotAutofitConstrainedTables",
      ]
    : ["doNotExpandShiftReturn", "doNotUseHTMLParagraphAutoSpacing"];

  for (const flag of flags) {
    ensureDirectChild(doc, compat, flag);
  }

  zip.file("word/settings.xml", new XMLSerializer().serializeToString(doc));
};

const normalizeDocumentTables = (inputBuffer) => {
  let zip;
  try {
    zip = new PizZip(inputBuffer);
  } catch {
    return inputBuffer;
  }
  normalizeTablesInZip(zip);
  try {
    return zip.generate({ type: "nodebuffer" });
  } catch {
    return inputBuffer;
  }
};

const preprocessDocx = async (inputBuffer) => {
  let zip;
  try {
    zip = new PizZip(inputBuffer);
  } catch {
    return { bufferToWrite: inputBuffer, fontWarnings: [] };
  }

  const styleInfo = buildStyleFontSizeInfo(zip);
  const { fontWarnings, replacements } = await checkAndResolveFonts(zip);
  const hasTable = normalizeTablesInZip(zip);
  normalizeBulletSizesInZip(zip, styleInfo);
  injectCompatSettings(zip, hasTable);
  replaceFontsInZip(zip, replacements);

  try {
    return {
      bufferToWrite: zip.generate({ type: "nodebuffer" }),
      fontWarnings,
    };
  } catch {
    return { bufferToWrite: inputBuffer, fontWarnings };
  }
};

const performConversion = async (inputBuffer, inputExt = ".docx") => {
  const ext = inputExt.toLowerCase().startsWith(".")
    ? inputExt.toLowerCase()
    : `.${inputExt.toLowerCase()}`;
  if (![".doc", ".docx"].includes(ext)) {
    throw new Error("Chỉ chuyển đổi Word DOC/DOCX sang PDF");
  }
  if (
    !Buffer.isBuffer(inputBuffer) ||
    !inputBuffer.length ||
    inputBuffer.length > 20 * 1024 * 1024
  ) {
    throw new Error("File Word phải có nội dung và không vượt quá 20 MB");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lo-"));
  const inPath = path.join(tmpDir, `input${ext}`);
  const outPath = path.join(tmpDir, "input.pdf");

  try {
    let bufferToWrite = inputBuffer;
    let fontWarnings = [];

    if (ext === ".docx") {
      const processed = await preprocessDocx(inputBuffer);
      bufferToWrite = processed.bufferToWrite;
      fontWarnings = processed.fontWarnings;
    }

    fs.writeFileSync(inPath, bufferToWrite);

    let conversionError = null;
    let convertedOk = false;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const profileUrl = pathToFileURL(
          path.join(tmpDir, `profile-${attempt}`),
        ).href;
        await runFile(
          "soffice",
          [
            `-env:UserInstallation=${profileUrl}`,
            "--headless",
            "--convert-to",
            "pdf:writer_pdf_Export",
            "--outdir",
            tmpDir,
            inPath,
          ],
          { timeout: TIMEOUT_MS, windowsHide: true },
        );
        convertedOk = true;
        break;
      } catch (err) {
        conversionError = err;
      }
    }

    if (!convertedOk) throw conversionError;
    if (!fs.existsSync(outPath)) {
      throw new Error("LibreOffice không tạo được file PDF");
    }

    const pdfBuffer = fs.readFileSync(outPath);
    if (
      pdfBuffer.length > 20 * 1024 * 1024 ||
      pdfBuffer.subarray(0, 5).toString() !== "%PDF-"
    ) {
      throw new Error("File PDF chuyển đổi không hợp lệ hoặc vượt quá 20 MB");
    }

    const pdf = await PDFDocument.load(pdfBuffer);
    if (pdf.getPageCount() < 1) {
      throw new Error("File PDF chuyển đổi không có trang");
    }

    return { pdfBuffer, fontWarnings };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

const convertToPdf = (inputBuffer, inputExt) => {
  const result = conversionTail.then(() =>
    performConversion(inputBuffer, inputExt),
  );
  conversionTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
};

module.exports = {
  convertToPdf,
  getConversionSignature,
  normalizeDocumentTables,
  preprocessDocx,
};
