const pool = require('../../../utils/db');
const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');
const mammoth = require('mammoth');
const documentFormula = require('./documentFormula');
const documentXmlService = require('./documentXmlService');
const fileService = require('../../../services/fileService');
const { SYSTEM_DATE_TOKENS, SYSTEM_OPTIONAL_TOKENS } = require('./documentSystemTokens');
const { getInputFields, compileDocx } = require('./documentRendering');

const parseJson = (v, fb) => {
  if (!v) return fb;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fb; }
};

const MODELS = ['TDT', 'NQ', 'LK', 'NQ_LK'];

const normalizePartsCfg = (cfg) => {
  if (Array.isArray(cfg.parts) && cfg.parts.length) {
    return cfg.parts.map((p) => {
      if (!p || typeof p !== 'object') return null;
      if (p.kind) return p;
      if (p.table) return { ...p, kind: 'table' };
      if (p.listId) return { ...p, kind: 'datalist' };
      return null;
    }).filter(Boolean);
  }
  if (cfg.source === 'field' && cfg.table) return [{ kind: 'table', table: cfg.table, columns: cfg.columns || {} }];
  if (cfg.source === 'datalist' && cfg.listId) return [{ kind: 'datalist', listId: cfg.listId, columns: cfg.columns || {} }];
  return [];
};

exports.listTemplates = async () => {
  const [rows] = await pool.query(
    `SELECT t.id, t.name, t.entity, t.model, t.file_id, t.mapping, t.status, t.is_default,
            t.created_at, t.updated_at, f.original_name AS file_name, f.mime_type AS file_mime
     FROM document_templates t LEFT JOIN files f ON f.id = t.file_id
     ORDER BY t.is_default DESC, t.id ASC`
  );
  return rows.map((r) => ({ ...r, mapping: parseJson(r.mapping, {}) }));
};

exports.getTemplate = async (id) => {
  const [rows] = await pool.query(
    `SELECT t.id, t.name, t.entity, t.model, t.file_id, t.mapping, t.status, t.is_default,
            t.created_at, t.updated_at, f.original_name AS file_name, f.mime_type AS file_mime
     FROM document_templates t LEFT JOIN files f ON f.id = t.file_id WHERE t.id = ?`,
    [id]
  );
  if (rows.length === 0) return null;
  return { ...rows[0], mapping: parseJson(rows[0].mapping, {}) };
};

const assertTemplateInput = (body, isCreate) => {
  const { name, entity, model, file_id, mapping, status, is_default } = body || {};
  if (isCreate && (!name || !String(name).trim())) {
    throw Object.assign(new Error('Thiếu tên template'), { statusCode: 400 });
  }
  if (model !== undefined && model !== null && model !== '' && !MODELS.includes(model)) {
    throw Object.assign(new Error('Model phải là TDT/NQ/LK/NQ_LK'), { statusCode: 400 });
  }
  if (status !== undefined && !['active', 'inactive'].includes(status)) {
    throw Object.assign(new Error('Trạng thái không hợp lệ'), { statusCode: 400 });
  }
  if (mapping !== undefined && mapping !== null && typeof mapping !== 'object') {
    throw Object.assign(new Error('Mapping phải là object'), { statusCode: 400 });
  }
  if (mapping) {
    getInputFields(mapping);
    documentFormula.scalarPlan(mapping);
  }
  return {
    name: name !== undefined ? String(name).trim() : undefined,
    entity: entity !== undefined ? (String(entity).trim() || 'station_proposals') : undefined,
    model: model === '' || model === undefined ? null : model,
    file_id: file_id === '' || file_id === undefined ? null : Number(file_id),
    mapping: mapping === undefined ? undefined : mapping,
    status,
    is_default: is_default === undefined ? undefined : (is_default ? 1 : 0),
  };
};

exports.createTemplate = async (body) => {
  const v = assertTemplateInput(body, true);
  if (v.file_id) await assertDocxFile(v.file_id);
  const [result] = await pool.query(
    'INSERT INTO document_templates (`name`, `entity`, `model`, `file_id`, `mapping`, `status`, `is_default`) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [v.name, v.entity || 'station_proposals', v.model, v.file_id, v.mapping ? JSON.stringify(v.mapping) : null, v.status || 'active', v.is_default ?? 0]
  );
  return exports.getTemplate(result.insertId);
};

