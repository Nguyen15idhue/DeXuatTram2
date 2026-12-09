import { API_URL } from '../services/api';

const INVALID_URL = 'Đường dẫn tệp không hợp lệ';
const UNKNOWN_FILE_ORIGIN = 'Không thể xác minh nguồn của đường dẫn tệp cũ';

export function resolveFileUrl(value) {
  if (!value) return { url: null, isApi: false, error: INVALID_URL };
  const api = new URL(API_URL, window.location.origin);
  let url;
  try {
    url = new URL(value, window.location.origin);
  } catch {
    return { url: null, isApi: false, error: INVALID_URL };
  }
  if (!['http:', 'https:', 'blob:', 'data:'].includes(url.protocol) || url.username || url.password) {
    return { url: null, isApi: false, error: INVALID_URL };
  }
  const prefix = api.pathname.replace(/\/+$/, '');
  const isApi = [api.origin, window.location.origin].includes(url.origin) &&
    (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
  if (isApi) {
    url.searchParams.delete('token');
    return { url: url.href, isApi: true, error: null };
  }
  if (['http:', 'https:'].includes(url.protocol) && /\/(?:api\/)?files\/\d+\/(?:image|preview|download)\/?$/i.test(url.pathname)) {
    return { url: null, isApi: false, error: UNKNOWN_FILE_ORIGIN };
  }
  return { url: value, isApi: false, error: null };
}

export function getTrustedApiUrl(value) {
  const result = resolveFileUrl(value);
  return result.isApi ? result.url : null;
}

export function resolveFileRequestUrl(file, action = 'download') {
  const source = file?.url || file?.link;
  const resolved = source ? resolveFileUrl(source) : null;
  if (resolved?.error) return resolved;
  if (file?.id && (!source || resolved.isApi)) {
    return resolveFileUrl(`${API_URL}/files/${encodeURIComponent(file.id)}/${action}`);
  }
  return resolved || { url: null, isApi: false, error: INVALID_URL };
}

export function getFileRequestUrl(file, action = 'download') {
  const result = resolveFileRequestUrl(file, action);
  if (result.error) throw new Error(result.error);
  return result.url;
}

export function getFileRequestHeaders(url, token) {
  return token && getTrustedApiUrl(url) ? { Authorization: `Bearer ${token}` } : {};
}
