import { useCallback, useEffect, useState } from 'react';

const EMPTY = { version: 1, visibility: {}, widths: {}, frozen: null };
const LEGACY_KEYS = [
  'ma_de_xuat', 'owner_name', 'owner_department', 'vung_mien', 'manager_name',
  'province', 'address', 'created_at', 'updated_at', 'nguoi_de_xuat', 'status',
  'cost', 'investment_cost', 'tong_chi_phi', 'tong_gia_tri_chot', 'scale'
];

const normalize = (value) => {
  if (!value || value.version !== 1 || typeof value.visibility !== 'object' ||
      !value.visibility || Array.isArray(value.visibility) ||
      typeof value.widths !== 'object' || !value.widths || Array.isArray(value.widths)) {
    throw new Error('Cấu hình bảng không hợp lệ');
  }
  if (Object.values(value.visibility).some(v => typeof v !== 'boolean') ||
      Object.values(value.widths).some(v => typeof v !== 'number' || !Number.isFinite(v) || v <= 0) ||
      (value.frozen != null && (!Number.isInteger(value.frozen) || value.frozen < 0 || value.frozen > 256))) {
    throw new Error('Giá trị cấu hình bảng không hợp lệ');
  }
  const visibility = { ...value.visibility };
  const widths = Object.fromEntries(Object.entries(value.widths)
    .map(([key, v]) => [key, Math.min(10000, Math.max(120, v))]));
  const frozen = value.frozen ?? null;
  return { version: 1, visibility, widths, frozen };
};

const legacyPreferences = (value) => {
  if (!value || typeof value !== 'object') throw new Error('Cấu hình bảng cũ không hợp lệ');
  if (value.hiddenColumnKeys != null && (!Array.isArray(value.hiddenColumnKeys) ||
      value.hiddenColumnKeys.some(key => typeof key !== 'string'))) {
    throw new Error('Danh sách cột trong cấu hình bảng cũ không hợp lệ');
  }
  const hidden = Array.isArray(value.hiddenColumnKeys) ? value.hiddenColumnKeys : null;
  return normalize({
    version: 1,
    visibility: hidden ? Object.fromEntries(LEGACY_KEYS.map(key => [key, !hidden.includes(key)])) : {},
    widths: value.columnWidths || {},
    frozen: value.frozenColumns
  });
};

export default function usePersonalTablePreferences(userId, tableKey) {
  const key = userId && tableKey ? `tmt.userTablePrefs.v1.${userId}.${tableKey}` : null;
  const [state, setState] = useState({ key: null, prefs: EMPTY, error: '', ready: false });

  useEffect(() => {
    if (!key) {
      setState({ key: null, prefs: EMPTY, error: '', ready: false });
      return undefined;
    }
    const load = () => {
      try {
        let raw = localStorage.getItem(key);
        if (!raw && tableKey === 'proposals.general') {
          const legacy = localStorage.getItem(`tmt.userTablePrefs.${userId}.proposals.completed`);
          if (legacy) {
            raw = JSON.stringify(legacyPreferences(JSON.parse(legacy)));
            localStorage.setItem(key, raw);
          }
        }
        setState({ key, prefs: raw ? normalize(JSON.parse(raw)) : EMPTY, error: '', ready: true });
      } catch (error) {
        setState({ key, prefs: EMPTY, error: `Không đọc được cấu hình bảng: ${error.message}`, ready: false });
      }
    };
    load();
    const onStorage = event => { if (event.key === key || event.key === null) load(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key, tableKey, userId]);

  const update = useCallback((change) => {
    if (!key || state.key !== key || !state.ready) return;
    try {
      const raw = localStorage.getItem(key);
      const current = raw ? normalize(JSON.parse(raw)) : EMPTY;
      const prefs = normalize(typeof change === 'function' ? change(current) : change);
      localStorage.setItem(key, JSON.stringify(prefs));
      setState({ key, prefs, error: '', ready: true });
    } catch (error) {
      setState(previous => ({ ...previous, error: `Không lưu được cấu hình bảng: ${error.message}` }));
    }
  }, [key, state.key, state.ready]);

  const reset = useCallback(() => {
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(EMPTY));
      setState({ key, prefs: EMPTY, error: '', ready: true });
    } catch (error) {
      setState(previous => ({ ...previous, error: `Không lưu được cấu hình bảng: ${error.message}` }));
    }
  }, [key]);

  return {
    prefs: state.key === key ? state.prefs : EMPTY,
    error: state.key === key ? state.error : '',
    ready: state.key === key && state.ready,
    update,
    reset
  };
}
