require('dotenv').config();
const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const { sendMail } = require('../src/integrations/mail/smtp');

async function main() {
  const input = readline.createInterface({ input: stdin, output: stdout });
  try {
    const to = await input.question('Địa chỉ email nhận thư thử: ');
    await sendMail({ to: to.trim(), subject: 'TMT-EGREEN - Kiểm tra email', text: 'Đây là thư kiểm tra cấu hình gửi email TMT-EGREEN.' });
    console.log('SMTP đã chấp nhận thư. Hãy kiểm tra hộp thư đến và thư rác.');
  } finally {
    input.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
