const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createClient } = require('redis');
const { startRedis, getRedisClient, getRedisConfig, stopRedis } = require('../src/platform/redis/client');

test('Redis yêu cầu xác thực, giới hạn quyền và hỗ trợ đọc ghi', { skip: process.env.RUN_SECURITY_REDIS_TEST !== '1' }, async () => {
  const config = getRedisConfig();
  assert.ok(config, 'Cần bật Redis để chạy kiểm thử');
  const wrongClient = createClient({
    username: 'app',
    password: '0'.repeat(64) === config.password ? '1'.repeat(64) : '0'.repeat(64),
    socket: { host: config.host, port: config.port, connectTimeout: 5000, reconnectStrategy: false },
  });
  wrongClient.on('error', () => {});
  await assert.rejects(wrongClient.connect());
  if (wrongClient.isOpen) await wrongClient.close();

  await startRedis();
  const client = getRedisClient();
  const key = `security-test:${randomUUID()}`;
  try {
    assert.equal(await client.ping(), 'PONG');
    assert.equal(await client.set(key, 'value', { EX: 30, NX: true }), 'OK');
    assert.equal(await client.get(key), 'value');
    assert.ok(await client.ttl(key) > 0);
    await assert.rejects(client.sendCommand(['CONFIG', 'GET', '*']), /NOPERM/);
  } finally {
    if (client.isReady) await client.del(key);
    await stopRedis();
  }
  assert.throws(() => getRedisClient(), /chưa sẵn sàng/);
});
