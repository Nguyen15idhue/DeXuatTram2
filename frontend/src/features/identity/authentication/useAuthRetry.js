import { useEffect, useState } from 'react';

const PREFIX = 'tmt.auth.retry.';
const memory = new Map();

const notifyChanged = () => {
  window.dispatchEvent(new Event('auth-retry:changed'));
};

export const retrySeconds = (action, clock) => {
  let time = memory.get(action) || 0;
  try {
    time = Math.max(time, Number(localStorage.getItem(PREFIX + action)) || 0);
  } catch { /* The in-memory wait still applies. */ }
  return Number.isFinite(time) ? Math.max(0, Math.ceil((time - clock) / 1000)) : 0;
};

export const retryRecord = (action, result) => {
  const time = Date.parse(result?.data?.retryAt || result?.retryAt);
  if (!Number.isFinite(time) || time <= Date.now()) return false;
  memory.set(action, Math.max(time, memory.get(action) || 0));
  try {
    const key = PREFIX + action;
    localStorage.setItem(key, String(Math.max(time, Number(localStorage.getItem(key)) || 0)));
  } catch { /* Storage is optional; the server remains authoritative. */ }
  notifyChanged();
  return true;
};

export const retryClear = (actions) => {
  let changed = false;
  actions.forEach((action) => {
    if (memory.delete(action)) changed = true;
    try {
      if (localStorage.getItem(PREFIX + action) !== null) {
        localStorage.removeItem(PREFIX + action);
        changed = true;
      }
    } catch { /* Storage is optional; the cooldown is gone from memory. */ }
  });
  if (changed) notifyChanged();
  return changed;
};

export default function useAuthRetry() {
  const [clock, setClock] = useState(Date.now());
  const [, update] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    const changed = () => update(value => value + 1);
    window.addEventListener('storage', changed);
    window.addEventListener('auth-retry:changed', changed);
    return () => {
      clearInterval(timer);
      window.removeEventListener('storage', changed);
      window.removeEventListener('auth-retry:changed', changed);
    };
  }, []);

  const seconds = action => retrySeconds(action, clock);
  const record = (action, result) => {
    if (retryRecord(action, result)) setClock(Date.now());
  };
  const clear = (...actions) => {
    if (retryClear(actions)) setClock(Date.now());
  };
  return { seconds, record, clear };
}
