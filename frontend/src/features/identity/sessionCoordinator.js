const STORAGE_KEY = 'tmt.local-session.state';
const LOCK_NAME = 'tmt.local-session.cookie';
const ACTIVITY_INTERVAL_MS = 60 * 1000;
const TOKEN_MARGIN_MS = 30 * 1000;
const LOCK_WAIT_MS = 15000;
const REQUEST_TIMEOUT_MS = 20000;

export class SessionCoordinatorError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SessionCoordinatorError';
    this.code = code;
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
        !['active', 'signed_out', 'uncertain', 'challenge'].includes(state.status) ||
        (state.status === 'active' && !/^[0-9a-f]{32}$/.test(state.sessionId)) ||
        (state.status === 'challenge' && !/^[0-9a-f]{32}$/.test(state.challengeId))) {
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

  async function post(path, body, accessToken) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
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
      let payload;
      try {
        payload = await response.json();
      } catch {
        throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả phản hồi phiên không hợp lệ.');
      }
      return { status: response.status, payload };
    } catch (error) {
      if (error instanceof SessionCoordinatorError) throw error;
      throw new SessionCoordinatorError('NETWORK_ERROR', 'Không nhận được phản hồi từ server; kết quả thao tác chưa chắc chắn.');
    } finally {
      clearTimeout(timer);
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

  async function authenticate(path, body) {
    return withLock(async () => {
      const current = readState();
      if (current?.status === 'active') {
        throw new SessionCoordinatorError('SESSION_ACTIVE', 'Hãy đăng xuất phiên hiện tại trước khi đổi tài khoản.');
      }
      if (current?.pendingLogout || (current?.status === 'uncertain' && current.sessionId)) {
        throw new SessionCoordinatorError('LOGOUT_UNCONFIRMED', 'Server chưa xác nhận đăng xuất. Hãy thử đăng xuất lại.');
      }
      const attempt = newState('uncertain');
      credential = null;
      writeState(attempt);
      const result = await post(path, body);
      if (result.payload?.code === 'PASSWORD_CHANGE_REQUIRED' && result.payload?.data?.challengeId) {
        const challengeId = result.payload.data.challengeId;
        if (!/^[0-9a-f]{32}$/.test(challengeId)) {
          throw new SessionCoordinatorError('INVALID_RESPONSE', 'Server trả chứng thực đổi mật khẩu không hợp lệ.');
        }
        writeState(newState('challenge', { challengeId }));
        return result.payload;
      }
      if (result.status >= 400 && result.status < 500) {
        writeState(newState('signed_out'));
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
      throw new SessionCoordinatorError('UNCERTAIN', 'Không xác định được kết quả đăng nhập. Vui lòng đăng nhập lại.');
    });
  }

  async function refreshLocked(expected) {
    const current = expected ? assertCurrent(expected) : readState();
    if (!current || current.status !== 'active') {
      throw new SessionCoordinatorError('SESSION_INVALID', 'Không có phiên để khôi phục.');
    }
    if (credential && credential.generation === current.generation &&
        credential.sessionId === current.sessionId &&
        credential.expiresAt - TOKEN_MARGIN_MS > now()) return credential.token;
    let result;
    try {
      result = await post('refresh', { sessionId: current.sessionId });
    } catch (error) {
      assertCurrent(current);
      writeState(newState('uncertain', { sessionId: current.sessionId }));
      throw error;
    }
    assertCurrent(current);
    if (result.payload?.code === 'PASSWORD_CHANGE_REQUIRED') {
      writeState(newState('signed_out', { reason: 'PASSWORD_CHANGE_REQUIRED' }));
      throw new SessionCoordinatorError('PASSWORD_CHANGE_REQUIRED', 'Mật khẩu đã hết hạn. Vui lòng đăng nhập để đổi mật khẩu.');
    }
    if (result.status === 401) {
      writeState(newState('signed_out', { reason: 'SESSION_INVALID' }));
      throw new SessionCoordinatorError('SESSION_INVALID', 'Phiên không hợp lệ hoặc đã hết hạn.');
    }
    if (result.status !== 200 || result.payload?.success !== true) {
      writeState(newState('uncertain', { sessionId: current.sessionId }));
      throw new SessionCoordinatorError('UNCERTAIN', result.payload?.message || 'Không xác định được kết quả làm mới phiên.');
    }
    try {
      const token = acceptCredential(result.payload.data, current);
      notify();
      return token;
    } catch (error) {
      assertCurrent(current);
      writeState(newState('uncertain', { sessionId: current.sessionId }));
      throw error;
    }
  }

  async function refresh(expected) {
    return withLock(() => refreshLocked(expected));
  }

  async function observeAuthFailure(expected, token, code, message) {
    return withLock(async () => {
      assertCurrent(expected);
      if (code === 'ACCESS_TOKEN_INVALID') {
        if (credential?.token === token) {
          credential = null;
          notify();
        }
      } else if (code === 'SESSION_INVALID' || code === 'PASSWORD_CHANGE_REQUIRED') {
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
        result = await post('activity', {}, token);
      } catch (error) {
        assertCurrent(current);
        writeState(newState('uncertain', { sessionId: current.sessionId }));
        throw error;
      }
      assertCurrent(current);
      if (result.payload?.code === 'ACCESS_TOKEN_INVALID') {
        credential = null;
        notify();
        throw new SessionCoordinatorError('ACCESS_TOKEN_INVALID', 'Không xác nhận được hoạt động. Vui lòng tương tác lại để làm mới phiên.');
      }
      if (result.status === 429) {
        throw new SessionCoordinatorError('RATE_LIMITED', 'Ghi nhận hoạt động quá nhanh. Vui lòng thử lại sau.');
      }
      if (result.status === 401 || result.payload?.code === 'PASSWORD_CHANGE_REQUIRED') {
        writeState(newState('signed_out', {
          reason: result.payload?.code === 'PASSWORD_CHANGE_REQUIRED' ? 'PASSWORD_CHANGE_REQUIRED' : 'SESSION_INVALID',
        }));
        throw new SessionCoordinatorError(result.payload?.code || 'SESSION_INVALID', result.payload?.message || 'Phiên đã hết hạn.');
      }
      if (result.status !== 200 || result.payload?.success !== true) {
        writeState(newState('uncertain', { sessionId: current.sessionId }));
        throw new SessionCoordinatorError('UNCERTAIN', result.payload?.message || 'Không xác định được kết quả ghi nhận hoạt động.');
      }
      writeState({ ...current, lastActivity: now() });
      return true;
    });
  }

  async function logout(expected) {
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
        if (current?.status === 'uncertain') {
          return { success: false, message: 'Không thể xác nhận phiên đã được thu hồi. Vui lòng đăng nhập lại.' };
        }
        writeState(newState('signed_out'));
        return { success: true };
      }
      writeState(newState('signed_out', { pendingLogout: sessionId }));
      try {
        const result = await post('logout', { sessionId });
        if (result.status === 200 && result.payload?.success === true) {
          writeState(newState('signed_out'));
          return { success: true };
        }
        return { success: false, message: result.payload?.message || 'Server chưa xác nhận thu hồi phiên.' };
      } catch (error) {
        return { success: false, message: `${error.message} Server chưa xác nhận thu hồi phiên.` };
      }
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
      else if (result.status >= 500) writeState(newState('uncertain'));
      return result.payload;
    });
  }

  return {
    login: (identifier, password, remember) => authenticate('login', { email: identifier, password, remember }),
    register: (full_name, email, phone, password) => authenticate('register', { full_name, email, phone, password }),
    refresh,
    activity,
    logout,
    changeExpiredPassword,
    getState: readState,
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