exports.updateTemplate = async (id, body) => {
  const existing = await exports.getTemplate(id);
  if (!existing) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  const v = assertTemplateInput(body || {}, false);
  const sets = [];
  const params = [];
  const push = (col, val) => { if (val !== undefined) { sets.push(`\`${col}\` = ?`); params.push(val); } };
  push('name', v.name);
  if (body.entity !== undefined) push('entity', v.entity);
  if (body.model !== undefined) push('model', v.model);
  if (body.file_id !== undefined) {
    if (v.file_id) await assertDocxFile(v.file_id);
    push('file_id', v.file_id);
  }
  if (v.mapping !== undefined) { sets.push('`mapping` = ?'); params.push(v.mapping ? JSON.stringify(v.mapping) : null); }
  push('status', v.status);
  push('is_default', v.is_default);
  if (sets.length > 0) {
    await pool.query(`UPDATE document_templates SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  }
  return exports.getTemplate(id);
};

exports.deleteTemplate = async (id) => {
  const [result] = await pool.query('DELETE FROM document_templates WHERE id = ?', [id]);
  return result.affectedRows > 0;
};

async function assertDocxFile(fileId) {
  const [rows] = await pool.query('SELECT id, mime_type, original_name, status FROM files WHERE id = ?', [fileId]);
  if (rows.length === 0) throw Object.assign(new Error('Không tìm thấy file'), { statusCode: 400 });
  const f = rows[0];
  if (f.status !== 'active') throw Object.assign(new Error('File đã bị xóa'), { statusCode: 400 });
  const mime = String(f.mime_type || '').toLowerCase();
  const name = String(f.original_name || '').toLowerCase();
  const ok = mime.includes('wordprocessingml') || name.endsWith('.docx');
  if (!ok) throw Object.assign(new Error('File template phải là .docx'), { statusCode: 400 });
}

exports.listConstants = async () => {
  const [rows] = await pool.query('SELECT id, `key`, label, `value`, group_name, updated_at FROM document_constants ORDER BY group_name, id');
  return rows;
};

exports.updateConstants = async (items) => {
  if (!Array.isArray(items)) throw Object.assign(new Error('items phải là array'), { statusCode: 400 });
  for (const it of items) {
    if (!it || !it.key || !String(it.key).trim()) throw Object.assign(new Error('Mỗi hằng số cần key'), { statusCode: 400 });
    await pool.query(
      'INSERT INTO document_constants (`key`, label, `value`, group_name) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE label = VALUES(label), `value` = VALUES(`value`), group_name = VALUES(group_name)',
      [String(it.key).trim(), it.label ? String(it.label) : String(it.key).trim(), it.value !== undefined && it.value !== null ? String(it.value) : null, it.group_name ? String(it.group_name) : null]
    );
  }
  return exports.listConstants();
};

exports.deleteConstant = async (key) => {
  if (!key || !String(key).trim()) throw Object.assign(new Error('Thiếu key hằng số'), { statusCode: 400 });
  const [result] = await pool.query('DELETE FROM document_constants WHERE `key` = ?', [String(key).trim()]);
  return result.affectedRows > 0;
};

exports.listDatalists = async () => {
  const [rows] = await pool.query('SELECT id, `name`, columns_config FROM data_lists ORDER BY `name`');
  return rows.map((r) => ({ id: r.id, name: r.name, columns: parseJson(r.columns_config, []) }));
};

const textOf = (frag) => [...frag.matchAll(/<w:t(\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
  .map((m) => m[2]).join('').replace(/\s+/g, ' ').trim();

const TOKEN_STORY_RE = /^word\/(?:document|header\d+|footer\d+|footnotes|endnotes)\.xml$/;

async function readDocxXml(fileId) {
  const [rows] = await pool.query('SELECT storage_key, mime_type, original_name, status FROM files WHERE id = ?', [fileId]);
  if (rows.length === 0) throw Object.assign(new Error('Không tìm thấy file'), { statusCode: 400 });
  if (rows[0].status !== 'active') throw Object.assign(new Error('File đã bị xóa'), { statusCode: 400 });
  const filePath = fileService.getExistingStoragePath(rows[0].storage_key);
  if (!filePath) throw Object.assign(new Error('File vật lý không tồn tại'), { statusCode: 400 });
  const zip = new PizZip(fs.readFileSync(filePath));
  const entry = zip.file('word/document.xml');
  if (!entry) throw Object.assign(new Error('File docx không hợp lệ'), { statusCode: 400 });
  return { xml: entry.asText(), zip };
}

exports.readDocxXml = readDocxXml;

const extractTokens = (xml) => {
  const paras = xml.match(/<w:p(\s[^>]*)?>[\s\S]*?<\/w:p>/g) || [];
  const out = [];
  const seen = new Set();
  paras.forEach((p, i) => {
    const runs = [...p.matchAll(/<w:t(\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[2]);
    const t = runs.join('').replace(/\s+/g, ' ').trim();
    if (!t || !t.includes('{')) return;
    const toks = [...t.matchAll(/\{[#/]?[a-zA-Z0-9_.]+\}/g)].map((m) => m[0]);
    toks.forEach((tok) => {
      const key = `${i}:${tok}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        token: tok,
        kind: tok.startsWith('{#') ? 'loop_open' : (tok.startsWith('{/') ? 'loop_close' : 'scalar'),
        context: t.slice(0, 90),
        order: i,
        split: !runs.some((r) => r.includes(tok)),
      });
    });
  });
  return out;
};
exports.hasDocumentToken = (zip, name) => zip.file(TOKEN_STORY_RE)
  .some(entry => extractTokens(entry.asText()).some(item => item.token === `{${name}}`));

