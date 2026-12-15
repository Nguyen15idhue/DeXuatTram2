import { readAuthResponse, authResponseError, isPreAdmissionFailure } from '../authentication/authRetry.js';

const STORAGE_KEY = 'tmt.local-session.state';
const LOCK_NAME = 'tmt.local-session.cookie';
const ACTIVITY_INTERVAL_MS = 60 * 1000;
const TOKEN_MARGIN_MS = 30 * 1000;
const LOCK_WAIT_MS = 65000;
const REQUEST_TIMEOUT_MS = 20000;
const REFRESH_TIMEOUT_MS = 60000;
const ACTIVITY_TIMEOUT_MS = 60000;
const REFRESH_RETRY_DELAY_MS = 500;
const MAIL_REQUEST_TIMEOUT_MS = 45000;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export class SessionCoordinatorError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = 'SessionCoordinatorError';
    this.code = code;
    this.retryable = retryable;
  }
}

export function createSessionCoordinator({ storage, locks, fetch: request, now = Date.now, newGeneration }) {
  if (!storage || !locks?.request || !request || !newGeneration) {
    throw new SessionCoordinatorError('UNSUPPORTED', 'Trình duyệt không hỗ trợ chế độ thử phiên.');
  }

  let credential = null;
  const tokenSessions = new Map();
  const listeners = new Set();

  function readState() {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    let state;
    try {
      state = JSON.parse(raw);
    } catch {
      throw new SessionCoordinatorError('INVALID_STATE', 'Dữ liệu phiên thử nghiệm không hợp lệ.');
    }
    if (!state || typeof state.generation !== 'string' ||
        !['active', 'signed_out', 'uncertain', 'challenge', 'otp', 'device_selection'].includes(state.status) ||
        (state.status === 'active' && !/^[0-9a-f]{32}$/.test(state.sessionId)) ||
        (state.status === 'challenge' && !/^[0-9a-f]{32}$/.test(state.challengeId)) ||
        (state.status === 'device_selection' &&
          (!/^[0-9a-f]{32}$/.test(state.challengeId || '') || !Array.isArray(state.devices) ||
            state.devices.length !== 3 || state.devices.some(device =>
              !/^[0-9a-f]{32}$/i.test(device.id || '') || typeof device.label !== 'string'))) ||
        (state.status === 'otp' && (!/^[0-9a-f]{32}$/.test(state.challengeId) ||
          !Number.isSafeInteger(state.otpGeneration) || state.otpGeneration < 1 ||
          (state.trustEnabled !== undefined && typeof state.trustEnabled !== 'boolean') ||
          typeof state.maskedEmail !== 'string' || !Number.isFinite(Date.parse(state.expiresAt)) ||
          !Number.isFinite(Date.parse(state.resendAt))))) {
      throw new SessionCoordinatorError('INVALID_STATE', 'Dữ liệu phiên thử nghiệm không hợp lệ.');
    }
    return state;
  }

  function notify() {
    const state = readState();
    if (credential && (state?.status !== 'active' || state.generation !== credential.generation ||
        state.sessionId !== credential.sessionId)) {
      credential = null;
    }
    for (const listener of listeners) listener(state);
  }

  function writeState(state) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      credential = null;
      throw new SessionCoordinatorError('STORAGE_ERROR', 'Không thể lưu trạng thái phiên thử nghiệm.');
    }
    notify();
  }

  function newState(status, fields = {}) {
    return { status, generation: newGeneration(), ...fields };
  }

  async function withLock(callback) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOCK_WAIT_MS);
    try {
      return await locks.request(LOCK_NAME, { signal: controller.signal }, async () => {
        clearTimeout(timer);
        return callback();
      });
    } catch (error) {
      if (error?.name === 'AbortError' && controller.signal.aborted) {
        throw new SessionCoordinatorError('LOCK_TIMEOUT', 'Một tab khác đang xử lý phiên. Vui lòng thử lại.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function post(path, body, accessToken, timeout = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await request(`/api/auth/session/${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-TMT-Session': '1',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(body),
      });
      try {
        return await readAuthResponse(response, now());
      } catch {
        throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả phản hồi phiên không hợp lệ; kết quả thao tác chưa chắc chắn.');
      }
    } catch (error) {
      if (error instanceof SessionCoordinatorError) throw error;
      throw new SessionCoordinatorError('NETWORK_ERROR', 'Không nhận được phản hồi từ server; kết quả thao tác chưa chắc chắn.');
    } finally {
      clearTimeout(timer);
    }
  }

  function retryableRefreshError(error) {
    return error instanceof SessionCoordinatorError &&
      ['NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code);
  }

  async function postRefresh(sessionId) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await post('refresh', { sessionId }, undefined, REFRESH_TIMEOUT_MS);
        if (attempt === 0 && [500, 502, 504].includes(result.status)) {
          await wait(REFRESH_RETRY_DELAY_MS);
          continue;
        }
        return result;
      } catch (error) {
        if (attempt === 0 && retryableRefreshError(error)) {
          await wait(REFRESH_RETRY_DELAY_MS);
          continue;
        }
        throw error;
      }
    }
  }

  function assertCurrent(expected) {
    const state = readState();
    if (!expected || !state || state.status !== 'active' || state.generation !== expected.generation ||
        state.sessionId !== expected.sessionId) {
      throw new SessionCoordinatorError('SESSION_CHANGED', 'Phiên đã thay đổi ở tab khác.');
    }
    return state;
  }

  function resumeActiveState(current) {
    if (!current || current.status !== 'uncertain' || !current.sessionId) {
      throw new SessionCoordinatorError('SESSION_CHANGED', 'Không có phiên cần khôi phục.');
    }
    const active = newState('active', { sessionId: current.sessionId, lastActivity: 0 });
    writeState(active);
    return active;
  }

  async function resumeSession(expected) {
    return withLock(async () => {
      const current = readState();
      if (!expected || !current || current.status !== 'uncertain' ||
          current.generation !== expected.generation || current.sessionId !== expected.sessionId) {
        throw new SessionCoordinatorError('SESSION_CHANGED', 'Phiên đã thay đổi ở tab khác.');
      }
      return resumeActiveState(current);
    });
  }

  function acceptCredential(data, state) {
    if (!data || typeof data.accessToken !== 'string' || !data.accessToken ||
        data.sessionId !== state.sessionId || !Number.isFinite(data.expiresIn) || data.expiresIn <= 0) {
      throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả dữ liệu phiên không hợp lệ.');
    }
    credential = {
      token: data.accessToken,
      sessionId: state.sessionId,
      generation: state.generation,
      expiresAt: now() + data.expiresIn * 1000,
    };
    tokenSessions.set(data.accessToken, { status: 'active', generation: state.generation, sessionId: state.sessionId });
    if (tokenSessions.size > 64) tokenSessions.delete(tokenSessions.keys().next().value);
    return credential.token;
  }

  function acceptOtp(data) {
    if (!data || !/^[0-9a-f]{32}$/.test(data.challengeId || '') ||
        !Number.isSafeInteger(data.generation) || data.generation < 1 ||
        (data.trustEnabled !== undefined && typeof data.trustEnabled !== 'boolean') ||
        typeof data.maskedEmail !== 'string' || !Number.isFinite(Date.parse(data.expiresAt)) ||
        !Number.isFinite(Date.parse(data.resendAt))) {
      throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả chứng thực OTP không hợp lệ.');
    }
    writeState(newState('otp', {
      challengeId: data.challengeId, otpGeneration: data.generation,
      maskedEmail: data.maskedEmail, expiresAt: data.expiresAt, resendAt: data.resendAt,
      trustEnabled: data.trustEnabled !== false,
    }));
  }

  function acceptAuthResult(result) {
    if ((result.payload?.code === 'OTP_REQUIRED' && result.status === 403) ||
        (result.payload?.code === 'OTP_SEND_FAILED' && result.status === 503)) {
      acceptOtp(result.payload.data);
      return result.payload;
    }
    if (result.payload?.code === 'PASSWORD_CHANGE_REQUIRED' && result.payload?.data?.challengeId) {
      const challengeId = result.payload.data.challengeId;
      if (!/^[0-9a-f]{32}$/.test(challengeId)) {
        throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả chứng thực đổi mật khẩu không hợp lệ.');
      }
      writeState(newState('challenge', { challengeId }));
      return result.payload;
    }
    if (result.status === 409 && result.payload?.code === 'DEVICE_LIMIT_REACHED' &&
        /^[0-9a-f]{32}$/.test(result.payload?.data?.challengeId || '') &&
        Array.isArray(result.payload.data.devices) && result.payload.data.devices.length === 3 &&
        result.payload.data.devices.every(device =>
          /^[0-9a-f]{32}$/i.test(device.id || '') && typeof device.label === 'string')) {
      writeState(newState('device_selection', {
        challengeId: result.payload.data.challengeId,
        devices: result.payload.data.devices,
        expiresAt: new Date(now() + Number(result.payload.data.expiresIn || 600) * 1000).toISOString(),
      }));
      return result.payload;
    }
    if (result.status >= 200 && result.status < 300 && result.payload?.success === true) {
      const sessionId = result.payload.data?.sessionId;
      if (!/^[0-9a-f]{32}$/.test(sessionId || '')) {
        throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả ID phiên không hợp lệ.');
      }
      const active = newState('active', { sessionId, lastActivity: 0 });
      const token = acceptCredential(result.payload.data, active);
      writeState(active);
      return { ...result.payload, data: { ...result.payload.data, accessToken: token } };
    }
    return null;
  }

  async function authenticate(path, body) {
    return withLock(async () => {
      let current = readState();
      if (current?.status === 'active') {
        throw new SessionCoordinatorError('SESSION_ACTIVE', 'Hãy đăng xuất phiên hiện tại trước khi đổi tài khoản.');
      }
      if (current?.status === 'otp') {
        throw new SessionCoordinatorError('CHALLENGE_ACTIVE', 'Hãy hoàn tất hoặc hủy yêu cầu OTP hiện tại.');
      }
      // Trạng thái đăng xuất cũ chưa được xác nhận không được chặn đăng nhập.
      // Thu hồi best-effort rồi bỏ trạng thái cũ để người dùng tiếp tục được.
      if (current?.pendingLogout) {
        const staleSessionId = current.pendingLogout;
        try {
          await post('logout', { sessionId: staleSessionId });
        } catch (error) {
          console.warn('[Session] Không thu hồi được phiên cũ trước khi đăng nhập:', error?.code, error?.message);
        }
        writeState(newState('signed_out'));
        current = null;
      }
      // Phiên cũ từng bị hạ xuống uncertain (lỗi refresh tạm thời) được khôi phục,
      // không thu hồi để tránh mất phiên đang còn hợp lệ.
      if (current?.status === 'uncertain' && current.sessionId) {
        resumeActiveState(current);
        throw new SessionCoordinatorError('SESSION_ACTIVE', 'Phiên đang được khôi phục. Vui lòng chờ trong giây lát.');
      }
      const attempt = newState('uncertain');
      credential = null;
      writeState(attempt);
      const result = await post(path, body, undefined, MAIL_REQUEST_TIMEOUT_MS);
      const accepted = acceptAuthResult(result);
      if (accepted) return accepted;
      if (isPreAdmissionFailure(result)) {
        writeState(current || newState('signed_out'));
        return result.payload;
      }
      if (result.status >= 400 && result.status < 500) {
        writeState(newState('signed_out'));
        return result.payload;
      }
      if (result.status === 503 && result.payload?.code === 'AUTH_RESPONSE_UNAVAILABLE') {
        return { ...result.payload, message: 'Dịch vụ tạm thời không khả dụng; kết quả xác thực chưa chắc chắn. Vui lòng kiểm tra trước khi thử lại.' };
      }
      const message = result.status >= 500
        ? 'Server không thể xử lý yêu cầu xác thực; kết quả chưa chắc chắn. Vui lòng kiểm tra trước khi thử lại.'
        : 'Server trả phản hồi xác thực không hợp lệ; kết quả chưa chắc chắn. Vui lòng kiểm tra trước khi thử lại.';
      throw new SessionCoordinatorError('UNCERTAIN', message);
    });
  }

  function assertOtp(expected) {
    const current = readState();
    if (!expected || expected.status !== 'otp' || current?.status !== 'otp' ||
        current.generation !== expected.generation || current.challengeId !== expected.challengeId ||
        current.otpGeneration !== expected.otpGeneration) {
      throw new SessionCoordinatorError('CHALLENGE_CHANGED', 'Yêu cầu OTP đã thay đổi ở tab khác.');
    }
    return current;
  }

  async function otpAction(action, expected, extra = {}) {
    return withLock(async () => {
      const current = assertOtp(expected);
      const result = await post(`otp/${action}`, {
        challengeId: current.challengeId, generation: current.otpGeneration, ...extra,
        ...(action === 'verify' && current.trustEnabled === false ? { trustBrowser: false } : {}),
      }, undefined, action === 'resend' ? MAIL_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
      assertOtp(current);
      if (action === 'cancel' && result.status === 200 && result.payload?.success === true) {
        writeState(newState('signed_out'));
        return result.payload;
      }

      if (action === 'verify' || action === 'resend') {
        const accepted = acceptAuthResult(result);
        if (accepted) return accepted;
      }
      return result.payload;
    });
  }

  async function completeDeviceLogin(expected, deviceId) {
    return withLock(async () => {
      const current = readState();
      if (!expected || current?.status !== 'device_selection' ||
          current.generation !== expected.generation || current.challengeId !== expected.challengeId ||
          !current.devices.some(device => device.id === deviceId)) {
        throw new SessionCoordinatorError('CHALLENGE_CHANGED', 'Yêu cầu chọn thiết bị đã thay đổi. Vui lòng đăng nhập lại.');
      }
      const result = await post('device-login/complete', {
        challengeId: current.challengeId, deviceId,
      }, undefined, MAIL_REQUEST_TIMEOUT_MS);
      if (result.status === 401) {
        writeState(newState('signed_out'));
        return result.payload;
      }
      const accepted = acceptAuthResult(result);
      return accepted || result.payload;
    });
  }

  async function cancelDeviceLogin(expected) {
    return withLock(async () => {
      const current = readState();
      if (!expected || current?.status !== 'device_selection' ||
          current.generation !== expected.generation || current.challengeId !== expected.challengeId) {
        throw new SessionCoordinatorError('CHALLENGE_CHANGED', 'Yêu cầu chọn thiết bị đã thay đổi.');
      }
      const result = await post('device-login/cancel', { challengeId: current.challengeId });
      if ((result.status === 200 && result.payload?.success === true) || result.status === 401) {
        writeState(newState('signed_out'));
      }
      return result.payload;
    });
  }

  async function refreshLocked(expected, marginMs = TOKEN_MARGIN_MS, quiet = false) {
    const current = expected ? assertCurrent(expected) : readState();
    if (!current || current.status !== 'active') {
      throw new SessionCoordinatorError('SESSION_INVALID', 'Không có phiên để khôi phục.');
    }
    const margin = Number.isFinite(marginMs) && marginMs >= 0 ? marginMs : TOKEN_MARGIN_MS;
    if (credential && credential.generation === current.generation &&
        credential.sessionId === current.sessionId &&
        credential.expiresAt - margin > now()) return credential.token;
    let result;
    try {
      result = await postRefresh(current.sessionId);
    } catch (error) {
      assertCurrent(current);
      error.retryable = true;
      throw error;
    }
    assertCurrent(current);
    if (result.status === 429 || result.status === 503) {
      throw authResponseError(result, 'Không thể làm mới phiên. Vui lòng thử lại sau.');
    }
    if (result.payload?.code === 'PASSWORD_CHANGE_REQUIRED') {
      writeState(newState('signed_out', { reason: 'PASSWORD_CHANGE_REQUIRED' }));
      throw new SessionCoordinatorError('PASSWORD_CHANGE_REQUIRED', 'Mật khẩu đã hết hạn. Vui lòng đăng nhập để đổi mật khẩu.');
    }
    if (result.status === 401) {
      const code = result.payload?.code === 'DEVICE_SESSION_CONFLICT'
        ? 'DEVICE_SESSION_CONFLICT' : 'SESSION_INVALID';
      writeState(newState('signed_out', { reason: code }));
      throw new SessionCoordinatorError(code, result.payload?.message || 'Phiên không hợp lệ hoặc đã hết hạn.');
    }
    if (result.status !== 200 || result.payload?.success !== true) {
      throw new SessionCoordinatorError(
        'UNCERTAIN',
        result.payload?.message || 'Không xác định được kết quả làm mới phiên.',
        { retryable: true }
      );
    }
    try {
      const token = acceptCredential(result.payload.data, current);
      notify();
      return token;
    } catch (error) {
      assertCurrent(current);
      error.retryable = true;
      throw error;
    }
  }

  async function refresh(expected, marginMs, quiet) {
    return withLock(() => refreshLocked(expected, marginMs, quiet));
  }

  async function observeAuthFailure(expected, token, code, message) {
    return withLock(async () => {
      assertCurrent(expected);
      if (code === 'ACCESS_TOKEN_INVALID') {
        if (credential?.token === token) {
          credential = null;
          notify();
        }
      } else if (code === 'SESSION_INVALID' || code === 'PASSWORD_CHANGE_REQUIRED' ||
          code === 'DEVICE_SESSION_CONFLICT') {
        writeState(newState('signed_out', { reason: code }));
      }
      throw new SessionCoordinatorError(code, message || 'Không thể xác thực phiên.');
    });
  }

  async function activity(expected) {
    const initial = assertCurrent(expected);
    const elapsed = now() - initial.lastActivity;
    if (initial.lastActivity && elapsed >= 0 && elapsed < ACTIVITY_INTERVAL_MS) return false;
    return withLock(async () => {
      let current = assertCurrent(expected);
      const elapsed = now() - current.lastActivity;
      if (current.lastActivity && elapsed >= 0 && elapsed < ACTIVITY_INTERVAL_MS) return false;
      const token = await refreshLocked(expected);
      current = assertCurrent(expected);
      let result;
      try {
        result = await post('activity', {}, token, ACTIVITY_TIMEOUT_MS);
      } catch (error) {
        assertCurrent(current);
        error.retryable = true;
        throw error;
      }
      assertCurrent(current);
      if (result.payload?.code === 'ACCESS_TOKEN_INVALID') {
        credential = null;
        notify();
        throw new SessionCoordinatorError('ACCESS_TOKEN_INVALID', 'Không xác nhận được hoạt động. Vui lòng tương tác lại để làm mới phiên.');
      }
      if (result.status === 429 || result.status === 503) {
        throw authResponseError(result, 'Không thể ghi nhận hoạt động. Vui lòng thử lại sau.');
      }
      if (result.status === 401 || result.payload?.code === 'PASSWORD_CHANGE_REQUIRED') {
        const code = result.payload?.code === 'DEVICE_SESSION_CONFLICT'
          ? 'DEVICE_SESSION_CONFLICT'
          : result.payload?.code === 'PASSWORD_CHANGE_REQUIRED' ? 'PASSWORD_CHANGE_REQUIRED' : 'SESSION_INVALID';
        writeState(newState('signed_out', {
          reason: code,
        }));
        throw new SessionCoordinatorError(code, result.payload?.message || 'Phiên đã hết hạn.');
      }
      if (result.status !== 200 || result.payload?.success !== true) {
        throw new SessionCoordinatorError(
          'UNCERTAIN',
          result.payload?.message || 'Không xác định được kết quả ghi nhận hoạt động.',
          { retryable: true }
        );
      }
      writeState({ ...current, lastActivity: now() });
      return true;
    });
  }

  async function logout(expected, { alreadyRevoked = false } = {}) {
    return withLock(async () => {
      const current = readState();
      if (!expected || !current || current.status !== expected.status ||
          current.generation !== expected.generation || current.sessionId !== expected.sessionId ||
          current.pendingLogout !== expected.pendingLogout) {
        throw new SessionCoordinatorError('SESSION_CHANGED', 'Phiên đã thay đổi ở tab khác.');
      }
      credential = null;
      const sessionId = current?.status === 'active' || current?.status === 'uncertain'
        ? current.sessionId : current?.pendingLogout;
      if (!sessionId) {
        writeState(newState('signed_out'));
        return { success: true, confirmed: true };
      }
      // Kết thúc cục bộ ngay: đăng xuất không được giữ trạng thái treo làm chặn lần đăng nhập sau.
      writeState(newState('signed_out'));
      try {
        const result = await post('logout', { sessionId });
        if (result.status === 200 && result.payload?.success === true) {
          return { success: true, confirmed: true };
        }
        if (result.status === 401) {
          // Server không còn phiên này (hết hạn, đã bị xóa) hoặc cookie không khớp: đã đăng xuất trên trình duyệt.
          return { success: true, confirmed: true, alreadyRevoked: true };
        }
        return {
          success: true,
          confirmed: false,
          message: result.payload?.message || 'Server chưa xác nhận thu hồi phiên.',
        };
      } catch (error) {
        return { success: true, confirmed: false, alreadyRevoked, message: `${error.message} Phiên đã được đăng xuất trên trình duyệt này.` };
      }
    });
  }

  async function abandonPendingLogout(expected) {
    return withLock(async () => {
      const current = readState();
      if (!expected || !current || current.generation !== expected.generation ||
          current.status !== expected.status || current.sessionId !== expected.sessionId ||
          current.pendingLogout !== expected.pendingLogout) {
        throw new SessionCoordinatorError('SESSION_CHANGED', 'Phiên đã thay đổi ở tab khác.');
      }
      if (!(current.status === 'signed_out' && current.pendingLogout) &&
          !(current.status === 'uncertain' && current.sessionId)) {
        throw new SessionCoordinatorError('SESSION_CHANGED', 'Không có trạng thái đăng xuất cần bỏ.');
      }
      credential = null;
      tokenSessions.clear();
      writeState(newState('signed_out', { reason: 'LOGOUT_ABANDONED' }));
      return { success: true };
    });
  }

  async function changeExpiredPassword(challengeId, password) {
    return withLock(async () => {
      const state = readState();
      if (state?.status !== 'challenge' || state.challengeId !== challengeId) {
        throw new SessionCoordinatorError('CHALLENGE_CHANGED', 'Yêu cầu đổi mật khẩu đã thay đổi. Vui lòng đăng nhập lại.');
      }
      let result;
      try {
        result = await post('change-expired-password', { challengeId, new_password: password });
      } catch (error) {
        writeState(newState('uncertain'));
        throw error;
      }
      if (result.status === 200 && result.payload?.success === true) writeState(newState('signed_out'));
      else if (result.status === 401 || result.status === 409) writeState(newState('signed_out'));
      else if (result.status >= 500 && !isPreAdmissionFailure(result)) writeState(newState('uncertain'));
      return result.payload;
    });
  }

  return {
    login: (identifier, password, remember) => authenticate('login', { email: identifier, password, remember }),
    register: (full_name, email, phone, password) => authenticate('register', { full_name, email, phone, password }),
    verifyOtp: (expected, code, trustBrowser) => otpAction('verify', expected, { code, trustBrowser }),
    completeDeviceLogin,
    cancelDeviceLogin,
    resendOtp: expected => otpAction('resend', expected),
    cancelOtp: expected => otpAction('cancel', expected),
    abandonOtp: expected => withLock(async () => {
      assertOtp(expected);
      writeState(newState('signed_out'));
    }),
    refresh,
    activity,
    resumeSession,
    logout,
    abandonPendingLogout,
    changeExpiredPassword,
    getState: readState,
    waitForStableState: async signal => locks.request(LOCK_NAME, { signal }, () => readState()),
    getToken: () => credential?.token || null,
    sessionForToken(token) {
      const expected = tokenSessions.get(token);
      assertCurrent(expected);
      return expected;
    },
    assertCurrent,
    observeAuthFailure,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    storageChanged: notify,
  };
}

export { STORAGE_KEY };
