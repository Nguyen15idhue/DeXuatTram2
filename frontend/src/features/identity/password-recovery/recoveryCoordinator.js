import { readAuthResponse, authResponseError, isPreAdmissionFailure } from '../authentication/authRetry.js';

export const RECOVERY_STORAGE_KEY = 'tmt.password-recovery.state';
const LOCK_NAME = 'tmt.password-recovery.cookie';
const TIMEOUT_MS = 20000;

export async function recoveryPost(fetcher, action, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetcher(`/api/auth/session/recovery/${action}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-TMT-Session': '1' },
      body: JSON.stringify(body),
    });
    return await readAuthResponse(response);
  } catch {
    throw new Error('Không nhận được phản hồi hợp lệ từ server.');
  } finally {
    clearTimeout(timer);
  }
}

export async function recoveryAvailable(fetcher) {
  const result = await recoveryPost(fetcher, 'state', {});
  if (result.status < 200 || result.status >= 300 || result.payload?.success !== true ||
      typeof result.payload.data?.enabled !== 'boolean') {
    throw authResponseError(result, 'Không thể kiểm tra tính khả dụng khôi phục. Vui lòng thử lại.');
  }
  return result.payload.data.enabled;
}

export function createRecoveryCoordinator({ storage, locks, fetch: fetcher, newRevision }) {
  if (!storage || !locks?.request || !fetcher || !newRevision) throw new Error('Trình duyệt không hỗ trợ khôi phục an toàn.');
  const listeners = new Set();
  const read = () => {
    const raw = storage.getItem(RECOVERY_STORAGE_KEY);
    if (!raw) return null;
    try {
      const state = JSON.parse(raw);
      if (typeof state?.revision !== 'string' || !['CODE', 'VERIFIED', 'CONSUMED', 'UNCERTAIN'].includes(state.stage)) throw new Error();
      return state;
    } catch {
      throw new Error('Không đọc được trạng thái khôi phục.');
    }
  };
  const notify = () => { const state = read(); listeners.forEach(listener => listener(state)); };
  const write = state => {
    if (state) storage.setItem(RECOVERY_STORAGE_KEY, JSON.stringify({ ...state, revision: newRevision() }));
    else storage.removeItem(RECOVERY_STORAGE_KEY);
    notify();
    return read();
  };
  const same = (expected, current = read()) => (expected?.revision || null) === (current?.revision || null);
  const assertCurrent = expected => {
    if (!same(expected)) throw new Error('Yêu cầu khôi phục đã thay đổi ở tab khác. Vui lòng kiểm tra lại.');
  };
  const locked = callback => locks.request(LOCK_NAME, callback);
  const metadata = data => {
    if (!data || typeof data.recoveryId !== 'string' || !data.recoveryId ||
        !Number.isSafeInteger(data.generation) || data.generation < 1 ||
        !['CODE', 'VERIFIED', 'CONSUMED'].includes(data.stage)) {
      throw new Error('Server trả trạng thái khôi phục không hợp lệ.');
    }
    return {
      recoveryId: data.recoveryId, generation: data.generation, stage: data.stage,
      expiresAt: data.expiresAt || null, resendAt: data.resendAt || null,
    };
  };
  const uncertain = (previous, operation) => write({
    stage: 'UNCERTAIN', operation,
    ...(previous?.recoveryId ? { recoveryId: previous.recoveryId, generation: previous.generation } : {}),
    ...(previous?.expiresAt ? { expiresAt: previous.expiresAt } : {}),
    ...(previous?.resendAt ? { resendAt: previous.resendAt } : {}),
  });
  const reconcileLocked = async current => {
    if (!current?.recoveryId) return current;
    let result;
    try {
      result = await recoveryPost(fetcher, 'state', { recoveryId: current.recoveryId });
      assertCurrent(current);
      if (isPreAdmissionFailure(result) || result.status === 503) throw authResponseError(result, 'Không thể kiểm tra trạng thái.');
      if (result.payload?.success === true && result.payload.data?.enabled === true) {
        const next = metadata(result.payload.data);
        if (next.recoveryId !== current.recoveryId) throw new Error();
        return write(next);
      }
    } catch (error) {
      assertCurrent(current);
      if (error.status === 429 || error.status === 503) throw error;
    }
    return uncertain(current, current.operation || 'state');
  };

  return {
    getState: read,
    getRawState: () => storage.getItem(RECOVERY_STORAGE_KEY),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    storageChanged: notify,
    reconcile: () => locked(async () => reconcileLocked(read())),
    restart: expected => locked(async () => { assertCurrent(expected); return write(null); }),
    discardInvalid: expectedRaw => locked(async () => {
      if (storage.getItem(RECOVERY_STORAGE_KEY) !== expectedRaw || expectedRaw === null) {
        throw new Error('Trạng thái đã thay đổi ở tab khác. Vui lòng kiểm tra lại.');
      }
      let invalid = false;
      try { read(); } catch { invalid = true; }
      if (!invalid) throw new Error('Trạng thái đã hợp lệ. Vui lòng kiểm tra lại.');
      return write(null);
    }),
    request: (expected, identifier) => locked(async () => {
      assertCurrent(expected);
      if (expected) throw new Error('Hãy hoàn tất hoặc hủy yêu cầu hiện tại.');
      const pending = uncertain(null, 'request');
      let result;
      try {
        result = await recoveryPost(fetcher, 'request', { identifier });
        assertCurrent(pending);
        if (result.payload?.success === true) return write(metadata(result.payload.data));
      } catch (error) {
        if (!same(pending)) throw error;
        throw new Error('Dịch vụ tạm thời không khả dụng. Chưa rõ yêu cầu đã được ghi nhận hay chưa. Hãy kiểm tra email trước khi bắt đầu lại.');
      }
      if (isPreAdmissionFailure(result)) {
        write(null);
        throw authResponseError(result, 'Không thể ghi nhận yêu cầu.');
      }
      if (result.status >= 400 && result.status < 500) {
        write(null);
        throw authResponseError(result, 'Không thể ghi nhận yêu cầu.');
      }
      throw new Error('Chưa rõ yêu cầu đã được ghi nhận hay chưa. Hãy kiểm tra email trước khi bắt đầu lại.');
    }),
    action: (action, expected, extra = {}) => locked(async () => {
      assertCurrent(expected);
      if (!expected?.recoveryId || expected.stage === 'UNCERTAIN') throw new Error('Hãy kiểm tra lại trạng thái trước khi tiếp tục.');
      const pending = uncertain(expected, action);
      let result;
      try {
        result = await recoveryPost(fetcher, action, { recoveryId: expected.recoveryId, generation: expected.generation, ...extra });
        assertCurrent(pending);
      } catch (error) {
        if (!same(pending)) throw error;
        throw new Error('Dịch vụ tạm thời không khả dụng. Chưa rõ kết quả thao tác. Hãy kiểm tra trạng thái trước khi tiếp tục.');
      }
      if (result.payload?.success === true) {
        if (action === 'cancel') return write(null);
        try {
          const next = metadata(result.payload.data);
          if (next.recoveryId !== expected.recoveryId) throw new Error();
          return write(next);
        } catch {
          throw new Error('Chưa rõ kết quả thao tác. Hãy kiểm tra trạng thái trước khi tiếp tục.');
        }
      }
      if (result.status === 409 || result.payload?.code === 'RECOVERY_ALREADY_COMPLETED') {
        await reconcileLocked(pending);
        throw new Error('Trạng thái đã thay đổi. Vui lòng kiểm tra lại.');
      }
      if (isPreAdmissionFailure(result)) {
        write(expected);
        throw authResponseError(result, 'Không thể xử lý yêu cầu.');
      }
      if (result.status >= 400 && result.status < 500 && result.status !== 401) {
        write(expected);
        throw authResponseError(result, 'Không thể xử lý yêu cầu.');
      }
      throw new Error('Chưa rõ kết quả thao tác. Hãy kiểm tra trạng thái trước khi tiếp tục.');
    }),
  };
}
