import { api } from '../services/api';
import { assertSessionToken, sessionMode } from '../features/identity/sessions/sessionRequest';

export const COUNTDOWN_CONFIG_EVENT = 'countdown:refresh';

let cache = null;
let inflight = null;
let cacheToken = null;
let generation = 0;

export const FALLBACK_COUNTDOWN_STATUSES = ['PENDING', 'APPROVED'];
export const FALLBACK_SUPPLEMENT_STATUSES = ['PENDING', 'REVIEWING', 'PRINCIPLE_APPROVED'];

export async function loadCountdownConfig(force = false, token = null) {
  assertSessionToken(token);
  if (cacheToken !== token) {
    cache = null;
    inflight = null;
    cacheToken = token;
    generation += 1;
  }
  if (!force && cache) return cache;
  if (!force && inflight) return inflight;
  if (!token) return cache;
  const expected = generation;
  const request = api.getWithAuth('/admin/lifecycle-config', token)
    .then((res) => {
      if (expected !== generation) throw new Error('Phiên đã thay đổi ở tab khác.');
      if (res?.success === false) throw new Error(res.message || 'Không thể tải cấu hình countdown.');
      const data = (res && res.data) || null;
      if (data) cache = data;
      return data;
    })
    .catch((error) => {
      if (sessionMode) throw error;
      return cache;
    })
    .finally(() => { if (inflight === request) inflight = null; });
  inflight = request;
  return request;
}

const partEnabled = (part) => !!(part && part.enabled);

export function getCountdownStatuses(config) {
  const rules = config && Array.isArray(config.rules) ? config.rules : null;
  if (!rules) return FALLBACK_COUNTDOWN_STATUSES;
  const set = new Set();
  rules.forEach((r) => {
    if (!r || !r.status) return;
    if (partEnabled(r.supplement) || partEnabled(r.transition)) set.add(r.status);
  });
  const enabled = [...set];
  return enabled.length > 0 ? enabled : FALLBACK_COUNTDOWN_STATUSES;
}

export function getSupplementStatuses(config) {
  const rules = config && Array.isArray(config.rules) ? config.rules : null;
  if (!rules) return FALLBACK_SUPPLEMENT_STATUSES;
  const enabled = rules.filter((r) => r && r.status && partEnabled(r.supplement)).map((r) => r.status);
  if (!enabled.includes('PENDING')) enabled.unshift('PENDING');
  return enabled.length > 0 ? enabled : FALLBACK_SUPPLEMENT_STATUSES;
}

// Trả về { [status]: { supplement: bool, transition: bool } }
export function getCountdownFlags(config) {
  const rules = config && Array.isArray(config.rules) ? config.rules : null;
  if (!rules) return {};
  const map = {};
  rules.forEach((r) => {
    if (!r || !r.status) return;
    map[r.status] = { supplement: partEnabled(r.supplement), transition: partEnabled(r.transition) };
  });
  return map;
}

export function notifyCountdownConfigChanged() {
  generation += 1;
  cache = null;
  inflight = null;
  try { window.dispatchEvent(new Event(COUNTDOWN_CONFIG_EVENT)); } catch { /* noop */ }
}