exports.listTokens = async (templateId) => {
  const tpl = await exports.getTemplate(templateId);
  if (!tpl) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  if (!tpl.file_id) throw Object.assign(new Error('Template chưa gắn file .docx'), { statusCode: 400 });
  const { zip } = await readDocxXml(tpl.file_id);
  const found = zip.file(TOKEN_STORY_RE).flatMap((entry) => (
    extractTokens(entry.asText()).map((item) => ({ ...item, part: entry.name }))
  ));
  return found.map((item) => {
    const name = item.token.slice(1, -1);
    return item.kind === 'scalar' && Object.hasOwn(SYSTEM_DATE_TOKENS, name)
      ? { ...item, system_label: SYSTEM_DATE_TOKENS[name] }
      : item.kind === 'scalar' && Object.hasOwn(SYSTEM_OPTIONAL_TOKENS, name)
        && !Object.hasOwn(tpl.mapping?.tokens || {}, name)
        ? { ...item, system_label: SYSTEM_OPTIONAL_TOKENS[name] }
      : item;
  });
};

exports.previewBlank = async (templateId) => {
  const tpl = await exports.getTemplate(templateId);
  if (!tpl) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  if (!tpl.file_id) throw Object.assign(new Error('Template chưa gắn file .docx'), { statusCode: 400 });
  const [rows] = await pool.query('SELECT storage_key, status FROM files WHERE id = ?', [tpl.file_id]);
  if (rows.length === 0 || rows[0].status !== 'active') throw Object.assign(new Error('File không khả dụng'), { statusCode: 400 });
  const filePath = fileService.getExistingStoragePath(rows[0].storage_key);
  if (!filePath) throw Object.assign(new Error('File vật lý không tồn tại'), { statusCode: 400 });
  const result = await mammoth.convertToHtml({ path: filePath });
  return { html: result.value, messages: result.messages || [] };
};

const getTableColumns = async (entity, tableKey) => {
  const [rows] = await pool.query(
    "SELECT source_config FROM field_definitions WHERE entity = ? AND `key` = ? AND type = 'table' AND status = 'active' LIMIT 1",
    [entity, tableKey]
  );
  if (rows.length === 0) return null;
  const sc = parseJson(rows[0].source_config, {});
  return (sc.columns || []).map((c) => c.key).filter(Boolean);
};

