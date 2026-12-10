const { test, expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const ExcelJS = require('../backend/node_modules/exceljs');
const JSZip = require('../backend/node_modules/jszip');
const pdfParse = require('../backend/node_modules/pdf-parse');

const base = process.env.E2E_BASE_URL || 'http://localhost:5173';
const enabled = process.env.RUN_LOCAL_SESSION_ACCEPTANCE === '1';
test.use({ trace: 'off', screenshot: 'off', video: 'off' });
const runId = randomBytes(10).toString('hex');
const accounts = ['CTV', 'CTV'].map((role, index) => ({
  role, email: `session-acceptance-${runId}-${index}@example.test`,
  password: randomBytes(20).toString('hex'),
}));

function inBackend(script, input) {
  return JSON.parse(execFileSync('docker', ['exec', '-i', 'station-backend', 'node', '-e', script], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 60000,
  }));
}

async function login(page, account) {
  const origin = new URL(base).origin;
  await page.context().route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  );
  await page.goto(`${base}/login`);
  await page.getByPlaceholder('email@example.com hoặc 0912345678').fill(account.email);
  await page.locator('input[autocomplete="current-password"]').fill(account.password);
  const responseReady = page.waitForResponse(response =>
    response.url().endsWith('/api/auth/session/login') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const response = await responseReady;
  expect(response.status()).toBe(200);
  const credential = (await response.json()).data;
  await expect(page).toHaveURL(/\/map$/);
  return credential;
}

