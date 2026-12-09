const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

const image = 'mysql:8.0.44-debian';
const suffix = randomBytes(8).toString('hex');
const name = `auth-session-test-${suffix}`;
const database = `auth_session_test_${suffix}`;
const password = randomBytes(32).toString('hex');
let interrupted = false;
process.on('SIGINT', () => { interrupted = true; });
process.on('SIGTERM', () => { interrupted = true; });

function docker(args, input) {
  const result = spawnSync('docker', args, { encoding: 'utf8', input });
  if (result.error) throw new Error(`Không thể chạy Docker: ${result.error.message}`);
  if (result.status !== 0) {
    const message = (result.stderr || '').trim().replaceAll(password, '[redacted]');
    throw new Error(`Docker ${args[0]} thất bại: ${message}`);
  }
  return result.stdout.trim();
}

async function waitForDatabase(port) {
  let lastError;
  for (let attempt = 0; attempt < 90; attempt++) {
    if (interrupted) throw new Error('Kiểm thử đã bị hủy');
    try {
      const connection = await mysql.createConnection({
        host: '127.0.0.1', port, user: 'root', password, database, connectTimeout: 1000,
      });
      await connection.end();
      return;
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  throw new Error(`MySQL thử nghiệm chưa sẵn sàng: ${lastError?.message}`);
}

async function main() {
  let containerId;
  try {
    docker(['image', 'inspect', image]);
    containerId = docker([
      'run', '--detach', '--rm', '--pull=never', '--name', name,
      '--tmpfs', '/var/lib/mysql', '--publish', '127.0.0.1::3306',
      '--env', `MYSQL_ROOT_PASSWORD=${password}`, '--env', 'MYSQL_ROOT_HOST=%',
      '--env', `MYSQL_DATABASE=${database}`, image,
    ]);
    if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error('Docker trả về container ID không hợp lệ');
    const binding = docker(['port', containerId, '3306/tcp']);
    const match = /^127\.0\.0\.1:(\d+)$/.exec(binding);
    if (!match) throw new Error('Không xác định được cổng MySQL thử nghiệm');
    const port = Number(match[1]);
    await waitForDatabase(port);
    if (interrupted) throw new Error('Kiểm thử đã bị hủy');
    const result = spawnSync(process.execPath, [
      '--test', path.join(__dirname, '..', 'tests', 'refreshSessions.integration.test.js'),
    ], {
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        HOME: process.env.HOME,
        DB_HOST: '127.0.0.1',
        DB_PORT: String(port),
        DB_USER: 'root',
        DB_PASSWORD: password,
        DB_NAME: database,
        RUN_AUTH_SESSION_INTEGRATION_TESTS: '1',
        RUN_AUTH_MEDIA_BROWSER_TEST: process.env.RUN_AUTH_MEDIA_BROWSER_TEST,
        RUN_AUTH_SESSION_BROWSER_TEST: process.env.RUN_AUTH_SESSION_BROWSER_TEST,
        RUN_PASSWORD_RECOVERY_BROWSER_TEST: process.env.RUN_PASSWORD_RECOVERY_BROWSER_TEST,
      },
    });
    if (result.error) throw new Error(`Không thể chạy kiểm thử: ${result.error.message}`);
    if (interrupted) throw new Error('Kiểm thử đã bị hủy');
    if (result.status !== 0) throw new Error(`Kiểm thử thất bại (exit ${result.status}, signal ${result.signal || 'none'})`);
    const policyMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '269-auth-password-policy.sql'), 'utf8');
    const mysqlArgs = ['exec', '-i', containerId, 'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -u root --default-character-set=utf8mb4 "$MYSQL_DATABASE"'];
    docker(mysqlArgs, policyMigration);
    docker(mysqlArgs, policyMigration);
    const challengeMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '270-auth-password-change-challenges.sql'), 'utf8');
    docker(mysqlArgs, challengeMigration);
    docker(mysqlArgs, challengeMigration);
    const otpMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '271-email-otp-and-browser-trust.sql'), 'utf8');
    docker(mysqlArgs, otpMigration);
    docker(mysqlArgs, otpMigration);
    const recoveryMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '272-password-recovery.sql'), 'utf8');
    docker(mysqlArgs, recoveryMigration);
    docker(mysqlArgs, recoveryMigration);
    const abuseMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '273-auth-abuse-protection.sql'), 'utf8');
    docker(mysqlArgs, abuseMigration);
    docker(mysqlArgs, abuseMigration);
    const auditMigration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '274-security-alert-reviews.sql'), 'utf8');
    docker(mysqlArgs, auditMigration);
    docker(mysqlArgs, auditMigration);
    console.log('[AuthSessionTest] Migrations 269–274 chạy lặp thành công bằng MySQL CLI.');
  } finally {
    if (containerId && /^[a-f0-9]{64}$/.test(containerId)) docker(['stop', '--time', '5', containerId]);
  }
}

main().catch(error => {
  console.error(`[AuthSessionTest] ${error.message}`);
  process.exitCode = 1;
});
