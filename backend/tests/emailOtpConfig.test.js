const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getEmailOtpConfig } = require('../src/modules/identity/credentials/emailOtpConfig');

const valid = {
  AUTH_SESSION_ENABLED: 'true',
  AUTH_EMAIL_OTP_ENABLED: 'true',
  AUTH_BROWSER_TRUST_ENABLED: 'true',
  OTP_HMAC_SECRET: 'a'.repeat(64),
  JWT_SECRET: 'b'.repeat(64),
  ACCESS_TOKEN_SECRET: 'c'.repeat(64),
  MAIL_ENABLED: 'true',
  SMTP_USER: 'sender@example.test',
  SMTP_PASSWORD: 'dummy',
};

test('OTP configuration requires valid independent keys, session and mail', () => {
  assert.equal(getEmailOtpConfig({}), null);
  assert.equal(getEmailOtpConfig(valid).trustEnabled, true);
  for (const changes of [
    { AUTH_EMAIL_OTP_ENABLED: 'invalid' },
    { AUTH_BROWSER_TRUST_ENABLED: 'invalid' },
    { AUTH_SESSION_ENABLED: 'false' },
    { OTP_HMAC_SECRET: 'abc' },
    { OTP_HMAC_SECRET: valid.JWT_SECRET },
    { OTP_HMAC_SECRET: valid.ACCESS_TOKEN_SECRET },
    { MAIL_ENABLED: 'false' },
    { SMTP_USER: 'invalid' },
    { SMTP_PASSWORD: '' },
    { AUTH_EMAIL_OTP_ENABLED: 'false', AUTH_BROWSER_TRUST_ENABLED: 'true' },
  ]) {
    assert.throws(() => getEmailOtpConfig({ ...valid, ...changes }));
  }
  assert.equal(getEmailOtpConfig({ ...valid, AUTH_EMAIL_OTP_ENABLED: 'false', AUTH_BROWSER_TRUST_ENABLED: 'false' }), null);
});
