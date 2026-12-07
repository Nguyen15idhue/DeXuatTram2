require('dotenv').config();
const { randomUUID } = require('node:crypto');
const { createClient } = require('redis');
const { getRedisConfig } = require('../src/platform/redis/client');

async function main() {
  const config = getRedisConfig();
  if (!config) throw new Error('Redis chưa được bật');
  const client = createClient({
    username: 'app',
    password: config.password,
    socket: { host: config.host, port: config.port, connectTimeout: 5000, reconnectStrategy: false },
  });
  client.on('error', () => console.error('Kết nối Redis gặp lỗi'));
  const key = `security-check:${randomUUID()}`;
  let created = false;
  try {
    await client.connect();
    if (await client.set(key, 'ok', { EX: 30, NX: true }) !== 'OK') throw new Error('Không thể tạo khóa kiểm tra');
    created = true;
    if (await client.get(key) !== 'ok') throw new Error('Redis trả về giá trị không đúng');
    await client.del(key);
    created = false;
    console.log('Redis kết nối, ghi và đọc thành công.');
  } finally {
    if (created && client.isReady) await client.del(key);
    if (client.isOpen) await client.close();
  }
}

main().catch(() => {
  console.error('Kiểm tra Redis thất bại; kiểm tra cấu hình và trạng thái Redis.');
  process.exitCode = 1;
});
