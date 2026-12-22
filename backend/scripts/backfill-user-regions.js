require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pool = require('../src/utils/db');

// Backfill users.custom_data.vung_mien (Bac/Trung/Nam) — 4 buoc (thu tu quan trong):
//   1. Map tu backup reorg (backend/scripts/user-region-map.json — 48 user o 3 phong mien cu)
//   2. User con dang o phong "Trung tam KD mien X" (du lieu chua reorg het) -> region theo ten phong
//   3. Fallback: user CTV/NPP/SALES thieu mien co de xuat -> mien da so (>= 2/3 so de xuat)
//   4. Ke thua cay cap tren CHOT CUOI (lap den on dinh) — phai chay sau buoc 3 de con cua
//      user duoc gan bo mien da so cung duoc ke thua trong 1 lan chay (chay lai = 0 thay doi)
//   5. Bao danh sach user ACTIVE con thieu mien (gán tay qua form user / popup)
// Chi ghi khi custom_data dang thieu mien (idempotent — chay lai 0 thay doi).
// DRY-RUN mac dinh; chay `node scripts/backfill-user-regions.js --apply` de ghi.

const MAP_FILE = path.join(__dirname, 'user-region-map.json');
const OLD_DEPT_REGIONS = [
  ['Trung tâm KD miền Bắc', 'Bắc'],
  ['Trung tâm KD miền Trung', 'Trung'],
  ['Trung tâm KD miền Nam', 'Nam']
];
const MAJORITY_ROLES = ['CTV', 'NPP', 'SALES'];
const MAJORITY_MIN_RATIO = 2 / 3;

const regionExpr = (alias = '') => `JSON_UNQUOTE(JSON_EXTRACT(${alias ? `${alias}.` : ''}custom_data, '$.vung_mien'))`;
const NO_REGION = (alias = '') => {
  const expr = regionExpr(alias);
  return `(${expr} IS NULL OR ${expr} IN ('', 'null'))`;
};

const hasRegion = (value) => value != null && value !== '' && value !== 'null';

async function main() {
  const apply = process.argv.includes('--apply');
  const changes = []; // { id, region, source }
  const sourceOf = new Map();

  const [userRows] = await pool.query(
    `SELECT id, parent_id, role, status, full_name,
            ${regionExpr()} AS region, JSON_UNQUOTE(JSON_EXTRACT(custom_data, '$.department')) AS department
       FROM users`
  );
  const users = new Map(userRows.map((row) => [Number(row.id), row]));
  const regionOf = (id) => {
    const row = users.get(Number(id));
    return row && hasRegion(row.region) ? row.region : null;
  };
  const fill = (id, region, source) => {
    const row = users.get(Number(id));
    if (!row || hasRegion(row.region) || !hasRegion(region)) return false;
    row.region = region;
    changes.push({ id: Number(id), region, source });
    sourceOf.set(Number(id), source);
    return true;
  };

  // Buoc 1 — map tu backup
  let map = {};
  try {
    map = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
  } catch (error) {
    console.error(`[backfill-user-regions] khong doc duoc ${MAP_FILE}: ${error.message}`);
    process.exit(1);
  }
  let mapHit = 0;
  let mapMissing = 0;
  for (const [id, region] of Object.entries(map)) {
    if (!users.has(Number(id))) { mapMissing += 1; continue; }
    if (fill(id, region, 'backup')) mapHit += 1;
  }
  console.log(`[1] map backup: ${mapHit} user duoc gian, ${mapMissing} id khong con trong DB`);

  // Buoc 2 — user con o phong mien cu
  let deptFill = 0;
  for (const [dept, region] of OLD_DEPT_REGIONS) {
    for (const row of userRows) {
      if (row.department === dept && fill(row.id, region, 'department')) deptFill += 1;
    }
  }
  console.log(`[2] phong mien cu: ${deptFill} user duoc gian theo ten phong`);

  // Buoc 3 — mien da so cac de xuat da tao (CTV/NPP/SALES)
  const [proposalCounts] = await pool.query(
    `SELECT user_id, ${regionExpr()} AS region, COUNT(*) AS total
       FROM station_proposals
      WHERE user_id IS NOT NULL
      GROUP BY user_id, region`
  );
  const byUser = new Map();
  for (const row of proposalCounts) {
    if (!hasRegion(row.region)) continue;
    const key = Number(row.user_id);
    if (!byUser.has(key)) byUser.set(key, { total: 0, regions: new Map() });
    const entry = byUser.get(key);
    entry.total += Number(row.total);
    entry.regions.set(row.region, (entry.regions.get(row.region) || 0) + Number(row.total));
  }
  let majorityFill = 0;
  for (const [id, entry] of byUser) {
    const row = users.get(id);
    if (!row || hasRegion(row.region) || !MAJORITY_ROLES.includes(row.role) || !entry.total) continue;
    const [topRegion, topCount] = [...entry.regions.entries()].sort((a, b) => b[1] - a[1])[0];
    if (topCount / entry.total >= MAJORITY_MIN_RATIO && fill(id, topRegion, 'proposals')) majorityFill += 1;
  }
  console.log(`[3] mien da so de xuat (>=2/3): ${majorityFill} user duoc gian`);

  // Buoc 4 — ke thua cay cap tren (chot cuoi — lap den on dinh)
  let inheritFill = 0;
  for (let round = 0; round < 20; round += 1) {
    let roundFill = 0;
    for (const row of userRows) {
      if (hasRegion(row.region) || !row.parent_id) continue;
      const parentRegion = regionOf(row.parent_id);
      if (parentRegion && fill(row.id, parentRegion, 'parent')) roundFill += 1;
    }
    inheritFill += roundFill;
    if (!roundFill) break;
  }
  console.log(`[4] ke thua cap tren: ${inheritFill} user duoc gian`);

  // Buoc 5 — bao user ACTIVE con thieu mien
  const stillMissing = userRows.filter((row) => row.status === 'ACTIVE' && !hasRegion(regionOf(row.id)));
  console.log(`[5] user ACTIVE con thieu mien: ${stillMissing.length}`);
  for (const row of stillMissing) {
    console.log(`    - id=${row.id} | ${row.full_name || ''} | ${row.role} | ${row.department || '(khong phong)'}`);
  }

  console.log(`Tong thay doi duoc tinh: ${changes.length} user`);
  if (!apply) {
    console.log('[DRY-RUN] khong ghi DB. Chay lai voi --apply de ghi.');
    await pool.end();
    process.exit(0);
  }

  let written = 0;
  for (const change of changes) {
    const [res] = await pool.query(
      `UPDATE users SET custom_data = JSON_SET(COALESCE(custom_data, JSON_OBJECT()), '$.vung_mien', ?)
        WHERE id = ? AND ${NO_REGION()}`,
      [change.region, change.id]
    );
    if (res.affectedRows) {
      written += 1;
      console.log(`    ghi id=${change.id} -> ${change.region} (${change.source})`);
    }
  }
  console.log(`[apply] da ghi ${written}/${changes.length} user`);
  await pool.end();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
