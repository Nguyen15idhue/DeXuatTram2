function isLocalSessionEnabled() {
  return process.env.AUTH_SESSION_LOCAL_TEST === 'true';
}

function validateLocalSessionConfig() {
  if (!isLocalSessionEnabled()) return null;
  if (!['development', 'test'].includes(process.env.NODE_ENV) ||
      !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST) ||
      !/^auth_session_test_[a-z0-9]+$/.test(process.env.DB_NAME || '')) {
    throw new Error('Phiên thử nghiệm chỉ được bật trong môi trường local với DB auth_session_test_*');
  }
  const origin = process.env.AUTH_SESSION_TEST_ORIGIN;
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('AUTH_SESSION_TEST_ORIGIN không hợp lệ');
  }
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('AUTH_SESSION_TEST_ORIGIN phải là origin loopback');
  }
  if (!/^[0-9a-f]{64}$/i.test(process.env.ACCESS_TOKEN_SECRET || '')) {
    throw new Error('ACCESS_TOKEN_SECRET phải gồm 64 ký tự hexadecimal');
  }
  if ((process.env.JWT_SECRET || '').toLowerCase() === process.env.ACCESS_TOKEN_SECRET.toLowerCase()) {
    throw new Error('ACCESS_TOKEN_SECRET phải khác JWT_SECRET');
  }
  return { origin, secret: process.env.ACCESS_TOKEN_SECRET, allowInsecureLocal: true };
}

module.exports = { isLocalSessionEnabled, validateLocalSessionConfig };
