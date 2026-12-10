const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateSessionConfig } = require('../src/modules/identity/sessions/sessionConfig');

test('regular sessions support Docker DBs but require HTTPS or explicit loopback HTTP', () => {
  const keys = ['AUTH_SESSION_ENABLED', 'AUTH_SESSION_LOCAL_TEST', 'AUTH_SESSION_ORIGIN',
    'AUTH_SESSION_ALLOW_HTTP_LOCAL', 'ACCESS_TOKEN_SECRET', 'JWT_SECRET', 'NODE_ENV', 'DB_HOST', 'DB_NAME'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, {
      AUTH_SESSION_ENABLED: 'true', AUTH_SESSION_LOCAL_TEST: 'false',
      AUTH_SESSION_ORIGIN: 'https://app.example.test', AUTH_SESSION_ALLOW_HTTP_LOCAL: 'false',
      ACCESS_TOKEN_SECRET: 'aa'.repeat(32), JWT_SECRET: 'legacy-secret',
      NODE_ENV: 'production', DB_HOST: 'mysql', DB_NAME: 'station_management',
    });
    assert.equal(validateSessionConfig().allowInsecureLocal, false);
    process.env.AUTH_SESSION_ORIGIN = 'http://localhost:5173';
    assert.throws(validateSessionConfig, /HTTPS/);
    process.env.AUTH_SESSION_ALLOW_HTTP_LOCAL = 'true';
    assert.equal(validateSessionConfig().allowInsecureLocal, true);
    for (const origin of ['http://192.168.1.5:5173', 'http://app.example.test', 'https://user:pass@app.example.test',
      'https://app.example.test/path', 'https://app.example.test/']) {
      process.env.AUTH_SESSION_ORIGIN = origin;
      assert.throws(validateSessionConfig, /HTTPS/);
    }
    process.env.AUTH_SESSION_ORIGIN = 'https://app.example.test';
    process.env.AUTH_SESSION_LOCAL_TEST = 'true';
    assert.throws(validateSessionConfig, /đồng thời/);
    process.env.AUTH_SESSION_LOCAL_TEST = 'false';
    process.env.ACCESS_TOKEN_SECRET = 'invalid';
    assert.throws(validateSessionConfig, /ACCESS_TOKEN_SECRET/);
    process.env.ACCESS_TOKEN_SECRET = 'aa'.repeat(32);
    process.env.JWT_SECRET = 'AA'.repeat(32);
    assert.throws(validateSessionConfig, /khác ACCESS_TOKEN_SECRET/);
    process.env.AUTH_SESSION_ENABLED = 'yes';
    assert.throws(validateSessionConfig, /true hoặc false/);
  } finally {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
});
