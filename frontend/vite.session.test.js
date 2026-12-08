import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from 'vite';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const configFile = fileURLToPath(new URL('./vite.config.js', import.meta.url));

test('local session proxy is opt-in and rejects unsafe configurations', async () => {
  const previousTarget = process.env.SESSION_LOCAL_PROXY_TARGET;
  const previousApi = process.env.VITE_API_URL;
  const previousFlag = process.env.VITE_LOCAL_SESSION_TEST;
  const previousManual = process.env.VITE_LOCAL_SESSION_MANUAL;
  const previousRegular = process.env.VITE_AUTH_SESSION_ENABLED;
  try {
    delete process.env.SESSION_LOCAL_PROXY_TARGET;
    delete process.env.VITE_API_URL;
    process.env.VITE_LOCAL_SESSION_TEST = 'false';
    process.env.VITE_LOCAL_SESSION_MANUAL = 'false';
    process.env.VITE_AUTH_SESSION_ENABLED = 'false';
    let config = await resolveConfig({ configFile }, 'serve', 'development');
    assert.equal(config.server.proxy['/api'].target, 'http://backend:3000');

    process.env.VITE_LOCAL_SESSION_TEST = 'true';
    await assert.rejects(resolveConfig({ configFile }, 'serve', 'development'), /proxy loopback/);
    await assert.rejects(resolveConfig({ configFile }, 'build', 'production'), /chế độ phiên thử nghiệm|Chế độ phiên thử nghiệm/);
    process.env.SESSION_LOCAL_PROXY_TARGET = 'http://127.0.0.1:3101';
    process.env.VITE_API_URL = '/api';
    config = await resolveConfig({ configFile }, 'serve', 'development');
    assert.equal(config.server.host, '127.0.0.1');
    assert.deepEqual(config.server.allowedHosts, []);
    assert.equal(config.server.proxy['/api'].target, process.env.SESSION_LOCAL_PROXY_TARGET);
    await assert.rejects(resolveConfig({ configFile, server: { host: '0.0.0.0' } }, 'serve', 'development'), /chỉ lắng nghe/);
    await assert.rejects(resolveConfig({ configFile }, 'build', 'production'), /chỉ dùng Vite local/);

    process.env.SESSION_LOCAL_PROXY_TARGET = 'http://example.test:3101';
    await assert.rejects(resolveConfig({ configFile }, 'serve', 'development'), /loopback/);
    process.env.SESSION_LOCAL_PROXY_TARGET = 'http://127.0.0.1:3101';
    process.env.VITE_API_URL = 'http://localhost:3101/api';
    await assert.rejects(resolveConfig({ configFile }, 'serve', 'development'), /API \/api/);
    process.env.VITE_API_URL = '/api';
    process.env.VITE_LOCAL_SESSION_TEST = 'yes';
    await assert.rejects(resolveConfig({ configFile }, 'serve', 'development'), /chỉ nhận true hoặc false/);
    process.env.VITE_LOCAL_SESSION_TEST = 'false';
    process.env.VITE_LOCAL_SESSION_MANUAL = 'true';
    await assert.rejects(resolveConfig({ configFile }, 'serve', 'development'), /cần bật chế độ phiên/);
    process.env.VITE_LOCAL_SESSION_TEST = 'true';
    config = await resolveConfig({ configFile }, 'serve', 'development');
    assert.equal(config.env.VITE_LOCAL_SESSION_MANUAL, 'true');
    await assert.rejects(resolveConfig({ configFile }, 'build', 'production'), /chỉ dùng Vite local/);
  } finally {
    if (previousTarget === undefined) delete process.env.SESSION_LOCAL_PROXY_TARGET;
    else process.env.SESSION_LOCAL_PROXY_TARGET = previousTarget;
    if (previousApi === undefined) delete process.env.VITE_API_URL;
    else process.env.VITE_API_URL = previousApi;
    if (previousFlag === undefined) delete process.env.VITE_LOCAL_SESSION_TEST;
    else process.env.VITE_LOCAL_SESSION_TEST = previousFlag;
    if (previousManual === undefined) delete process.env.VITE_LOCAL_SESSION_MANUAL;
    else process.env.VITE_LOCAL_SESSION_MANUAL = previousManual;
    if (previousRegular === undefined) delete process.env.VITE_AUTH_SESSION_ENABLED;
    else process.env.VITE_AUTH_SESSION_ENABLED = previousRegular;
  }
});

test('regular sessions can be built for production without the isolated test switches', async () => {
  const envDir = mkdtempSync(join(tmpdir(), 'session-vite-test-'));
  const keys = ['SESSION_LOCAL_PROXY_TARGET', 'VITE_API_URL', 'VITE_AUTH_SESSION_ENABLED',
    'VITE_LOCAL_SESSION_TEST', 'VITE_LOCAL_SESSION_MANUAL'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    delete process.env.SESSION_LOCAL_PROXY_TARGET;
    Object.assign(process.env, {
      VITE_API_URL: '/api', VITE_AUTH_SESSION_ENABLED: 'true',
      VITE_LOCAL_SESSION_TEST: 'false', VITE_LOCAL_SESSION_MANUAL: 'false',
    });
    const config = await resolveConfig({ configFile, envDir }, 'build', 'production');
    assert.equal(config.env.VITE_AUTH_SESSION_ENABLED, 'true');
    process.env.VITE_LOCAL_SESSION_TEST = 'true';
    await assert.rejects(resolveConfig({ configFile, envDir }, 'build', 'production'), /Phiên chính thức/);
    process.env.VITE_LOCAL_SESSION_TEST = 'false';
    process.env.VITE_API_URL = 'https://other.example.test/api';
    await assert.rejects(resolveConfig({ configFile, envDir }, 'build', 'production'), /Phiên chính thức/);
  } finally {
    rmdirSync(envDir);
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
