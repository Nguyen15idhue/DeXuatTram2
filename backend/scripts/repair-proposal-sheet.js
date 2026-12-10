require('dotenv').config();
const pool = require('../src/utils/db');
const service = require('../src/modules/proposals/services/proposalSheetSyncService');

const repair = async (sheets, config, connection, { apply = false, exclusive = false, authoritative = false } = {}) => {
  if (apply && (!exclusive || !authoritative)) {
    throw new Error('Cần xác nhận chỉ một worker ghi tab và DB hiện tại là nguồn chính thức trước khi phục hồi');
  }
  const fields = service.getExportFields(await service.getAllFieldDefinitions());
  const header = await sheets.spreadsheets.values.get({
    spreadsheetId: config.spreadsheetId, range: `'${config.tabName.replace(/'/g, "''")}'!1:1`
  });
  const expected = service.buildColumns(fields, config.tabName);
  if (!expected.every((column, index) => String(header.data.values?.[0]?.[index] ?? '').trim() === column.header)) {
    throw new Error('Header chưa khớp; công cụ phục hồi không tự thay đổi cấu trúc cột');
  }
  const inspection = await service.inspectSheet(sheets, config, fields);
  const [proposals] = await connection.query('SELECT id, ma_de_xuat_gen FROM station_proposals');
  const codes = new Map(proposals.map((row) => [String(row.id), String(row.ma_de_xuat_gen || '')]));
  const shiftedRows = new Set(inspection.shiftedBlocks.map((block) => block.row));
  const unknownRows = inspection.invalidRows.filter((row) => !shiftedRows.has(row));
  if (unknownRows.length) throw new Error(`Dòng ${unknownRows[0]} không có ID hợp lệ và chưa xác định được khối lệch; cần kiểm tra thủ công`);
  const tab = `'${config.tabName.replace(/'/g, "''")}'`;
  const ranges = [];
  let archivedOnly = 0;
  for (const block of inspection.shiftedBlocks) {
    const row = inspection.rows[block.row - 2];
    if (row.slice(0, block.start).some((value) => String(value ?? '').trim())) {
      throw new Error(`Khối lệch tại dòng ${block.row} có dữ liệu phía trước; cần kiểm tra thủ công`);
    }
    if (codes.has(block.id) && codes.get(block.id) !== block.code) {
      throw new Error(`ID đề xuất ${block.id} trong khối lệch không khớp mã trong DB; chưa được phép phục hồi tự động`);
    }
    if (!codes.has(block.id)) archivedOnly++;
    if (row.slice(block.start, block.start + inspection.width).some((value) => String(value ?? '').startsWith('='))) {
      throw new Error(`Khối lệch tại dòng ${block.row} chứa công thức; cần kiểm tra thủ công`);
    }
    ranges.push(`${tab}!${service.columnName(block.start + 1)}${block.row}:${service.columnName(block.start + inspection.width)}${block.row}`);
  }
  for (const duplicate of inspection.duplicateRows) {
    const row = inspection.rows[duplicate.row - 2];
    const first = inspection.rows[duplicate.firstRow - 2];
    if (String(row[2] || '') !== String(first[2] || '')
        || !codes.has(duplicate.id) || codes.get(duplicate.id) !== String(row[2] || '')) {
      throw new Error(`ID trùng ${duplicate.id} có mã không khớp DB; cần kiểm tra thủ công`);
    }
    if (row.slice(0, inspection.width).some((value) => String(value ?? '').startsWith('='))) {
      throw new Error(`Dòng trùng ${duplicate.row} chứa công thức; cần kiểm tra thủ công`);
    }
    ranges.push(`${tab}!A${duplicate.row}:${service.columnName(inspection.width)}${duplicate.row}`);
  }
  const summary = {
    tab: config.tabName, managedColumns: inspection.width,
    canonicalIds: inspection.rowById.size, localProposalCount: proposals.length,
    shiftedBlocks: inspection.shiftedBlocks.length, duplicateRows: inspection.duplicateRows.length,
    archivedOnlyBlocks: archivedOnly, rangesToClear: ranges,
    applied: false
  };
  if (!apply || !ranges.length) return summary;
  const backup = await sheets.spreadsheets.sheets.copyTo({
    spreadsheetId: config.spreadsheetId, sheetId: inspection.sheet.sheetId,
    requestBody: { destinationSpreadsheetId: config.spreadsheetId }
  });
  if (!Number.isInteger(backup.data.sheetId)) throw new Error('Không xác nhận được bản sao lưu Sheet; chưa xóa dữ liệu');
  const backupTitle = `${config.tabName}_backup_${Date.now()}`;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: config.spreadsheetId,
    requestBody: { requests: [{ updateSheetProperties: {
      properties: { sheetId: backup.data.sheetId, title: backupTitle }, fields: 'title'
    } }] }
  });
  for (let offset = 0; offset < ranges.length; offset += 100) {
    await sheets.spreadsheets.values.batchClear({
      spreadsheetId: config.spreadsheetId, requestBody: { ranges: ranges.slice(offset, offset + 100) }
    });
  }
  const verified = await service.inspectSheet(sheets, config, fields);
  if (verified.shiftedBlocks.length || verified.duplicateRows.length || verified.invalidRows.length) {
    throw new Error(`Phục hồi chưa hoàn tất; kiểm tra tab và bản sao lưu ${backupTitle} trước khi thử lại`);
  }
  return { ...summary, applied: true, backupTitle };
};

const main = async () => {
  const args = process.argv.slice(2);
  const allowed = new Set(['--apply', '--confirm-exclusive-writer', '--confirm-db-authoritative']);
  const target = args.find((arg) => arg.startsWith('--tab='))?.slice(6);
  if (args.some((arg) => !allowed.has(arg) && !arg.startsWith('--tab='))) throw new Error('Tham số phục hồi không hợp lệ');
  const config = service.getConfig();
  if (!config.configured) throw new Error(config.message);
  if (!target || target !== config.tabName) throw new Error('Phải chỉ định --tab khớp chính xác tab trong môi trường backend');
  const connection = await pool.getConnection();
  let locked = false;
  try {
    const [locks] = await connection.query('SELECT GET_LOCK(?, 0) AS acquired', [service.LOCK_NAME]);
    locked = Number(locks[0]?.acquired) === 1;
    if (!locked) throw new Error('Worker đang ghi Sheet; thử lại khi lượt ghi kết thúc');
    const sheets = await service.createSheetsClient(config);
    console.log(JSON.stringify(await repair(sheets, config, connection, {
      apply: args.includes('--apply'), exclusive: args.includes('--confirm-exclusive-writer'),
      authoritative: args.includes('--confirm-db-authoritative')
    }), null, 2));
  } finally {
    try { if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [service.LOCK_NAME]); }
    finally { connection.release(); }
  }
};

exports.repair = repair;
if (require.main === module) {
  main().catch((error) => { console.error(`[ProposalSheetRepair] ${error.message}`); process.exitCode = 1; })
    .finally(() => pool.end());
}
