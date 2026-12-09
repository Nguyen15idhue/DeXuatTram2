const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const { getRedisConfig, getRedisClient } = require('../src/platform/redis/client');
const { getMailConfig, sendMail } = require('../src/integrations/mail/smtp');

test('Redis chỉ hoạt động khi được bật và có cấu hình hợp lệ', () => {
  assert.equal(getRedisConfig({}), null);
  assert.throws(() => getRedisConfig({ REDIS_ENABLED: 'yes' }));
  assert.throws(() => getRedisConfig({ REDIS_ENABLED: 'true', REDIS_PASSWORD: 'short' }));
  assert.throws(() => getRedisConfig({ REDIS_ENABLED: 'true', REDIS_PASSWORD: 'a'.repeat(64), REDIS_PORT: '0' }));
  assert.deepEqual(getRedisConfig({ REDIS_ENABLED: 'true', REDIS_PASSWORD: 'a'.repeat(64) }), {
    host: '127.0.0.1', port: 6379, password: 'a'.repeat(64),
  });
  assert.throws(() => getRedisClient(), /chưa sẵn sàng/);
});

test('SMTP tắt mặc định, cấu hình sai bị từ chối', async t => {
  const old = process.env.MAIL_ENABLED;
  delete process.env.MAIL_ENABLED;
  t.after(() => {
    if (old === undefined) delete process.env.MAIL_ENABLED;
    else process.env.MAIL_ENABLED = old;
  });
  assert.equal(getMailConfig({}), null);
  assert.throws(() => getMailConfig({ MAIL_ENABLED: 'yes' }));
  assert.throws(() => getMailConfig({ MAIL_ENABLED: 'true' }));
  assert.throws(() => getMailConfig({ MAIL_ENABLED: 'true', SMTP_USER: 'a@example.com', SMTP_PASSWORD: 'x', SMTP_SECURE: 'yes' }));
  await assert.rejects(sendMail({ to: 'a@example.com', subject: 'Test', text: 'Test' }), /chưa được bật/);
});

test('SMTP luôn dùng TLS và báo lỗi gửi hoặc từ chối người nhận', async t => {
  const old = { ...process.env };
  t.after(() => {
    for (const key of ['MAIL_ENABLED', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  Object.assign(process.env, {
    MAIL_ENABLED: 'true', SMTP_USER: 'sender@example.com', SMTP_PASSWORD: 'test',
    MAIL_FROM: 'sender@example.com', SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_SECURE: 'false',
  });
  let result = { accepted: ['recipient@example.com'], rejected: [], messageId: 'test-id' };
  let options;
  t.mock.method(nodemailer, 'createTransport', config => {
    options = config;
    return { sendMail: async () => {
      if (result instanceof Error) throw result;
      return result;
    } };
  });
  const mail = { to: 'recipient@example.com', subject: 'Test', text: 'Test' };
  assert.deepEqual(await sendMail(mail), { messageId: 'test-id' });
  assert.equal(options.secure, false);
  assert.equal(options.requireTLS, true);
  process.env.SMTP_PORT = '465';
  process.env.SMTP_SECURE = 'true';
  await sendMail(mail);
  assert.equal(options.secure, true);
  assert.equal(options.requireTLS, false);
  await assert.rejects(sendMail({ ...mail, to: 'invalid' }), /không hợp lệ/);
  await assert.rejects(sendMail({ ...mail, subject: 'A\r\nB' }), /không hợp lệ/);
  result = { accepted: [], rejected: ['recipient@example.com'] };
  await assert.rejects(sendMail(mail), /không chấp nhận/);
  result = Object.assign(new Error('sensitive server response'), { code: 'EAUTH' });
  await assert.rejects(sendMail(mail), error => error.message === 'Không thể gửi email qua SMTP (EAUTH)');
});
