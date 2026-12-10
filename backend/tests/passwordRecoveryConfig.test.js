const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getPasswordRecoveryConfig } = require('../src/modules/identity/credentials/passwordRecoveryConfig');
const { normalizeIdentifier } = require('../src/modules/identity/credentials/passwordRecoveryService');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dotenv = require('dotenv');

test('recovery is opt-in and requires isolated key, ordinary sessions and SMTP', () => {
  assert.equal(getPasswordRecoveryConfig({}), null);
  const env = {
    AUTH_PASSWORD_RECOVERY_ENABLED: 'true', AUTH_SESSION_ENABLED: 'true',
    PASSWORD_RECOVERY_HMAC_SECRET: 'a'.repeat(64), ACCESS_TOKEN_SECRET: 'b'.repeat(64),
    JWT_SECRET: 'c'.repeat(64), OTP_HMAC_SECRET: 'd'.repeat(64),
    MAIL_ENABLED: 'true', SMTP_USER: 'sender@example.test', SMTP_PASSWORD: 'fixture',
  };
  assert.equal(getPasswordRecoveryConfig(env).secret, env.PASSWORD_RECOVERY_HMAC_SECRET);
  for (const changes of [
    { AUTH_SESSION_ENABLED: 'false' }, { AUTH_SESSION_LOCAL_TEST: 'true' },
    { MAIL_ENABLED: 'false' }, { PASSWORD_RECOVERY_HMAC_SECRET: 'short' },
    { PASSWORD_RECOVERY_HMAC_SECRET: env.ACCESS_TOKEN_SECRET },
    { PASSWORD_RECOVERY_HMAC_SECRET: env.OTP_HMAC_SECRET },
  ]) assert.throws(() => getPasswordRecoveryConfig({ ...env, ...changes }));
  assert.throws(() => getPasswordRecoveryConfig({ AUTH_PASSWORD_RECOVERY_ENABLED: 'yes' }));
});

test('identifier normalization shares phone buckets and rejects malformed input', () => {
  for (const input of ['0912345678', '84912345678', '+84 912 345 678']) {
    assert.equal(normalizeIdentifier(input).value, '0912345678');
    assert.equal(normalizeIdentifier(input).email, false);
  }
  assert.deepEqual(normalizeIdentifier(' User@Example.Test '), { value: 'user@example.test', email: true });
  for (const input of ['', 'bad', '123', null, 'a@b', '1'.repeat(321)]) assert.throws(() => normalizeIdentifier(input));
});

test('local configurator enables recovery without rotating existing keys or changing OTP and refuses unsafe input', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-config-'));
  try {
    for (const relative of ['scripts/configure-session-local.js', 'src/modules/identity/credentials/passwordRecoveryConfig.js', 'src/integrations/mail/smtp.js']) {
      const target = path.join(directory, 'backend', relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.resolve(__dirname, '..', relative), target);
    }
    const filename = path.join(directory, '.env');
    const original = [
      'JWT_SECRET=' + 'a'.repeat(64), 'ACCESS_TOKEN_SECRET=' + 'b'.repeat(64),
      'OTP_HMAC_SECRET=' + 'c'.repeat(64), 'AUTH_EMAIL_OTP_ENABLED=true',
      'AUTH_BROWSER_TRUST_ENABLED=true', 'MAIL_ENABLED=true',
      'SMTP_USER=sender@example.test', 'SMTP_PASSWORD=fixture', 'DB_NAME=fixture',
    ].join('\n');
    fs.writeFileSync(filename, original);
    const run = (origin = 'http://localhost:5173') => spawnSync(process.execPath, [
      path.join(directory, 'backend', 'scripts', 'configure-session-local.js'),
      '--apply', `--origin=${origin}`, '--enable-password-recovery',
    ], { encoding: 'utf8', env: { ...process.env, NODE_PATH: path.resolve(__dirname, '..', 'node_modules') } });
    assert.equal(run().status, 0);
    const configured = dotenv.parse(fs.readFileSync(filename));
    assert.equal(configured.AUTH_PASSWORD_RECOVERY_ENABLED, 'true');
    assert.match(configured.PASSWORD_RECOVERY_HMAC_SECRET, /^[a-f0-9]{64}$/);
    for (const [key, value] of Object.entries(dotenv.parse(original))) {
      assert.ok(configured[key] === value, `Existing setting changed: ${key}`);
    }
    const repeated = run();
    assert.equal(repeated.status, 0);
    assert.ok(dotenv.parse(fs.readFileSync(filename)).PASSWORD_RECOVERY_HMAC_SECRET === configured.PASSWORD_RECOVERY_HMAC_SECRET);
    assert.ok(!repeated.stdout.includes(configured.PASSWORD_RECOVERY_HMAC_SECRET));
    fs.writeFileSync(filename, original + '\nPASSWORD_RECOVERY_HMAC_SECRET=' + 'c'.repeat(64));
    const before = fs.readFileSync(filename);
    assert.notEqual(run().status, 0);
    assert.ok(before.equals(fs.readFileSync(filename)), 'Invalid key must not modify environment');
    assert.notEqual(run('http://example.test:5173').status, 0);
    assert.ok(before.equals(fs.readFileSync(filename)), 'Remote origin must not modify environment');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