exports.validateMapping = async (templateId, mapping) => {
  const tpl = await exports.getTemplate(templateId);
  if (!tpl) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  const m = mapping || tpl.mapping || {};
  const errors = [];
  const tokens = (m.tokens && typeof m.tokens === 'object') ? m.tokens : {};
  const loops = (m.loops && typeof m.loops === 'object') ? m.loops : {};
  for (const [tok, src] of Object.entries(tokens)) {
    if (Object.hasOwn(SYSTEM_DATE_TOKENS, tok)) continue;
    if (!src || typeof src !== 'object' || !src.source) { errors.push(`Token "${tok}" chưa gán nguồn`); continue; }
    if (!['field', 'const', 'datalist', 'input', 'formula'].includes(src.source)) errors.push(`Token "${tok}" nguồn không hợp lệ`);
    if (src.source === 'datalist' && (!src.listId || !src.column)) errors.push(`Token "${tok}" thiếu listId/column`);
  }
  try {
    getInputFields(m);
    documentFormula.scalarPlan(m);
  } catch (cause) {
    if (!cause.statusCode) throw cause;
    errors.push(cause.message);
  }
  for (const [loopKey, cfg] of Object.entries(loops)) {
    if (!cfg || typeof cfg !== 'object') { errors.push(`Loop "${loopKey}" chưa cấu hình`); continue; }
    if (cfg.source === 'fixed') continue;
    const parts = normalizePartsCfg(cfg);
    if (!parts.length) {
      if (cfg.source === 'computed' && cfg.key === 'tdt_cost') {
        const cols = ['khoan_muc', 'so_luong', 'don_gia', 'thanh_tien'];
        (cfg.footers || []).forEach((f) => {
          const v = documentFormula.validate(f.formula, cols, null);
          if (!v.valid) errors.push(`Loop "${loopKey}" footer "${f.label || f.id}": ${v.error}`);
        });
        continue;
      }
      errors.push(`Loop "${loopKey}" chưa cấu hình nguồn`);
      continue;
    }
    const tokSet = new Set();
    for (const part of parts) {
      let realCols = [];
      let srcLabel;
      if (part.kind === 'datalist') {
        srcLabel = `danh mục #${part.listId}`;
        if (!part.listId) { errors.push(`Loop "${loopKey}" nhóm danh mục thiếu listId`); continue; }
        const [dl] = await pool.query('SELECT columns_config FROM data_lists WHERE id = ?', [part.listId]);
        if (dl.length === 0) { errors.push(`Loop "${loopKey}" không tìm thấy data list #${part.listId}`); continue; }
        realCols = (parseJson(dl[0].columns_config, []) || []).map((c) => c.key).filter(Boolean);
      } else {
        srcLabel = `bảng "${part.table}"`;
        if (!part.table) { errors.push(`Loop "${loopKey}" nhóm bảng thiếu table`); continue; }
        const cols = await getTableColumns(tpl.entity || 'station_proposals', part.table);
        if (!cols) { errors.push(`Loop "${loopKey}" không tìm thấy trường bảng "${part.table}"`); continue; }
        realCols = cols;
      }
      for (const [tokCol, srcCol] of Object.entries(part.columns || {})) {
        if (!srcCol) continue;
        tokSet.add(tokCol);
        if (!realCols.includes(srcCol)) errors.push(`Loop "${loopKey}" cột "${tokCol}" trỏ tới cột không tồn tại "${srcCol}" trong ${srcLabel}`);
      }
    }
    for (const [tok, src] of Object.entries(cfg.scalars || {})) {
      if (!src || typeof src !== 'object' || !src.source) { errors.push(`Loop "${loopKey}" ô "${tok}" chưa gán nguồn`); continue; }
      if (!['field', 'const', 'datalist'].includes(src.source)) errors.push(`Loop "${loopKey}" ô "${tok}" nguồn không hợp lệ`);
      if (src.source === 'datalist' && (!src.listId || !src.column)) errors.push(`Loop "${loopKey}" ô "${tok}" thiếu listId/column`);
      tokSet.add(tok);
    }
    for (const f of (cfg.footers || [])) {
      const v = documentFormula.validate(f.formula, [...tokSet], null);
      if (!v.valid) errors.push(`Loop "${loopKey}" footer "${f.label || f.id}": ${v.error}`);
    }
  }
  if (tpl.file_id) {
    try {
      const { zip } = await exports.readDocxXml(tpl.file_id);
      compileDocx(zip);
      const found = await exports.listTokens(templateId);
      const stories = new Map();
      found.forEach((item) => {
        const story = stories.get(item.part) || [];
        story.push(item);
        stories.set(item.part, story);
      });
      for (const story of stories.values()) {
        const opens = story.filter((t) => t.kind === 'loop_open').map((t) => t.token.replace(/[{}#/]/g, ''));
        const closes = story.filter((t) => t.kind === 'loop_close').map((t) => t.token.replace(/[{}#/]/g, ''));
        opens.forEach((o) => { if (!closes.includes(o)) errors.push(`Loop "{#${o}}" thiếu "{/${o}}"`); });
        closes.forEach((c) => { if (!opens.includes(c)) errors.push(`Loop "{/${c}}" thiếu "{#${c}}"`); });
      }
      found.filter((t) => t.split).forEach((t) => errors.push(`Token "${t.token}" bị split-run (nằm trên nhiều run)`));
      const boundNames = new Set([...Object.keys(tokens), ...Object.keys(SYSTEM_DATE_TOKENS), ...Object.keys(SYSTEM_OPTIONAL_TOKENS)]);
      for (const [loopKey, cfg] of Object.entries(loops)) {
        boundNames.add(loopKey);
        boundNames.add('stt');
        normalizePartsCfg(cfg).forEach((part) => { Object.keys((part && part.columns) || {}).forEach((c) => boundNames.add(c)); });
        Object.keys(cfg.scalars || {}).forEach((c) => boundNames.add(c));
        (cfg.footers || []).forEach((f) => {
          boundNames.add(`${loopKey}_f_${f.id}_value`);
          boundNames.add(`${loopKey}_f_${f.id}_label`);
        });
      }
      for (const t of found) {
        const name = t.token.replace(/[{}#/]/g, '');
        if (!boundNames.has(name)) errors.push(`Token "${t.token}" trong file chưa được bind`);
      }
    } catch (cause) {
      if (!cause.statusCode) throw cause;
      errors.push(cause.message);
    }
  }
  return { valid: errors.length === 0, errors };
};

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const saveBufferAsFile = async (buf, name) => {
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const relativePath = `general/${p(now.getDate())}-${p(now.getMonth() + 1)}-${now.getFullYear()}/${Date.now()}-${rand}.docx`;
  const dest = fileService.getStoragePath(relativePath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  const [result] = await pool.query(
    `INSERT INTO files (original_name, storage_key, mime_type, size, checksum, uploaded_by, submitter_ip, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [name, relativePath, DOCX_MIME, buf.length, null, null, null, 'active']
  );
  return result.insertId;
};

const writeDocxXml = async (sourceFileId, xml, name) => {
  const { zip } = await readDocxXml(sourceFileId);
  zip.file('word/document.xml', xml);
  const buf = zip.generate({ type: 'nodebuffer' });
  return saveBufferAsFile(buf, name || 'template.docx');
};

const snapshotVersion = async (tpl, label) => {
  if (!tpl || !tpl.file_id) return;
  await pool.query(
    'INSERT INTO document_template_versions (template_id, file_id, mapping, label) VALUES (?, ?, ?, ?)',
    [tpl.id, tpl.file_id, JSON.stringify(tpl.mapping || {}), label ? String(label).slice(0, 255) : null]
  );
};

const stripTokenFromMapping = (mapping, tokenName) => {
  const m = JSON.parse(JSON.stringify(mapping || {}));
  if (m.tokens) delete m.tokens[tokenName];
  Object.values(m.loops || {}).forEach((cfg) => {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.columns) delete cfg.columns[tokenName];
    if (cfg.scalars) delete cfg.scalars[tokenName];
    (cfg.parts || []).forEach((p) => { if (p && p.columns) delete p.columns[tokenName]; });
  });
  return m;
};

const readLayoutXml = async (templateId) => {
  const tpl = await exports.getTemplate(templateId);
  if (!tpl) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  if (!tpl.file_id) throw Object.assign(new Error('Template chưa gắn file .docx'), { statusCode: 400 });
  const { xml } = await readDocxXml(tpl.file_id);
  return { tpl, xml };
};

exports.getLayout = async (templateId) => {
  const { tree } = documentXmlService.extractTree((await readLayoutXml(templateId)).xml);
  return { tree };
};

exports.getLayoutPreview = async (templateId) => {
  const { tpl, xml } = await readLayoutXml(templateId);
  const { zip } = await readDocxXml(tpl.file_id);
  zip.file('word/document.xml', documentXmlService.injectAnchors(xml));
  return {
    buffer: zip.generate({ type: 'nodebuffer' }),
    filename: `layout-${tpl.id}.docx`,
    contentType: DOCX_MIME,
  };
};

const applyLayoutEdit = async (templateId, newXml, label, mappingPatch) => {
  const tpl = await exports.getTemplate(templateId);
  if (!tpl) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  if (!tpl.file_id) throw Object.assign(new Error('Template chưa gắn file .docx'), { statusCode: 400 });
  await snapshotVersion(tpl, label);
  const fileId = await writeDocxXml(tpl.file_id, newXml, `${tpl.name || 'template'}.docx`);
  await exports.updateTemplate(templateId, { file_id: fileId, mapping: mappingPatch ? mappingPatch(tpl.mapping) : tpl.mapping });
  return { template: await exports.getTemplate(templateId), layout: await exports.getLayout(templateId) };
};

exports.insertLayoutToken = async (templateId, nodeId, name) => {
  const { xml } = await readLayoutXml(templateId);
  const { xml: next, token } = documentXmlService.insertToken(xml, Number(nodeId), name);
  return applyLayoutEdit(templateId, next, `Chèn ${token}`);
};

exports.removeLayoutToken = async (templateId, nodeId, tokenName) => {
  const { xml } = await readLayoutXml(templateId);
  const next = documentXmlService.removeToken(xml, Number(nodeId), tokenName);
  return applyLayoutEdit(templateId, next, `Xóa {${tokenName}}`, (m) => stripTokenFromMapping(m, tokenName));
};

exports.alignLayout = async (templateId, nodeId, opts) => {
  const { xml } = await readLayoutXml(templateId);
  const next = documentXmlService.align(xml, Number(nodeId), opts || {});
  return applyLayoutEdit(templateId, next, 'Căn chỉnh đoạn');
};

exports.listLayoutVersions = async (templateId) => {
  const [rows] = await pool.query(
    `SELECT v.id, v.template_id, v.file_id, v.label, v.created_at, f.original_name AS file_name
     FROM document_template_versions v LEFT JOIN files f ON f.id = v.file_id
     WHERE v.template_id = ? ORDER BY v.id DESC LIMIT 50`,
    [templateId]
  );
  return rows;
};

exports.restoreLayoutVersion = async (templateId, versionId) => {
  const tpl = await exports.getTemplate(templateId);
  if (!tpl) throw Object.assign(new Error('Không tìm thấy template'), { statusCode: 404 });
  const [rows] = await pool.query('SELECT * FROM document_template_versions WHERE id = ? AND template_id = ?', [versionId, templateId]);
  if (rows.length === 0) throw Object.assign(new Error('Không tìm thấy phiên bản'), { statusCode: 404 });
  await snapshotVersion(tpl, 'Trước khi khôi phục');
  await exports.updateTemplate(templateId, { file_id: rows[0].file_id, mapping: parseJson(rows[0].mapping, {}) });
  return { template: await exports.getTemplate(templateId), layout: await exports.getLayout(templateId) };
};
