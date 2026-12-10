const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const express = require('express');
const { normalizeIp } = require('../src/modules/identity/security/authAbuseConfig');

module.exports = async function authAbuseChecks(setup) {
  const migration = fs.readFileSync(path.join(__dirname, '..', '..', 'database', '273-auth-abuse-protection.sql'), 'utf8');
  await setup.query(migration);
  await setup.query(migration);
  const names = ['AUTH_ABUSE_MODE', 'AUTH_ABUSE_HMAC_SECRET', 'AUTH_TRUST_PROXY', 'AUTH_SESSION_ENABLED', 'AUTH_EMAIL_OTP_ENABLED', 'AUTH_BROWSER_TRUST_ENABLED',
    'OTP_HMAC_SECRET', 'MAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  Object.assign(process.env, {
    AUTH_ABUSE_MODE: 'enforce', AUTH_ABUSE_HMAC_SECRET: randomBytes(32).toString('hex'), AUTH_TRUST_PROXY: '[]',
    AUTH_SESSION_ENABLED: 'true', AUTH_EMAIL_OTP_ENABLED: 'false', AUTH_BROWSER_TRUST_ENABLED: 'false',
  });
  const abuse = require('../src/modules/identity/security/authAbuseService');
  const http = require('../src/modules/identity/security/authAbuse.middleware');
  const { createSessionRoutes } = require('../src/modules/identity/sessions/session.routes');
  const otherPool = require('../src/utils/db').createBoundedPool({ connectionLimit: 8, waitForConnections: false });
  const replica = abuse.createAuthAbuseService({ pool: otherPool });
  const mail = require('../src/integrations/mail/smtp');
  const originalSendMail = mail.sendMail;
  let server;
  try {
    await abuse.initialize();
    await replica.initialize();
    const config = abuse.config();
    const wrongKey = abuse.createAuthAbuseService({ config: () => ({ ...config, secret: randomBytes(32).toString('hex') }), pool: otherPool });
    await assert.rejects(wrongKey.initialize(), { code: 'AUTH_PROTECTION_UNAVAILABLE' });

    const pending = await Promise.allSettled(Array.from({ length: 50 }, (_, index) =>
      (index % 2 ? replica : abuse).reserveLogin('192.0.2.11', 'alias@example.test', 901, null)));
    const tickets = pending.filter(result => result.status === 'fulfilled').map(result => result.value);
    assert.ok(tickets.length > 0 && tickets.length <= 5, `Unexpected admitted count ${tickets.length}`);
    for (const ticket of tickets) await abuse.finishLogin(ticket, false);
    for (let i = tickets.length; i < 5; i++) await abuse.finishLogin(await replica.reserveLogin('192.0.2.11', 'different-alias', 901, null), false);
    await assert.rejects(replica.reserveLogin('192.0.2.11', 'phone-alias', 901, null), { status: 429 });
    const pair = abuse.digest('login_pair', ['192.0.2.11', 'user:901', 'ordinary']);
    const [[blocked]] = await setup.query('SELECT blocked_until_ms FROM auth_abuse_subjects WHERE subject_key=UNHEX(?)', [pair]);
    await assert.rejects(abuse.reserveLogin('::ffff:192.0.2.11', 'email-alias', 901, null), { status: 429 });
    const [[stillBlocked]] = await setup.query('SELECT blocked_until_ms FROM auth_abuse_subjects WHERE subject_key=UNHEX(?)', [pair]);
    assert.equal(String(blocked.blocked_until_ms), String(stillBlocked.blocked_until_ms));
    await setup.query('UPDATE auth_abuse_subjects SET blocked_until_ms=1 WHERE subject_key=UNHEX(?)', [pair]);
    const rearmed = await replica.reserveLogin('192.0.2.11', 'alias', 901, null);
    await abuse.finishLogin(rearmed, true);
    await abuse.finishLogin(rearmed, true);

    const lost = await abuse.reserveLogin('192.0.2.12', 'lost@example.test', null, null);
    await setup.query('UPDATE auth_abuse_reservations SET expires_ms=0 WHERE id=?', [lost]);
    await assert.rejects(abuse.finishLogin(lost, true), { status: 503 });
    const [[conservative]] = await setup.query('SELECT state FROM auth_abuse_reservations WHERE id=?', [lost]);
    assert.equal(conservative.state, 'FAILED');
    await abuse.maintain();
    const crashed = [];
    for (let i = 0; i < 30; i++) crashed.push(await abuse.reserveLogin('192.0.2.90', `crashed-${i}@example.test`, null, null));
    const old = Date.now() - 3 * abuse.DAY;
    await setup.query('UPDATE auth_abuse_reservations SET expires_ms=0,created_ms=? WHERE id IN (?)', [old, crashed]);
    const [referenced] = await setup.query('SELECT subjects FROM auth_abuse_reservations WHERE id IN (?)', [crashed]);
    const keys = [...new Set(referenced.flatMap(row => {
      const data = typeof row.subjects === 'string' ? JSON.parse(row.subjects) : row.subjects;
      return [...data.cycles.map(item => item.key), data.spray];
    }))];
    for (const key of keys) await setup.query('UPDATE auth_abuse_subjects SET touched_ms=?,cycle_ms=? WHERE subject_key=UNHEX(?)', [old, old, key]);
    await abuse.maintain();
    await abuse.maintain();
    assert.equal((await setup.query("SELECT COUNT(*) AS n FROM auth_abuse_reservations WHERE id IN (?) AND state='PENDING'", [crashed]))[0][0].n, 0);

    for (let i = 0; i < 20; i++) {
      await abuse.finishLogin(await abuse.reserveLogin(`198.51.100.${i + 1}`, 'user@example.test', 902, null), false);
    }
    await assert.rejects(replica.reserveLogin('198.51.100.100', 'phone-alias', 902, null), { status: 429 });
    const restarted = abuse.createAuthAbuseService({ pool: otherPool });
    await restarted.initialize();
    await assert.rejects(restarted.reserveLogin('198.51.100.100', 'email-alias', 902, null), { status: 429 });

    const limited = abuse.rate('fixture_rolling', 'one', 2, abuse.MINUTE);
    await abuse.consume([limited]);
    await replica.consume([limited]);
    let deadline;
    await assert.rejects(abuse.consume([limited]), error => {
      deadline = Date.parse(error.data.retryAt);
      return error.status === 429 && deadline > Date.now() && deadline <= Date.now() + 2 * abuse.MINUTE;
    });
    const key = abuse.digest('fixture_rolling', 'one');
    await setup.query('UPDATE auth_abuse_buckets SET minute_ms=minute_ms-180000 WHERE subject_key=UNHEX(?)', [key]);
    await replica.consume([limited]);

    const mailId = randomBytes(16).toString('hex');
    await abuse.reserveMail(undefined, 'recovery', '203.0.113.1', mailId, 1);
    await replica.reserveMail(undefined, 'recovery', undefined, mailId, 1);
    const [[mailCount]] = await setup.query("SELECT COUNT(*) AS n FROM auth_abuse_mail");
    assert.equal(mailCount.n, 1);

    const password = randomBytes(16).toString('hex');
    await setup.query(`INSERT INTO users(id,full_name,email,phone,password,role,status)
      VALUES(902,'Abuse fixture','abuse-fixture@example.test','0912345678',?,'CTV','ACTIVE')`, [await bcrypt.hash(password, 10)]);
    const app = express();
    app.set('trust proxy', []);
    app.use('/api/auth', http.ingress);
    app.use(express.json({ limit: '50mb' }));
    let origin;
    app.use('/api/auth/session', (req, res, next) => {
      if (!req.sessionRouter) req.sessionRouter = createSessionRoutes({ origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true });
      return req.sessionRouter(req, res, next);
    });
    app.use('/api/auth', require('../src/modules/identity/authentication/auth.routes'));
    app.post('/business-payload', (req, res) => res.json({ length: req.body.value.length }));
    app.get('/ip', (req, res) => res.json({ ip: req.ip }));
    server = await new Promise(resolve => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    const call = (action, body, extraHeaders = {}) => fetch(`${origin}/api/auth/session/${action}`, {
      method: 'POST', headers: { Origin: origin, 'X-TMT-Session': '1', 'Content-Type': 'application/json', ...extraHeaders },
      body: JSON.stringify(body),
    });
    const fake = await fetch(origin + '/ip', { headers: { 'X-Forwarded-For': '10.0.0.99' } });
    assert.equal((await fake.json()).ip, '127.0.0.1');
    const denied = await call('login', { email: 'abuse-fixture@example.test', password }, { Cookie: '__Host-tmt_browser=fake' });
    assert.equal(denied.status, 429);
    assert.equal((await denied.json()).code, 'AUTH_RATE_LIMITED');
    assert.ok(Number(denied.headers.get('Retry-After')) > 0);
    assert.equal((await call('login', { email: '0912345678', password })).status, 429);
    const legacy = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'abuse-fixture@example.test', password }) });
    assert.equal(legacy.status, 429);
    const namespaced = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'user:902', password }) });
    assert.equal(namespaced.status, 400);
    assert.equal((await call('login', { email: {}, password })).status, 400);
    assert.equal((await call('login', { email: 'abuse-fixture@example.test', password: [] })).status, 400);
    assert.equal((await fetch(origin + '/api/auth/session/login', { method: 'POST',
      headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
    assert.equal((await fetch(origin + '/api/auth/session/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
    const recoverySend = http.actionFor('/session/recovery/request');
    for (let i = 0; i < 20; i++) await abuse.consume([
      abuse.rate(recoverySend[0], normalizeIp(`2001:db8:feed:1::${i + 1}`), recoverySend[1], recoverySend[2]),
    ]);
    await assert.rejects(abuse.consume([abuse.rate(recoverySend[0],
      normalizeIp('2001:db8:feed:ff::a'), recoverySend[1], recoverySend[2])]), { status: 429 });
    const invalidLogout = await call('logout', { sessionId: 'invalid' });
    assert.equal(invalidLogout.status, 200);
    assert.match(invalidLogout.headers.get('set-cookie'), /tmt_refresh=;/);
    assert.equal((await call('refresh', { sessionId: 'invalid' })).status, 401);
    assert.equal((await call('recovery/state', {})).status, 200);
    assert.equal((await call('otp/cancel', {})).status, 404);
    assert.equal((await call('login', { value: 'x'.repeat(17000) })).status, 413);
    const business = await fetch(origin + '/business-payload', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'x'.repeat(17000) }) });
    assert.equal(business.status, 200);
    assert.equal((await business.json()).length, 17000);

    Object.assign(process.env, {
      AUTH_EMAIL_OTP_ENABLED: 'true', AUTH_BROWSER_TRUST_ENABLED: 'true', OTP_HMAC_SECRET: randomBytes(32).toString('hex'),
      MAIL_ENABLED: 'true', SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525', SMTP_SECURE: 'false',
      SMTP_USER: 'fixture@example.test', SMTP_PASSWORD: randomBytes(16).toString('hex'), MAIL_FROM: 'fixture@example.test',
    });
    const { createSessionId, createRefreshToken, parseRefreshToken } = require('../src/modules/identity/sessions/refreshTokens');
    const browserId = createSessionId(), browserToken = createRefreshToken(browserId), grantId = createSessionId();
    await setup.query('INSERT INTO auth_browser_keys(id,secret_hash,created_at) VALUES(?,?,UTC_TIMESTAMP(3))',
      [browserId, parseRefreshToken(browserToken).hash]);
    await setup.query(`INSERT INTO auth_browser_trust(id,user_id,browser_key_id,token_version,email_version,created_at,verified_at,expires_at)
      SELECT ?,id,?,token_version,email_version,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 30 DAY)
      FROM users WHERE id=902`, [grantId, browserId]);
    const trusted = await call('login', { email: 'abuse-fixture@example.test', password }, { Cookie: `tmt_browser_local=${browserToken}` });
    assert.equal(trusted.status, 200, JSON.stringify(await trusted.clone().json()));
    assert.ok((await trusted.json()).data.accessToken);
    await setup.query('UPDATE auth_browser_trust SET revoked_at=UTC_TIMESTAMP(3) WHERE id=?', [grantId]);
    assert.equal((await call('login', { email: 'abuse-fixture@example.test', password }, { Cookie: `tmt_browser_local=${browserToken}` })).status, 429);
    const [[unchanged]] = await setup.query("SELECT status,token_version FROM users WHERE id=902");
    assert.equal(unchanged.status, 'ACTIVE');
    assert.equal(unchanged.token_version, 0);

    const user = (await setup.query('SELECT * FROM users WHERE id=902'))[0][0];
    let sent = 0;
    mail.sendMail = async () => { sent++; return { messageId: 'fixture' }; };
    const otp = require('../src/modules/identity/credentials/emailOtpService');
    const challenge = await otp.begin(user, false, '203.0.113.20');
    assert.equal(sent, 1);
    await assert.rejects(otp.resend(challenge.data.challengeId, challenge.token, 1, '203.0.113.20'),
      error => error.status === 429 && Date.parse(error.data.retryAt) > Date.now());
    assert.equal(sent, 1);
    for (let i = 1; i < 100; i++) await abuse.reserveMail(undefined, 'otp', `203.0.113.${20 + i}`, `fixture-mail-${i}`, 1);
    await setup.query(`INSERT INTO users(id,full_name,email,password,role,status)
      VALUES(903,'Blocked mail fixture','blocked-mail@example.test',?,'CTV','ACTIVE')`, [user.password]);
    const nextUser = (await setup.query('SELECT * FROM users WHERE id=903'))[0][0];
    await assert.rejects(otp.begin(nextUser, false, '203.0.113.200'), { status: 429 });
    assert.equal(sent, 1);
    assert.equal((await setup.query('SELECT COUNT(*) AS n FROM auth_login_challenges WHERE user_id=903'))[0][0].n, 0);
    mail.sendMail = originalSendMail;
    process.env.AUTH_EMAIL_OTP_ENABLED = 'false';
    process.env.AUTH_BROWSER_TRUST_ENABLED = 'false';
    if (process.env.RUN_PASSWORD_RECOVERY_BROWSER_TEST === '1') {
      await require('./passwordRecoveryBrowserChecks')(setup);
      console.log('[AuthAbuse] Browser with real MySQL/backend: login countdown and recovery completed.');
    }

    for (let i = 0; i < 30; i++) await abuse.finishLogin(await abuse.reserveLogin('192.0.2.50', `spray-${i}@example.test`, null, null), false);
    await assert.rejects(replica.reserveLogin('192.0.2.50', 'spray-next@example.test', null, null), { status: 429 });

    let release, started = 0;
    const held = new Promise(resolve => { release = resolve; });
    const callback = () => { started++; return held; };
    const concurrent = [abuse.work(false, callback), abuse.work(false, callback)];
    while (started < 2) await new Promise(resolve => setTimeout(resolve, 5));
    await assert.rejects(abuse.work(false, callback), { status: 503 });
    release();
    await Promise.all(concurrent);

    const counts = async kind => {
      const [[row]] = await setup.query('SELECT COALESCE(SUM(attempts),0) AS n FROM auth_abuse_buckets WHERE subject_key=UNHEX(?)',
        [abuse.digest(kind, 'all')]);
      return Number(row.n);
    };
    const measured = [];
    for (let i = await counts('work_ordinary'); i < 100; i++) {
      const start = performance.now();
      await abuse.work(false, async () => {});
      measured.push(performance.now() - start);
    }
    await assert.rejects(replica.work(false, async () => {}), { status: 429 });
    for (let i = await counts('work_all'); i < 120; i++) await abuse.work(true, async () => {});
    await assert.rejects(replica.work(true, async () => {}), { status: 429 });
    assert.equal(await counts('work_all'), 120);
    assert.equal(await counts('work_ordinary'), 100);
    measured.sort((a, b) => a - b);
    const p95 = measured[Math.ceil(measured.length * 0.95) - 1];
    assert.ok(p95 <= 50, `Sequential store guard p95 ${p95.toFixed(1)}ms exceeds 50ms`);
    console.log(`[AuthAbuse] Sequential store guard p95=${p95.toFixed(1)}ms; parallel work capped at two.`);

    const capacity = abuse.rate('fixture_capacity', 'existing', 2, abuse.MINUTE);
    await abuse.consume([capacity]);
    const [[control]] = await setup.query('SELECT detail_rows,new_subjects FROM auth_abuse_control WHERE id=1');
    await setup.query('UPDATE auth_abuse_control SET new_subjects=5000 WHERE id=1');
    await abuse.consume([capacity]);
    await assert.rejects(abuse.consume([abuse.rate('fixture_capacity', 'new', 2, abuse.MINUTE)]), { status: 503 });
    await setup.query('UPDATE auth_abuse_control SET new_subjects=?,detail_rows=250000 WHERE id=1', [control.new_subjects]);
    await assert.rejects(abuse.consume([abuse.rate('fixture_capacity', 'new', 2, abuse.MINUTE)]), { status: 503 });
    await setup.query('UPDATE auth_abuse_control SET detail_rows=? WHERE id=1', [control.detail_rows]);
    await abuse.maintain();
    const [[actual]] = await setup.query(`SELECT (SELECT COUNT(*) FROM auth_abuse_subjects)+
      (SELECT COUNT(*) FROM auth_abuse_buckets)+(SELECT COUNT(*) FROM auth_abuse_reservations)+
      (SELECT COUNT(*) FROM auth_abuse_spray)+(SELECT COUNT(*) FROM auth_abuse_mail) AS n`);
    assert.equal(Number((await setup.query('SELECT detail_rows FROM auth_abuse_control WHERE id=1'))[0][0].detail_rows), Number(actual.n));

    process.env.AUTH_ABUSE_MODE = 'observe';
    const observed = abuse.rate('fixture_observe', 'one', 1, abuse.MINUTE);
    await abuse.consume([observed]);
    await abuse.consume([observed]);
    process.env.AUTH_ABUSE_MODE = 'enforce';
    await assert.rejects(abuse.consume([observed]), { status: 429 });
    console.log('[AuthAbuse] SQL atomicity, replicas/restart state, reservations, cooldown, proof lane and HTTP ingress passed.');
  } finally {
    mail.sendMail = originalSendMail;
    if (server) await new Promise(resolve => server.close(resolve));
    await abuse.close();
    await otherPool.end();
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
};
