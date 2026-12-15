import { SessionCoordinatorError } from './sessionCoordinator.js';
import { sessionMode } from './sessionMode.js';

let coordinator = null;

export function registerSessionCoordinator(value) {
  coordinator = value;
  return () => { if (coordinator === value) coordinator = null; };
}

export function createSessionRequest({ enabled, getCoordinator, request, origin }) {
  function currentCoordinator() {
    const current = getCoordinator();
    if (!current) throw new SessionCoordinatorError('SESSION_UNAVAILABLE', 'Phiên chưa sẵn sàng. Vui lòng tải lại.');
    return current;
  }

  function assertToken(token) {
    if (enabled && token) currentCoordinator().sessionForToken(token);
  }

  async function prepare(token) {
    if (!enabled) return { token, assertCurrent: () => {} };
    const current = currentCoordinator();
    const expected = current.sessionForToken(token);
    let freshToken;
    try {
      freshToken = await current.refresh(expected);
    } catch (error) {
      // Lỗi tạm thời (timeout/network/5xx): phiên vẫn còn hiệu lực, không đăng xuất.
      // Trả lỗi rõ ràng để UI cho phép thử lại thay vì coi là phiên hết hạn.
      if (error?.retryable) {
        const wrapped = new SessionCoordinatorError(
          'SESSION_TEMPORARILY_UNAVAILABLE',
          'Không thể làm mới phiên do kết nối tạm thời. Vui lòng thử lại.',
          { retryable: true }
        );
        wrapped.cause = error;
        throw wrapped;
      }
      throw error;
    }
    const assertCurrent = () => current.assertCurrent(expected);
    assertCurrent();
    return { token: freshToken, assertCurrent, coordinator: current, expected };
  }

  function guardedResponse(response, assertCurrent) {
    let body;
    return new Proxy(response, {
      get(target, property) {
        if (property === 'body' && target.body) {
          if (!body) {
            const reader = target.body.getReader();
            body = new ReadableStream({
              async pull(controller) {
                try {
                  assertCurrent();
                  const chunk = await reader.read();
                  assertCurrent();
                  if (chunk.done) controller.close();
                  else controller.enqueue(chunk.value);
                } catch (error) {
                  await reader.cancel(error).catch(() => {});
                  controller.error(error);
                }
              },
              cancel(reason) { return reader.cancel(reason); },
            });
          }
          return body;
        }
        if (property === 'clone') return () => guardedResponse(target.clone(), assertCurrent);
        if (['json', 'text', 'blob', 'arrayBuffer', 'formData'].includes(property)) {
          return async (...args) => {
            assertCurrent();
            const result = await target[property](...args);
            assertCurrent();
            return result;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  function isReplayable(body) {
    if (body === undefined || body === null) return true;
    if (typeof body === 'string' || typeof body === 'object') {
      return !(typeof ReadableStream !== 'undefined' && body instanceof ReadableStream);
    }
    return true;
  }

  async function readAuthPayload(response) {
    if (response.status !== 401 && response.status !== 403) return null;
    if (!response.headers.get('content-type')?.includes('json')) return null;
    try {
      return await response.clone().json();
    } catch {
      return null;
    }
  }

  async function fetchWithSession(url, options = {}) {
    if (!enabled) return request(url, options);
    const headers = new Headers(options.headers);
    const authorization = headers.get('authorization');
    if (!authorization) return request(url, options);
    const match = /^Bearer (.+)$/i.exec(authorization);
    const destination = new URL(url, origin);
    if (!match || destination.origin !== origin || !destination.pathname.startsWith('/api/')) {
      throw new SessionCoordinatorError('UNTRUSTED_REQUEST', 'Không thể xác minh đích của yêu cầu xác thực.');
    }
    const send = (token) => {
      headers.set('Authorization', `Bearer ${token}`);
      return request(url, { ...options, headers, cache: 'no-store' });
    };
    const prepared = await prepare(match[1]);
    let response = await send(prepared.token);
    prepared.assertCurrent();
    let payload = await readAuthPayload(response);

    if (payload?.code === 'ACCESS_TOKEN_INVALID' && isReplayable(options.body)) {
      try {
        await prepared.coordinator.observeAuthFailure(prepared.expected, prepared.token, payload.code, payload.message);
      } catch (error) {
        console.warn('[SessionRequest] observeAuthFailure (1) failed:', error?.code, error?.message);
      }
      try {
        const token = await prepared.coordinator.refresh(prepared.expected);
        prepared.assertCurrent();
        response = await send(token);
        prepared.assertCurrent();
        payload = await readAuthPayload(response);
        if (['ACCESS_TOKEN_INVALID', 'SESSION_INVALID', 'PASSWORD_CHANGE_REQUIRED', 'DEVICE_SESSION_CONFLICT'].includes(payload?.code)) {
          try {
            await prepared.coordinator.observeAuthFailure(prepared.expected, token, payload.code, payload.message);
          } catch (error) {
            console.warn('[SessionRequest] observeAuthFailure (2) failed:', error?.code, error?.message);
          }
          // Không ném lỗi: trả response để caller xử lý (hiển thị thông báo phiên hết hạn)
          return guardedResponse(response, prepared.assertCurrent);
        }
      } catch (refreshError) {
        console.warn('[SessionRequest] refresh failed:', refreshError?.code, refreshError?.message);
        // Nếu refresh thất bại (session hết hạn, network...), trả response gốc (401)
        // để caller xử lý (hiển thị thông báo phiên hết hạn).
        return guardedResponse(response, prepared.assertCurrent);
      }
    } else if (['SESSION_INVALID', 'PASSWORD_CHANGE_REQUIRED', 'DEVICE_SESSION_CONFLICT'].includes(payload?.code)) {
      try {
        await prepared.coordinator.observeAuthFailure(prepared.expected, prepared.token, payload.code, payload.message);
      } catch (error) {
        console.warn('[SessionRequest] observeAuthFailure (3) failed:', error?.code, error?.message);
      }
      return guardedResponse(response, prepared.assertCurrent);
    }
    return guardedResponse(response, prepared.assertCurrent);
  }

  return { prepare, fetchWithSession, assertToken };
}

const transport = createSessionRequest({
  enabled: sessionMode,
  getCoordinator: () => coordinator,
  request: (...args) => fetch(...args),
  origin: typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
});

export const sessionFetch = transport.fetchWithSession;
export const assertSessionToken = transport.assertToken;
export { sessionMode };
