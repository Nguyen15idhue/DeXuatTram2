const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const bcrypt = require('bcryptjs');
const express = require('express');

module.exports = async function passwordRecoveryChecks(db) {
  const migration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '272-password-recovery.sql'), 'utf8');
  await db.query(migration);
  await db.query(migration);
  const keys = ['AUTH_PASSWORD_RECOVERY_ENABLED', 'PASSWORD_RECOVERY_HMAC_SECRET', 'AUTH_SESSION_ENABLED',
    'AUTH_SESSION_LOCAL_TEST', 'AUTH_SESSION_ORIGIN', 'MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE',
    'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const mail = require('../src/integrations/mail/smtp');
  const oldMail = mail.sendMail;
  const recovery = require('../src/modules/identity/credentials/passwordRecoveryService');
  const config = require('../src/modules/identity/credentials/passwordRecoveryConfig');
  const pool = require('../src/utils/db');
  const sessions = require('../src/modules/identity/sessions/sessionService');
  const messages = [];
  let mailFails = false;
  let server;
  try {
    Object.assign(process.env, {
      AUTH_PASSWORD_RECOVERY_ENABLED: 'true', PASSWORD_RECOVERY_HMAC_SECRET: 'a'.repeat(64),
      AUTH_SESSION_ENABLED: 'true', AUTH_SESSION_LOCAL_TEST: 'false', AUTH_SESSION_ORIGIN: 'http://localhost:5174',
      MAIL_ENABLED: 'true', SMTP_HOST: 'invalid.example.test', SMTP_PORT: '465', SMTP_SECURE: 'true',
      SMTP_USER: 'sender@example.test', SMTP_PASSWORD: 'fixture', MAIL_FROM: 'sender@example.test',
    });
    await config.validateRecoverySchema();
    const originalQuery = pool.query;
    try {
      pool.query = async function (sql, ...args) {
        if (sql.includes('information_schema.triggers')) return [[]];
        return originalQuery.call(this, sql, ...args);
      };
      await assert.rejects(config.validateRecoverySchema(), /trigger/);
    } finally { pool.query = originalQuery; }
    mail.sendMail = async message => {
      if (mailFails) throw new Error('fixture failure');
      messages.push(message);
      return { messageId: 'fixture' };
    };
    const oldPassword = 'recovery-old-password';
    const [insert] = await db.query("INSERT INTO users(full_name,email,phone,password,role,status) VALUES('Recovery Fixture','recovery@example.test','0912345678',?,'CTV','ACTIVE')", [await bcrypt.hash(oldPassword, 4)]);
    const userId = insert.insertId;
    const oldSession = await sessions.createSession(userId, 0, false);
    const [other] = await db.query("INSERT INTO users(full_name,email,password,role,status) VALUES('Other','other-recovery@example.test',?,'CTV','ACTIVE')", [await bcrypt.hash(oldPassword, 4)]);
    const otherSession = await sessions.createSession(other.insertId, 0, false);
    await db.query("INSERT INTO auth_browser_keys(id,secret_hash,created_at) VALUES(?,UNHEX(REPEAT('ab',32)),UTC_TIMESTAMP(3))", ['a'.repeat(32)]);
    await db.query(`INSERT INTO auth_browser_trust(id,user_id,browser_key_id,token_version,email_version,created_at,verified_at,expires_at)
      VALUES(?,?,?,0,0,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 DAY))`,
    ['b'.repeat(32), userId, 'a'.repeat(32)]);
    const app = express();
    app.use(express.json());
    app.use('/api/auth/session', require('../src/modules/identity/sessions/session.routes').createSessionRoutes({
      origin: 'http://localhost:5174', secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true,
    }));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api/auth/session/recovery`;
    const call = (action, body, cookie, origin = 'http://localhost:5174') => fetch(`${base}/${action}`, {
      method: 'POST', headers: { Origin: origin, 'X-TMT-Session': '1', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    const cookie = response => response.headers.getSetCookie().find(s => s.startsWith('tmt_recovery_local=')).split(';')[0];
    assert.equal((await call('state', {})).status, 200);
    assert.equal((await call('request', { identifier: 'recovery@example.test' }, null, 'http://evil.test')).status, 403);
    const real = await call('request', { identifier: '+84912345678' }, 'tmt_refresh=unrelated-session');
    assert.equal(real.status, 202);
    assert.equal(real.headers.get('cache-control'), 'no-store');
    assert.equal(real.headers.getSetCookie().some(value => value.startsWith('tmt_refresh=')), false);
    let data = (await real.json()).data;
    let proof = cookie(real);
    const decoy = await call('request', { identifier: 'nobody@example.test' });
    assert.equal(decoy.status, 202);
    const decoyData = (await decoy.json()).data;
    assert.deepEqual(Object.keys(decoyData).sort(), Object.keys(data).sort());
    assert.equal((await call('state', { recoveryId: data.recoveryId }, cookie(decoy))).status, 401);
    assert.equal(messages.length, 0);
    assert.equal(await recovery.processOne(), true);
    assert.equal(messages.length, 1);
    const code = messages[0].text.match(/\b\d{6}\b/)[0];
    const body = () => ({ recoveryId: data.recoveryId, generation: data.generation });
    let result = await call('verify', { ...body(), code: code === '000000' ? '000001' : '000000' }, proof);
    assert.equal(result.status, 400);
    const [attempts] = await db.query('SELECT attempts,otp_hash FROM auth_password_recoveries WHERE id=?', [data.recoveryId]);
    assert.equal(attempts[0].attempts, 1);
    assert.equal(attempts[0].otp_hash.includes(Buffer.from(code)), false);
    assert.equal((await call('resend', body(), proof)).status, 429);
    await db.query('UPDATE auth_password_recoveries SET requested_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 61 SECOND) WHERE id=?', [data.recoveryId]);
    result = await call('resend', body(), proof);
    assert.equal(result.status, 202);
    const oldGeneration = data.generation;
    data = (await result.json()).data;
    assert.equal((await call('verify', { ...body(), generation: oldGeneration, code }, proof)).status, 409);
    assert.equal((await call('verify', { ...body(), code }, proof)).status, 400);
    await recovery.processOne();
    const secondCode = messages[1].text.match(/\b\d{6}\b/)[0];
    result = await call('verify', { ...body(), code: secondCode }, proof);
    assert.equal(result.status, 200);
    data = (await result.json()).data;
    assert.equal(data.stage, 'VERIFIED');
    assert.equal(data.verifiedUserId, userId);
    const [proofExpiry] = await db.query("SELECT DATE_FORMAT(proof_expires_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS value FROM auth_password_recoveries WHERE id=?", [data.recoveryId]);
    assert.equal(data.expiresAt, proofExpiry[0].value);
    const oldProof = proof;
    proof = cookie(result);
    assert.equal((await call('confirm', { ...body(), new_password: 'recovery-new-password' }, oldProof)).status, 401);
    const hashOriginal = bcrypt.hash;
    try {
      bcrypt.hash = async () => { throw new Error('must not hash for invalid proof'); };
      assert.equal((await call('confirm', { ...body(), new_password: 'recovery-new-password' }, oldProof)).status, 401);
    } finally { bcrypt.hash = hashOriginal; }
    assert.equal((await call('confirm', { ...body(), new_password: oldPassword }, proof)).status, 400);
    const confirmations = await Promise.all([0, 1].map(() => call('confirm', { ...body(), new_password: 'recovery-new-password' }, proof)));
    assert.deepEqual(confirmations.map(r => r.status).sort(), [200, 409]);
    const state = await call('state', { recoveryId: data.recoveryId }, proof);
    assert.equal((await state.json()).data.stage, 'CONSUMED');
    await assert.rejects(sessions.assertActiveSession(oldSession.id, userId, 0));
    await sessions.assertActiveSession(otherSession.id, other.insertId, 0);
    const [user] = await db.query('SELECT password,token_version FROM users WHERE id=?', [userId]);
    assert.equal(user[0].token_version, 1);
    assert.equal(await bcrypt.compare('recovery-new-password', user[0].password), true);
    const [trust] = await db.query('SELECT revoked_at FROM auth_browser_trust WHERE user_id=?', [userId]);
    assert.ok(trust[0].revoked_at);
    const failed = await recovery.request('recovery@example.test', 'fixture-failed-ip');
    mailFails = true;
    await recovery.processOne();
    mailFails = false;
    const [failedRows] = await db.query('SELECT mail_state,otp_hash FROM auth_password_recoveries WHERE id=?', [failed.data.recoveryId]);
    assert.equal(failedRows[0].mail_state, 'FAILED');
    assert.equal(failedRows[0].otp_hash, null);
    const uncertain = await recovery.request('recovery@example.test', 'fixture-uncertain-ip');
    await db.query(`UPDATE auth_password_recoveries SET mail_state='PENDING_SEND',otp_hash=UNHEX(REPEAT('aa',32)),
      lease_until=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=?`, [uncertain.data.recoveryId]);
    await recovery.maintain();
    const [uncertainRows] = await db.query('SELECT mail_state,otp_hash FROM auth_password_recoveries WHERE id=?', [uncertain.data.recoveryId]);
    assert.equal(uncertainRows[0].mail_state, 'SEND_UNCERTAIN');
    assert.equal(uncertainRows[0].otp_hash, null);
    const versioned = await recovery.request('recovery@example.test', 'fixture-version-ip');
    await db.query('UPDATE users SET token_version=token_version+1 WHERE id=?', [userId]);
    await assert.rejects(recovery.state(versioned.data.recoveryId, versioned.token), { code: 'RECOVERY_INVALID' });
    const capped = await recovery.request('recovery@example.test', 'fixture-capped-ip');
    const [cappedRows] = await db.query('SELECT mail_state FROM auth_password_recoveries WHERE id=?', [capped.data.recoveryId]);
    assert.equal(cappedRows[0].mail_state, 'SKIPPED');
    const [parallelUser] = await db.query("INSERT INTO users(full_name,email,phone,password,role,status) VALUES('Parallel','parallel@example.test','0999999999',?,'CTV','ACTIVE')", [await bcrypt.hash(oldPassword, 4)]);
    const parallel = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      recovery.request(i % 2 ? '0999999999' : 'parallel@example.test', `parallel-${i}`)));
    const [queued] = await db.query("SELECT COUNT(*) AS count FROM auth_password_recoveries WHERE user_id=? AND mail_state='QUEUED'", [parallelUser.insertId]);
    assert.equal(queued[0].count, 5);
    assert.equal(parallel.length, 8);
    await db.query("UPDATE auth_password_recoveries SET state='CANCELLED' WHERE user_id=?", [parallelUser.insertId]);
    const decoyVerify = { recoveryId: decoyData.recoveryId, generation: decoyData.generation, code: '000000' };
    for (let i = 0; i < 5; i++) assert.equal((await call('verify', decoyVerify, cookie(decoy))).status, 400);
    assert.equal((await call('verify', decoyVerify, cookie(decoy))).status, 401);
    const maintenance = path.join(__dirname, '..', 'scripts', 'cancel-password-recoveries.js');
    const dryRun = spawnSync(process.execPath, [maintenance], { env: process.env, encoding: 'utf8' });
    assert.equal(dryRun.status, 0);
    assert.equal(JSON.parse(dryRun.stdout).applied, false);
    const [beforeCancel] = await db.query("SELECT COUNT(*) AS n FROM auth_password_recoveries WHERE state IN ('CODE','VERIFIED')");
    assert.ok(beforeCancel[0].n > 0);
    const applied = spawnSync(process.execPath, [maintenance, '--apply'], { env: process.env, encoding: 'utf8' });
    assert.equal(applied.status, 0);
    assert.equal(JSON.parse(applied.stdout).applied, true);
    const [afterCancel] = await db.query("SELECT COUNT(*) AS n FROM auth_password_recoveries WHERE state IN ('CODE','VERIFIED')");
    assert.equal(afterCancel[0].n, 0);
  } finally {
    mail.sendMail = oldMail;
    if (server) await new Promise(resolve => server.close(resolve));
    for (const key of keys) previous[key] === undefined ? delete process.env[key] : process.env[key] = previous[key];
  }
};
