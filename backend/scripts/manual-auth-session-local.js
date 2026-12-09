const { spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const root = path.resolve(__dirname, '../..');
const suffix = randomBytes(8).toString('hex');
const database = `auth_session_test_${suffix}`;
const databasePassword = randomBytes(32).toString('hex');
const accountPassword = randomBytes(12).toString('hex');
const accessSecret = randomBytes(32).toString('hex');
const jwtSecret = randomBytes(32).toString('hex');
const secrets = [databasePassword, accountPassword, accessSecret, jwtSecret];
const baseEnv = Object.fromEntries(
  ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE'].filter(key => process.env[key]).map(key => [key, process.env[key]])
);
let containerId;
let directory;
const children = [];
let stopping = false;
let cleanupPromise;

function docker(args, input) {
  const result = spawnSync('docker', args, { encoding: 'utf8', input, maxBuffer: 128 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    let message = result.error?.message || result.stderr || `exit ${result.status}`;
    for (const secret of secrets) message = message.replaceAll(secret, '[redacted]');
    throw new Error(`Docker ${args[0]}: ${message.trim()}`);
  }
  return result.stdout.trim();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForDatabase(port) {
  let lastError;
  for (let i = 0; i < 90; i++) {
    if (stopping) throw new Error('Đã hủy khởi động');
    try {
      return await mysql.createConnection({
        host: '127.0.0.1', port, user: 'root', password: databasePassword, database, connectTimeout: 1000,
      });
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`MySQL thử nghiệm chưa sẵn sàng: ${lastError?.message}`);
}

async function waitForHttp(url, child) {
  for (let i = 0; i < 90; i++) {
    if (stopping || child.exitCode !== null || child.signalCode !== null) throw new Error(`Tiến trình không khởi động được: ${url}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      // The service may still be starting.
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`Không kết nối được ${url}`);
}

function launch(args, options) {
  const child = spawn(process.execPath, args, { ...options, stdio: 'inherit' });
  children.push(child);
  child.once('error', error => console.error(`[LocalSession] ${error.message}`));
  child.once('exit', (code, signal) => {
    if (!stopping) {
      console.error(`[LocalSession] Tiến trình dừng bất ngờ (${code ?? signal}).`);
      cleanup().finally(() => { process.exitCode = 1; });
    }
  });
  return child;
}

function cleanup() {
  if (cleanupPromise) return cleanupPromise;
  stopping = true;
  cleanupPromise = (async () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(children.map(child => child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise(resolve => child.once('exit', resolve))));
    if (containerId) {
      try { docker(['stop', '--time', '5', containerId]); } catch (error) { console.error(error.message); }
    }
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  })();
  return cleanupPromise;
}

function ensureRunning() {
  if (stopping) throw new Error('Đã hủy khởi động');
}

async function main() {
  docker(['image', 'inspect', 'mysql:8.0.44-debian']);
  const schema = docker(['exec', 'station-mysql', 'sh', '-c',
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -u root --no-data --skip-triggers --skip-lock-tables --single-transaction --no-tablespaces --set-gtid-purged=OFF station_management']);
  containerId = docker([
    'run', '--detach', '--rm', '--pull=never', '--name', `auth-manual-${suffix}`,
    '--tmpfs', '/var/lib/mysql', '--publish', '127.0.0.1::3306',
    '--env', `MYSQL_ROOT_PASSWORD=${databasePassword}`, '--env', 'MYSQL_ROOT_HOST=%',
    '--env', `MYSQL_DATABASE=${database}`, 'mysql:8.0.44-debian',
  ]);
  if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error('Docker trả về container ID không hợp lệ');
  const match = /^127\.0\.0\.1:(\d+)$/.exec(docker(['port', containerId, '3306/tcp']));
  if (!match) throw new Error('Không xác định được cổng MySQL thử nghiệm');
  const dbPort = Number(match[1]);
  const connection = await waitForDatabase(dbPort);
  await connection.end();
  ensureRunning();
  const mysqlArgs = ['exec', '-i', containerId, 'sh', '-c',
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -u root --default-character-set=utf8mb4 "$MYSQL_DATABASE"'];
  docker(mysqlArgs, schema);
  for (const name of ['268-auth-sessions.sql', '269-auth-password-policy.sql', '270-auth-password-change-challenges.sql']) {
    docker(mysqlArgs, fs.readFileSync(path.join(root, 'database', name), 'utf8'));
  }
  const db = await mysql.createConnection({ host: '127.0.0.1', port: dbPort, user: 'root', password: databasePassword, database });
  try {
    await db.execute(
      'INSERT INTO users (full_name, email, phone, password, role, status) VALUES (?, ?, ?, ?, ?, ?)',
      ['Tài khoản thử nghiệm', 'session-test@example.test', '', await bcrypt.hash(accountPassword, 10), 'SUPER_ADMIN', 'ACTIVE']
    );
    await db.query('UPDATE auth_security_policy SET password_policy_enabled_at = UTC_TIMESTAMP(3) WHERE id = 1');
  } finally {
    await db.end();
  }
  ensureRunning();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tmt-session-manual-'));
  for (const name of ['src', 'assets', 'templates']) {
    fs.cpSync(path.join(root, 'backend', name), path.join(directory, name), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'backend', 'node_modules'), path.join(directory, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(directory, 'storage', 'uploads'), { recursive: true });
  const envDirectory = path.join(directory, 'empty-env');
  fs.mkdirSync(envDirectory);
  const backendPort = await freePort();
  const frontendPort = await freePort();
  ensureRunning();
  const origin = `http://127.0.0.1:${frontendPort}`;
  const backend = launch([path.join(directory, 'src', 'app.js')], {
    cwd: directory,
    env: {
      ...baseEnv, NODE_ENV: 'development', TZ: 'Asia/Ho_Chi_Minh', PORT: String(backendPort),
      DB_HOST: '127.0.0.1', DB_PORT: String(dbPort), DB_USER: 'root', DB_PASSWORD: databasePassword, DB_NAME: database,
      JWT_SECRET: jwtSecret, ACCESS_TOKEN_SECRET: accessSecret, AUTH_SESSION_LOCAL_TEST: 'true',
      AUTH_SESSION_TEST_ORIGIN: origin, CORS_ORIGINS: origin, ASSISTANT_ENABLED: 'false',
    },
  });
  await waitForHttp(`http://127.0.0.1:${backendPort}/api/test`, backend);
  ensureRunning();
  const frontend = launch([
    path.join(root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
    '--host', '127.0.0.1', '--port', String(frontendPort), '--strictPort',
  ], {
    cwd: path.join(root, 'frontend'),
    env: {
      ...baseEnv, SESSION_LOCAL_PROXY_TARGET: `http://127.0.0.1:${backendPort}`,
      SESSION_LOCAL_ENV_DIR: envDirectory, VITE_API_URL: '/api', VITE_LOCAL_SESSION_TEST: 'true',
      VITE_LOCAL_SESSION_MANUAL: 'true',
    },
  });
  await waitForHttp(`${origin}/login`, frontend);
  ensureRunning();
  console.log('\n=== PHIÊN THỬ CÔ LẬP — CHỈ DỮ LIỆU GIẢ ===');
  console.log(`Địa chỉ: ${origin}/login`);
  console.log('Tài khoản: session-test@example.test');
  console.log(`Mật khẩu thử: ${accountPassword}`);
  console.log('Dùng profile trình duyệt riêng. Không nhập dữ liệu thật. Ctrl+C để dừng và xóa dữ liệu thử.\n');
  if (process.platform === 'win32') console.log(`Nếu chạy nền trên Windows, dừng bằng PowerShell: Stop-Process -Id ${frontend.pid}\n`);
}

process.on('SIGINT', () => { cleanup().catch(console.error); });
process.on('SIGTERM', () => { cleanup().catch(console.error); });
main().catch(async error => {
  console.error(`[LocalSession] ${error.message}`);
  await cleanup();
  process.exitCode = 1;
});
