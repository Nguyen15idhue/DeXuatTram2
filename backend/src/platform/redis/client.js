let client;

function getRedisConfig(env = process.env) {
  const enabled = env.REDIS_ENABLED || 'false';
  if (!['true', 'false'].includes(enabled)) throw new Error('REDIS_ENABLED phải là true hoặc false');
  if (enabled === 'false') return null;

  const host = env.REDIS_HOST || '127.0.0.1';
  const port = Number(env.REDIS_PORT || 6379);
  const password = env.REDIS_PASSWORD || '';
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Cấu hình địa chỉ Redis không hợp lệ');
  if (!/^[0-9a-f]{64}$/i.test(password)) throw new Error('REDIS_PASSWORD phải là 64 ký tự hexadecimal');

  return { host, port, password };
}

async function startRedis() {
  const config = getRedisConfig();
  if (!config) return;
  if (client) throw new Error('Redis đã được khởi tạo');

  const { createClient } = require('redis');
  client = createClient({
    username: 'app',
    password: config.password,
    socket: {
      host: config.host,
      port: config.port,
      connectTimeout: 5000,
      reconnectStrategy: retries => Math.min(1000 * (retries + 1), 30000),
    },
  });
  client.on('error', () => console.error('[Redis] Kết nối lỗi; đang thử kết nối lại'));
  client.on('ready', () => console.log('[Redis] Đã kết nối'));
  await client.connect();
}

function getRedisClient() {
  if (!client || !client.isReady) throw new Error('Redis chưa sẵn sàng');
  return client;
}

async function stopRedis() {
  if (!client) return;
  const current = client;
  client = undefined;
  if (current.isOpen) await current.close();
}

module.exports = { getRedisConfig, startRedis, getRedisClient, stopRedis };
