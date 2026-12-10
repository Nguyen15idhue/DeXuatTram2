export async function readAuthResponse(response, now = Date.now()) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    if (response.status !== 429 && response.status !== 503) throw new Error('Server trả phản hồi không hợp lệ.');
    payload = { success: false, code: 'AUTH_RESPONSE_UNAVAILABLE', message: 'Dịch vụ tạm thời không khả dụng. Vui lòng thử lại sau.' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    if (response.status !== 429 && response.status !== 503) throw new Error('Server trả phản hồi không hợp lệ.');
    payload = { success: false, code: 'AUTH_RESPONSE_UNAVAILABLE', message: 'Dịch vụ tạm thời không khả dụng. Vui lòng thử lại sau.' };
  }
  if (response.status === 429 || response.status === 503) {
    const raw = response.headers?.get?.('Retry-After');
    const seconds = raw && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
    const headerTime = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(raw);
    const bodyTime = Date.parse(payload.data?.retryAt);
    const retryAt = Math.max(Number.isFinite(headerTime) ? headerTime : 0, Number.isFinite(bodyTime) ? bodyTime : 0);
    if (retryAt > 0 && retryAt <= 8640000000000000 && Number.isFinite(retryAt)) {
      payload = { ...payload, data: { ...(payload.data || {}), retryAt: new Date(retryAt).toISOString() } };
    }
  }
  return { status: response.status, payload };
}

export function authResponseError(result, fallback) {
  const error = new Error(result.payload?.message || fallback);
  error.code = result.payload?.code;
  error.status = result.status;
  error.retryAt = result.payload?.data?.retryAt;
  return error;
}

export const isPreAdmissionFailure = result =>
  result.status === 429 || (result.status === 503 && result.payload?.code === 'AUTH_PROTECTION_UNAVAILABLE');