test.describe('additional Docker session acceptance', () => {
  test.describe.configure({ mode: 'serial', timeout: 120000 });
  test.skip(!enabled, 'Explicit opt-in required; creates and removes synthetic local accounts/files.');

  test.beforeAll(() => {
    const url = new URL(base);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/') {
      throw new Error('Acceptance requires a loopback origin without a path.');
    }
    const created = inBackend(`
      const fs=require('node:fs'), pool=require('../backend/src/utils/db'), bcrypt=require('bcryptjs');
      (async()=>{
        const {origin,accounts}=JSON.parse(fs.readFileSync(0,'utf8'));
        if(process.env.AUTH_SESSION_ENABLED!=='true' || process.env.AUTH_SESSION_ORIGIN!==origin)
          throw new Error('Docker session mode/origin does not match the test.');
        const connection=await pool.getConnection();
        try {
          await connection.beginTransaction();
          const created=[];
          for(const account of accounts) {
            if(!/^session-acceptance-[a-f0-9]{20}-[0-1]@example\\.test$/.test(account.email))
              throw new Error('Invalid fixture email.');
            const [result]=await connection.query(
              "INSERT INTO users(full_name,email,password,role,status,custom_data) VALUES(?,?,?,?,'ACTIVE',JSON_OBJECT())",
              ['Local acceptance fixture',account.email,await bcrypt.hash(account.password,10),account.role]);
            created.push({id:result.insertId,email:account.email});
          }
          await connection.commit();
          process.stdout.write(JSON.stringify(created));
        } catch(error) { await connection.rollback(); throw error; }
        finally {connection.release();await pool.end();}
      })().catch(()=>{console.error('Could not create acceptance fixtures.');process.exitCode=1;});
    `, { origin: url.origin, accounts });
    for (const account of accounts) account.id = created.find(row => row.email === account.email).id;
  });

  test.afterAll(() => {
    const fixtures = accounts.filter(account => account.id).map(({ id, email }) => ({ id, email }));
    if (!fixtures.length) return;
    const cleaned = inBackend(`
      const fs=require('node:fs'), path=require('node:path'), pool=require('../backend/src/utils/db');
      (async()=>{
        const fixtures=JSON.parse(fs.readFileSync(0,'utf8')), ids=fixtures.map(row=>row.id);
        const [users]=await pool.query('SELECT id,email FROM users WHERE id IN (?)',[ids]);
        if(users.length!==fixtures.length || users.some(user=>!fixtures.some(row=>row.id===user.id && row.email===user.email)))
          throw new Error('Fixture identity changed; refusing cleanup.');
        const [files]=await pool.query('SELECT id,storage_key FROM files WHERE uploaded_by IN (?)',[ids]);
        for(const file of files) {
          const root=path.resolve('storage/uploads'), target=path.resolve(root,file.storage_key);
          if(!target.startsWith(root+path.sep)) throw new Error('Invalid fixture file path.');
          await require('../backend/src/services/fileService').deleteFile(file.id);
          if(fs.existsSync(target)) throw new Error('Fixture file was not removed.');
          await pool.query('DELETE FROM files WHERE id=? AND uploaded_by IN (?)',[file.id,ids]);
        }
        for(const row of fixtures) {
          await pool.query('DELETE FROM auth_sessions WHERE user_id=?',[row.id]);
          const [result]=await pool.query('DELETE FROM users WHERE id=? AND email=?',[row.id,row.email]);
          if(result.affectedRows!==1) throw new Error('Fixture cleanup conflict.');
        }
        process.stdout.write(JSON.stringify({users:fixtures.length,files:files.length}));
      })().catch(()=>{console.error('Acceptance cleanup failed; inspect only this run fixture IDs.');process.exitCode=1;})
        .finally(()=>pool.end());
    `, fixtures);
    expect(cleaned.users).toBe(2);
  });

  test('real DOCX/XLSX upload, UI preview, byte-exact API download and ownership', async ({ browser }) => {
    const owner = await browser.newContext();
    const other = await browser.newContext();
    try {
      const page = await owner.newPage();
      const credential = await login(page, accounts[0]);
      const marker = `SESSION_ACCEPTANCE_${runId}`;
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Fixture').addRow([marker, 12345]);
      const word = new JSZip();
      word.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      word.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      word.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${marker}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`);
      const fixtures = [
        { name: 'fixture.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await workbook.xlsx.writeBuffer()) },
        { name: 'fixture.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await word.generateAsync({ type: 'nodebuffer' }) },
      ];
      const requests = [];
      page.on('request', request => {
        if (new URL(request.url()).pathname.startsWith('/api/files/')) requests.push(request);
      });
      for (const fixture of fixtures) {
        const upload = await owner.request.post(`${base}/api/files/upload`, {
          headers: { Authorization: `Bearer ${credential.accessToken}` }, multipart: { file: fixture },
        });
        expect(upload.status()).toBe(201);
        fixture.id = (await upload.json()).data.id;
        await page.goto(`${base}/xem-tep/${fixture.id}`);
        if (fixture.name.endsWith('.xlsx')) {
          await expect(page.getByRole('cell', { name: marker, exact: true })).toBeVisible();
        } else {
          await expect(page.getByText('Trang 1 / 1', { exact: true })).toBeVisible({ timeout: 60000 });
          await expect(page.locator('[data-pdf-page="1"] canvas')).toBeVisible();
          const preview = await owner.request.get(`${base}/api/files/${fixture.id}/preview`, {
            headers: { Authorization: `Bearer ${credential.accessToken}` },
          });
          expect(preview.status()).toBe(200);
          expect((await pdfParse(await preview.body())).text).toContain(marker);
        }
        const download = await owner.request.get(`${base}/api/files/${fixture.id}/download`, {
          headers: { Authorization: `Bearer ${credential.accessToken}` },
        });
        expect(download.status()).toBe(200);
        expect(download.headers()['content-disposition']).toContain(fixture.name);
        expect((await download.body()).equals(fixture.buffer)).toBe(true);
      }
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every(request =>
        !new URL(request.url()).searchParams.has('token') &&
        request.headers().authorization?.startsWith('Bearer ')
      )).toBe(true);
      expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
      const deniedPage = await other.newPage();
      const otherCredential = await login(deniedPage, accounts[1]);
      for (const fixture of fixtures) {
        await deniedPage.goto(`${base}/xem-tep/${fixture.id}`);
        await expect(deniedPage.getByRole('alert')).toContainText('Không có quyền');
        await expect(deniedPage.locator('canvas, table')).toHaveCount(0);
        for (const action of ['download', 'preview']) {
          const denied = await other.request.get(`${base}/api/files/${fixture.id}/${action}`, {
            headers: { Authorization: `Bearer ${otherCredential.accessToken}` },
          });
          expect(denied.status()).toBe(403);
        }
      }
    } finally { await owner.close(); await other.close(); }
  });

  test('real profile password change revokes another tab and old access', async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const credential = await login(page, accounts[1]);
      const second = await context.newPage();
      await second.goto(`${base}/profile`);
      await page.goto(`${base}/profile`);
      await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
      await page.getByPlaceholder('Nhập mật khẩu hiện tại').fill(accounts[1].password);
      const newPassword = randomBytes(20).toString('hex');
      await page.getByPlaceholder('Ít nhất 6 ký tự').fill(newPassword);
      await page.getByPlaceholder('Nhập lại mật khẩu mới').fill(newPassword);
      await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
      await expect(page).toHaveURL(/\/login$/);
      await expect(second).toHaveURL(/\/login$/);
      const oldAccess = await context.request.get(`${base}/api/auth/me`, {
        headers: { Authorization: `Bearer ${credential.accessToken}` },
      });
      expect(oldAccess.status()).toBe(401);
      accounts[1].password = newPassword;
      await login(page, accounts[1]);
      await expect(page.getByRole('button', { name: 'Đăng xuất', exact: true })).toBeVisible();
    } finally { await context.close(); }
  });
});
