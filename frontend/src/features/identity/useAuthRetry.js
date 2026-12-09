import { useEffect, useState } from 'react';

const PREFIX = 'tmt.auth.retry.';
const memory = new Map();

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

  const seconds = action => {
    let time = memory.get(action) || 0;
    try {
      time = Math.max(time, Number(localStorage.getItem(PREFIX + action)) || 0);
    } catch { /* The in-memory wait still applies. */ }
    return Number.isFinite(time) ? Math.max(0, Math.ceil((time - clock) / 1000)) : 0;
  };
  const record = (action, result) => {
    const time = Date.parse(result?.data?.retryAt || result?.retryAt);
    if (!Number.isFinite(time) || time <= Date.now()) return;
    memory.set(action, Math.max(time, memory.get(action) || 0));
    try {
      const key = PREFIX + action;
      localStorage.setItem(key, String(Math.max(time, Number(localStorage.getItem(key)) || 0)));
    } catch { /* Storage is optional; the server remains authoritative. */ }
    window.dispatchEvent(new Event('auth-retry:changed'));
    setClock(Date.now());
  };
  return { seconds, record };
}
