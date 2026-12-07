const nodemailer = require('nodemailer');

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function getMailConfig(env = process.env) {
  const enabled = env.MAIL_ENABLED || 'false';
  if (!['true', 'false'].includes(enabled)) throw new Error('MAIL_ENABLED phải là true hoặc false');
  if (enabled === 'false') return null;

  const host = env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(env.SMTP_PORT || 465);
  const secure = env.SMTP_SECURE || 'true';
  const user = env.SMTP_USER || '';
  const pass = env.SMTP_PASSWORD || '';
  const from = env.MAIL_FROM || user;
  if (!host.trim() || !Number.isInteger(port) || port < 1 || port > 65535 || !['true', 'false'].includes(secure)) {
    throw new Error('Cấu hình SMTP không hợp lệ');
  }
  if (!EMAIL_PATTERN.test(user) || !EMAIL_PATTERN.test(from) || !pass.trim()) {
    throw new Error('Thiếu hoặc sai SMTP_USER, SMTP_PASSWORD hoặc MAIL_FROM');
  }
  return { host, port, secure: secure === 'true', user, pass, from };
}

function getTransport() {
  const config = getMailConfig();
  if (!config) throw new Error('Chức năng gửi email chưa được bật');
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });
  return { transporter, from: config.from };
}

async function sendMail({ to, subject, text }) {
  if (typeof to !== 'string' || !EMAIL_PATTERN.test(to)) throw new Error('Địa chỉ email nhận không hợp lệ');
  if (typeof subject !== 'string' || !subject.trim() || /[\r\n]/.test(subject)) throw new Error('Tiêu đề email không hợp lệ');
  if (typeof text !== 'string' || !text.trim()) throw new Error('Nội dung email không được để trống');
  const { transporter: transport, from } = getTransport();
  let result;
  try {
    result = await transport.sendMail({ from, to, subject, text });
  } catch (error) {
    const code = ['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'EDNS', 'ETLS', 'EENVELOPE', 'EMESSAGE'].includes(error?.code)
      ? ` (${error.code})` : '';
    throw new Error(`Không thể gửi email qua SMTP${code}`);
  }
  if (!result.accepted || result.accepted.length !== 1 || (result.rejected && result.rejected.length)) {
    throw new Error('SMTP không chấp nhận người nhận');
  }
  return { messageId: result.messageId };
}

module.exports = { getMailConfig, sendMail };
