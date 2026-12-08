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
    const freshToken = await current.refresh(expected);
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
    const prepared = await prepare(match[1]);
    headers.set('Authorization', `Bearer ${prepared.token}`);
    prepared.assertCurrent();
    const response = await request(url, { ...options, headers, cache: 'no-store' });
    prepared.assertCurrent();
    if ((response.status === 401 || response.status === 403) &&
        response.headers.get('content-type')?.includes('json')) {
      const payload = await response.clone().json();
      prepared.assertCurrent();
      if (['ACCESS_TOKEN_INVALID', 'SESSION_INVALID', 'PASSWORD_CHANGE_REQUIRED'].includes(payload?.code)) {
        await prepared.coordinator.observeAuthFailure(prepared.expected, prepared.token, payload.code, payload.message);
      }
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
