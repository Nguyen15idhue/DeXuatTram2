import { useState, useEffect } from 'react';
import { useAuth } from '../features/identity/AuthContext';
import { viewService } from '../services/api';

const cache = {};

export default function useDefaultViewId(entity, fallbackId) {
  const { token } = useAuth();
  const [viewId, setViewId] = useState(() => cache[entity] || fallbackId);

  useEffect(() => {
    if (!entity) return;
    let cancelled = false;
    viewService
      .getAll(`entity=${entity}&usage=table&status=active&limit=1`, token)
      .then((res) => {
        if (cancelled) return;
        if (!res || !res.success) return;
        const first = Array.isArray(res.data) ? res.data[0] : null;
        if (first && first.id) {
          cache[entity] = first.id;
          setViewId(first.id);
        } else {
          delete cache[entity];
          setViewId(null);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [entity, token]);

  return viewId;
}
