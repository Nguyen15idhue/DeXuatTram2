const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateLocalSessionConfig } = require('../src/modules/identity/sessions/localSessionConfig');

test('local session mode fails closed outside a loopback test database', () => {
  const keys = ['AUTH_SESSION_LOCAL_TEST', 'NODE_ENV', 'DB_HOST', 'DB_NAME', 'AUTH_SESSION_TEST_ORIGIN', 'ACCESS_TOKEN_SECRET', 'JWT_SECRET'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    process.env.AUTH_SESSION_LOCAL_TEST = 'false';
    assert.equal(validateLocalSessionConfig(), null);
    Object.assign(process.env, {
      AUTH_SESSION_LOCAL_TEST: 'true',
      NODE_ENV: 'test',
      DB_HOST: '127.0.0.1',
      DB_NAME: 'auth_session_test_1234',
      AUTH_SESSION_TEST_ORIGIN: 'http://localhost:5173',
      ACCESS_TOKEN_SECRET: 'aa'.repeat(32),
      JWT_SECRET: 'test-legacy-secret',
    });
    assert.equal(validateLocalSessionConfig().origin, 'http://localhost:5173');
    process.env.NODE_ENV = 'production';
    assert.throws(validateLocalSessionConfig, /local/);
    process.env.NODE_ENV = 'test';
    process.env.DB_HOST = 'mysql';
    assert.throws(validateLocalSessionConfig, /local/);
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_NAME = 'station_management';
    assert.throws(validateLocalSessionConfig, /local/);
    process.env.DB_NAME = 'auth_session_test_1234';
    process.env.AUTH_SESSION_TEST_ORIGIN = 'http://example.test';
    assert.throws(validateLocalSessionConfig, /loopback/);
    process.env.AUTH_SESSION_TEST_ORIGIN = 'http://localhost:5173/path';
    assert.throws(validateLocalSessionConfig, /loopback/);
    process.env.AUTH_SESSION_TEST_ORIGIN = 'http://localhost:5173';
    process.env.ACCESS_TOKEN_SECRET = 'invalid';
    assert.throws(validateLocalSessionConfig, /ACCESS_TOKEN_SECRET/);
    process.env.ACCESS_TOKEN_SECRET = 'aa'.repeat(32);
    process.env.JWT_SECRET = 'aa'.repeat(32);
    assert.throws(validateLocalSessionConfig, /khác JWT_SECRET/);
  } finally {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
});
