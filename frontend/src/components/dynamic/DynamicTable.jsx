import { useState, useEffect, useMemo, useRef, useLayoutEffect, forwardRef, useImperativeHandle, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { dynamicService } from '../../services/api';
import FieldRenderer from './FieldRenderer';
import useDataListMap from '../../hooks/useDataListMap';
import { useNumberedProposalStatuses } from '../../contexts/ProposalStatusContext';
import { getNumberedProposalStatusOptions } from '../../utils/proposalStatus';
import SearchableMultiSelect from '../ui/SearchableMultiSelect';
import { useAuth } from '../../features/identity/AuthContext';
import usePersonalTablePreferences from '../../hooks/usePersonalTablePreferences';
import WorkflowStatusElapsed from '../admin/WorkflowStatusElapsed';

const SERVER_FILTER_DEBOUNCE_MS = 500;

const colWidthStyle = (col) => {
  const w = Number(col.width);
  if (!w || w <= 0) return undefined;
  return { width: w, minWidth: w };
};

const DynamicTable = forwardRef(({ entity, viewId, columns: columnsProp = null, columnLabelOverrides = null, columnStyleOverrides = null, additionalColumns = [], columnsAfter = null, columnsBefore = null, hiddenColumnKeys = [], hiddenColumnLabels = [], density = 'normal', data, onRowClick, actions, showActions = true, actionAfterKey = null, leadingAction = null, leadingActionTitle = 'Cập nhật thông tin', frozenColumns = null, startIndex = 0, rowDepth = null, selectedIds, onSelectionChange, onColumnFiltersChange, onColumnFiltersPendingChange, onStatusFilterChange, multiStatusFilter = false, cellFooter = null, cellRenderers = null, getCellStyle = null, getRowStyle = null, columnWidths = null, onColumnWidthsChange = null, personalTableKey = null, personalToggleKeys = [], personalColumnKeys = {}, emptyMessage = 'Không có dữ liệu' }, ref) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const personal = usePersonalTablePreferences(user?.id, personalTableKey);
  const numberedStatuses = useNumberedProposalStatuses();
  const [loading, setLoading] = useState(true);
  const [columns, setColumns] = useState([]);
  const [error, setError] = useState('');
  const [sortConfig, setSortConfig] = useState({ key: null, direction: null });
  const [filters, setFilters] = useState({});
  const [configVersion, setConfigVersion] = useState(0);
  const [frozenN, setFrozenN] = useState(typeof frozenColumns === 'number' ? frozenColumns : 2);
  const [frozenMap, setFrozenMap] = useState(null);
  const [frozenBgs, setFrozenBgs] = useState(null);
  const [freezeLimited, setFreezeLimited] = useState(false);
  const [userWidths, setUserWidths] = useState({});
  const dragRef = useRef(null);
  const dragCleanupRef = useRef(null);
  const [cellStyleNow, setCellStyleNow] = useState(Date.now());
  const frozenSigRef = useRef(null);
  const tableWrapRef = useRef(null);
  const stickyScrollRef = useRef(null);
  const [stickyMetrics, setStickyMetrics] = useState({
    scrollWidth: 0,
    left: 0,
    width: 0,
    visible: false,
  });

  const effectiveBg = (el) => {
    let cur = el;
    while (cur && cur !== document.body) {
      const bg = getComputedStyle(cur).backgroundColor;
      if (bg && !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(bg) && bg !== 'transparent') return bg;
      cur = cur.parentElement;
    }
    return '#ffffff';
  };
  const dataListOptions = useDataListMap(columns.map(c => c.data_list_id));
  const serverMode = typeof onColumnFiltersChange === 'function';
  const onColumnFiltersChangeRef = useRef(onColumnFiltersChange);
  onColumnFiltersChangeRef.current = onColumnFiltersChange;
  const onColumnFiltersPendingRef = useRef(onColumnFiltersPendingChange);
  onColumnFiltersPendingRef.current = onColumnFiltersPendingChange;
  const lastPushedRef = useRef('{}');
  const statusFilterRef = useRef(onStatusFilterChange);
  statusFilterRef.current = onStatusFilterChange;
  const onColumnWidthsChangeRef = useRef(onColumnWidthsChange);
  onColumnWidthsChangeRef.current = onColumnWidthsChange;

  useImperativeHandle(ref, () => ({
    clearFilters() {
      setFilters({});
      setSortConfig({ key: null, direction: null });
      lastPushedRef.current = '{}';
      onColumnFiltersPendingRef.current?.(false);
      if (onColumnFiltersChangeRef.current) onColumnFiltersChangeRef.current({});
      if (statusFilterRef.current) statusFilterRef.current([]);
    }
  }));

  useEffect(() => {
    if (!serverMode) return undefined;
    const t = setTimeout(() => {
      const sig = JSON.stringify(filters);
      if (sig !== lastPushedRef.current) {
        lastPushedRef.current = sig;
        if (onColumnFiltersChangeRef.current) onColumnFiltersChangeRef.current(filters);
      }
      onColumnFiltersPendingRef.current?.(false);
    }, SERVER_FILTER_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [filters, serverMode]);

  useEffect(() => {
    if (!onStatusFilterChange) return undefined;
    const timer = setTimeout(() => statusFilterRef.current?.(filters.status || []), SERVER_FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filters.status, onStatusFilterChange]);

  useEffect(() => {
    if (typeof getCellStyle !== 'function' && typeof getRowStyle !== 'function') return undefined;
    const timer = setInterval(() => setCellStyleNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, [getCellStyle, getRowStyle]);

  const columnsPropSig = useMemo(
    () => (Array.isArray(columnsProp) && columnsProp.length > 0 ? JSON.stringify(columnsProp) : ''),
    [columnsProp]
  );
  const hiddenColumnKeysSig = useMemo(() => hiddenColumnKeys.join(','), [hiddenColumnKeys]);
  const hiddenColumns = useMemo(() => new Set(hiddenColumnKeysSig.split(',').filter(Boolean)), [hiddenColumnKeysSig]);
  const hiddenColumnLabelsSig = useMemo(
    () => hiddenColumnLabels.map((label) => String(label).trim().toLowerCase()).join(','),
    [hiddenColumnLabels]
  );
  const hiddenLabels = useMemo(() => new Set(hiddenColumnLabelsSig.split(',').filter(Boolean)), [hiddenColumnLabelsSig]);
  const columnLabelOverridesSig = useMemo(
    () => JSON.stringify(columnLabelOverrides || {}),
    [columnLabelOverrides]
  );
  const additionalColumnsSig = useMemo(
    () => JSON.stringify(additionalColumns || []),
    [additionalColumns]
  );
  const columnsAfterSig = useMemo(
    () => JSON.stringify(columnsAfter || null),
    [columnsAfter]
  );
  const columnsBeforeSig = useMemo(
    () => JSON.stringify(columnsBefore || null),
    [columnsBefore]
  );

  const prepareColumns = (sourceColumns) => {
    const labelOverrides = JSON.parse(columnLabelOverridesSig);
    const extras = JSON.parse(additionalColumnsSig);
    let mergedColumns = [...sourceColumns];
    const knownKeys = new Set(mergedColumns.map((column) => column.field_key || column.key));
    const newColumns = [];
    extras.forEach((column) => {
      const key = column.field_key || column.key;
      if (key && !knownKeys.has(key)) {
        newColumns.push(column);
        knownKeys.add(key);
      }
    });
    mergedColumns.push(...newColumns);

    const insertion = JSON.parse(columnsAfterSig);
    const keysToMove = Array.isArray(insertion?.keys) ? insertion.keys : [];
    if (insertion?.anchorKey && keysToMove.length > 0) {
      const movingKeys = new Set(keysToMove);
      const movingColumns = [];
      const remainingColumns = [];
      mergedColumns.forEach((column) => {
        if (movingKeys.has(column.field_key || column.key)) movingColumns.push(column);
        else remainingColumns.push(column);
      });
      const orderedMovingColumns = keysToMove
        .map((key) => movingColumns.find((column) => (column.field_key || column.key) === key))
        .filter(Boolean);
      const anchorIndex = remainingColumns.findIndex(
        (column) => (column.field_key || column.key) === insertion.anchorKey
          && (!insertion.visibleAnchorOnly || (
            column.visible && !hiddenColumns.has(column.key) && !hiddenColumns.has(column.field_key)
            && !hiddenLabels.has(String(column.label || '').trim().toLowerCase())
          ))
      );
      if (anchorIndex >= 0) remainingColumns.splice(anchorIndex + 1, 0, ...orderedMovingColumns);
      else remainingColumns.push(...orderedMovingColumns);
      mergedColumns = remainingColumns;
    }

    const beforeInsertion = JSON.parse(columnsBeforeSig);
    const beforeColumns = Array.isArray(beforeInsertion?.columns) ? beforeInsertion.columns : [];
    if (beforeInsertion?.anchorKey && beforeColumns.length > 0) {
      const addable = beforeColumns.filter((column) => {
        const key = column.field_key || column.key;
        return key && !knownKeys.has(key);
      });
      if (addable.length > 0) {
        const anchorIndex = mergedColumns.findIndex(
          (column) => (column.field_key || column.key) === beforeInsertion.anchorKey
        );
        if (anchorIndex >= 0) mergedColumns.splice(anchorIndex, 0, ...addable);
        else mergedColumns.push(...addable);
        addable.forEach((column) => knownKeys.add(column.field_key || column.key));
      }
    }

    return mergedColumns
      .map((column) => {
        const key = column.field_key || column.key;
        const prepared = labelOverrides[key] ? { ...column, label: labelOverrides[key] } : column;
        if (numberedStatuses && entity === 'station_proposals' && key === 'status') {
          const options = typeof column.options === 'string' ? JSON.parse(column.options) : column.options;
          return { ...prepared, options: getNumberedProposalStatusOptions(options || [], true) };
        }
        return prepared;
      })
      .map((column) => {
        const hidden = hiddenColumns.has(column.key) || hiddenColumns.has(column.field_key)
          || hiddenLabels.has(String(column.label || '').trim().toLowerCase());
        return { ...column, personalDefaultHidden: hidden };
      })
      .filter((column) => !column.personalDefaultHidden ||
        (personalTableKey && personalToggleKeys.includes(column.field_key || column.key)));
  };

  useEffect(() => {
    if (Array.isArray(columnsProp) && columnsProp.length > 0) {
      setColumns(prepareColumns(columnsProp));
      setLoading(false);
      setError('');
      return;
    }
    if (viewId) loadViewConfig();
    else {
      setColumns([]);
      setLoading(false);
    }
  }, [entity, viewId, configVersion, columnsPropSig, hiddenColumnKeysSig, hiddenColumns, hiddenColumnLabelsSig, hiddenLabels, columnLabelOverridesSig, additionalColumnsSig, columnsAfterSig, columnsBeforeSig, numberedStatuses, personalTableKey, JSON.stringify(personalToggleKeys)]);

  useEffect(() => {
    setUserWidths(personalTableKey ? personal.prefs.widths : (columnWidths || {}));
  }, [columnWidths, personalTableKey, personal.prefs.widths]);

  useEffect(() => {
    if (frozenColumns !== null && frozenColumns !== undefined) {
      setFrozenN(Math.max(0, Math.floor(Number(frozenColumns) || 0)));
    }
  }, [frozenColumns]);

  const loadViewConfig = async () => {
    try {
      setLoading(true);
      setError('');
      const res = await dynamicService.getViewConfig(entity, viewId);
      if (res.success) {
        setColumns(prepareColumns(res.data.fields || []));
        if (frozenColumns === null || frozenColumns === undefined) {
          const fc = res.data && res.data.view ? res.data.view.frozen_columns : null;
          if (fc !== undefined && fc !== null && fc !== '') setFrozenN(Math.max(0, Math.floor(Number(fc) || 0)));
        }
      }
    } catch {
      setError('Lỗi tải cấu hình view');
    } finally {
      setLoading(false);
    }
  };

  const getFieldValue = (row, field) => {
    if (row[field.key] !== undefined && row[field.key] !== null) return row[field.key];
    if (row.custom_data) {
      try {
        const cd = typeof row.custom_data === 'string' ? JSON.parse(row.custom_data) : row.custom_data;
        return cd[field.key];
      } catch { return null; }
    }
    return null;
  };

const toDisplayValue = (val) => {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    if (typeof val.label === 'string') return val.label;
    if (val.id !== undefined && val.id !== null) return val.id;
  }
  return val;
};

  const filteredData = useMemo(() => {
    if (!data) return [];
    if (serverMode) return data;
    const activeFilters = Object.entries(filters).filter(([key, v]) =>
      !(key === 'status' && onStatusFilterChange) && (Array.isArray(v) ? v.length > 0 : v.trim()));
    if (activeFilters.length === 0) return data;

    return data.filter(row => {
      return activeFilters.every(([key, filterVal]) => {
        const val = toDisplayValue(getFieldValue(row, { key }));
        if (val === null || val === undefined) return false;
        if (numberedStatuses && entity === 'station_proposals' && key === 'status') {
          return Array.isArray(filterVal) ? filterVal.includes(String(val)) : String(val) === filterVal;
        }
        return String(val).toLowerCase().includes(filterVal.toLowerCase());
      });
    });
  }, [serverMode, data, filters, numberedStatuses, entity, onStatusFilterChange]);

  const sortedData = useMemo(() => {
    if (!filteredData) return [];
    if (!sortConfig.key) return filteredData;

    return [...filteredData].sort((a, b) => {
      const aVal = toDisplayValue(getFieldValue(a, { key: sortConfig.key }));
      const bVal = toDisplayValue(getFieldValue(b, { key: sortConfig.key }));

      if (aVal === null || aVal === undefined) return 1;
      if (bVal === null || bVal === undefined) return -1;

      let comparison = 0;
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        comparison = aVal - bVal;
      } else {
        comparison = String(aVal).localeCompare(String(bVal), 'vi');
      }

      return sortConfig.direction === 'desc' ? -comparison : comparison;
    });
  }, [filteredData, sortConfig]);

  const handleSort = (fieldKey) => {
    setSortConfig(prev => {
      if (prev.key === fieldKey) {
        if (prev.direction === 'asc') return { key: fieldKey, direction: 'desc' };
        if (prev.direction === 'desc') return { key: null, direction: null };
      }
      return { key: fieldKey, direction: 'asc' };
    });
  };

  const getSortIcon = (fieldKey) => {
    if (sortConfig.key !== fieldKey) return '↕';
    return sortConfig.direction === 'asc' ? '↑' : '↓';
  };

  const handleFilterChange = (fieldKey, value) => {
    if (serverMode) onColumnFiltersPendingRef.current?.(true);
    setFilters(prev => ({ ...prev, [fieldKey]: value }));
  };

  const handleViewClick = (row) => {
    const entityPath = entity === 'station_proposals' ? 'proposals' : entity;
    navigate(`/admin/${entityPath}/view=${row.id}`);
  };

  const handleEditClick = (row) => {
    const entityPath = entity === 'station_proposals' ? 'proposals' : entity;
    navigate(`/admin/${entityPath}/edit=${row.id}`);
  };

  const configurableColumns = columns.filter(c => c.visible);
  const preferenceKey = key => personalColumnKeys[key] || key;
  const visibleColumns = configurableColumns.filter(c => {
    if (!personalTableKey) return true;
    const key = preferenceKey(c.field_key || c.key);
    return personal.prefs.visibility[key] ?? !c.personalDefaultHidden;
  });
  const hasFilters = visibleColumns.some(c => c.filterable);
  const pinAfterIdx = actionAfterKey
    ? visibleColumns.findIndex(c => (c.field_key || c.key) === actionAfterKey)
    : -1;
  const pinActions = !!(showActions && actions && pinAfterIdx >= 0);
  const hasLeading = typeof leadingAction === 'function';
  const hasSelection = Array.isArray(selectedIds) && onSelectionChange;
  const emptyColSpan = visibleColumns.length + 1 + (showActions ? 1 : 0) + (hasSelection ? 1 : 0) + (hasLeading ? 1 : 0);
  const frozenEff = Math.max(0, Math.floor(Number(personalTableKey ? (personal.prefs.frozen ?? frozenN) : frozenN) || 0));

  const frozenKeys = useMemo(() => {
    if (frozenEff <= 0) return [];
    const keys = [];
    if (hasSelection) keys.push('__sel');
    let budget = frozenEff;
    keys.push('__stt');
    budget -= 1;
    if (hasLeading && budget > 0) { keys.push('__lead'); budget -= 1; }
    visibleColumns.forEach((col, ci) => {
      if (budget <= 0) return;
      const key = col.field_key || col.key;
      keys.push(`__d:${key}`);
      budget -= 1;
      if (pinActions && ci === pinAfterIdx && budget > 0) { keys.push('__pin'); budget -= 1; }
    });
    if (personalTableKey && !pinActions && showActions && budget > 0) keys.push('__end');
    return keys;
  }, [frozenEff, hasSelection, hasLeading, visibleColumns, pinActions, pinAfterIdx, personalTableKey, showActions]);

  useLayoutEffect(() => {
    if (frozenKeys.length === 0) {
      frozenSigRef.current = null;
      setFrozenMap(null);
      setFreezeLimited(false);
      return;
    }
    const measure = () => {
      const wrap = tableWrapRef.current;
      if (!wrap) return;
      const order = [];
      if (hasSelection) order.push("__sel");
      order.push("__stt");
      if (hasLeading) order.push("__lead");
      visibleColumns.forEach((col, ci) => {
        order.push(`__d:${col.field_key || col.key}`);
        if (pinActions && ci === pinAfterIdx) order.push("__pin");
      });
      if (!pinActions && showActions) order.push("__end");
      const headCount = wrap.querySelectorAll(
        "thead tr:first-child > th",
      ).length;
      if (headCount === 0 || headCount !== order.length) return;
      const headCells = [...wrap.querySelectorAll("thead tr:first-child > th")];
      const filtCells = [
        ...wrap.querySelectorAll("thead tr:nth-child(2) > th"),
      ];
      const measureRows = [...wrap.querySelectorAll("tbody tr")]
        .filter((r) => r.children.length === order.length)
        .slice(0, 50);
      const widths = headCells.map((_, i) => {
        let w = headCells[i] ? headCells[i].getBoundingClientRect().width : 0;
        if (filtCells[i])
          w = Math.max(w, filtCells[i].getBoundingClientRect().width);
        for (const r of measureRows) {
          const c = r.children[i];
          if (c) {
            const cw = c.getBoundingClientRect().width;
            if (cw > w) w = cw;
          }
        }
        return w;
      });
      const map = new Map();
      let acc = 0;
      let lastFrozen = null;
      let limited = false;
      order.forEach((k, i) => {
        if (frozenKeys.includes(k)) {
          if (
            personalTableKey &&
            (limited || acc + widths[i] > wrap.clientWidth - 80)
          )
            limited = true;
          else {
            map.set(k, { left: acc, last: false });
            lastFrozen = k;
          }
        }
        acc += widths[i] || 0;
      });
      setFreezeLimited(limited);
      if (lastFrozen && map.has(lastFrozen)) map.get(lastFrozen).last = true;
      const headRow = wrap.querySelector("thead tr:first-child");
      const filtRow = wrap.querySelector("thead tr:nth-child(2)");
      const plainHead = headRow
        ? headRow.querySelector("th:not(.dt-frozen)")
        : null;
      const plainFilt = filtRow
        ? filtRow.querySelector("th:not(.dt-frozen)")
        : null;
      const bgs = {
        head: plainHead ? effectiveBg(plainHead) : "#ffffff",
        filter: plainFilt ? effectiveBg(plainFilt) : effectiveBg(filtRow),
      };
      const sig = JSON.stringify({ cells: [...map.entries()], bgs });
      if (sig !== frozenSigRef.current) {
        frozenSigRef.current = sig;
        setFrozenMap(map);
        setFrozenBgs(bgs);
      }
    };
    measure();
    window.addEventListener("resize", measure);
    const observer =
      !personalTableKey || typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    if (observer && tableWrapRef.current) {
      observer.observe(tableWrapRef.current);
      tableWrapRef.current
        .querySelectorAll("thead tr:first-child > th")
        .forEach((cell) => observer.observe(cell));
    }
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [
    frozenKeys,
    hasSelection,
    hasLeading,
    visibleColumns,
    pinActions,
    pinAfterIdx,
    showActions,
    (data || []).length,
    userWidths,
    personalTableKey,
  ]);

  useEffect(() => {
    const wrap = tableWrapRef.current;
    const bar = stickyScrollRef.current;
    if (!wrap || !bar) return undefined;

    let isSyncing = false;

    const updateMetrics = (e) => {
      // Bỏ qua nếu sự kiện scroll phát ra từ chính thanh cuộn ngang hoặc khung bảng
      // (tránh việc updateMetrics ghi đè ngược bar.scrollLeft khi đang kéo)
      if (e && (e.target === bar || e.target === wrap)) return;

      const rect = wrap.getBoundingClientRect();
      const hasOverflow = wrap.scrollWidth > wrap.clientWidth + 1;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      const isTableCrossingViewport = rect.top < vh - 40 && rect.bottom > vh;

      setStickyMetrics((prev) => {
        const next = {
          scrollWidth: wrap.scrollWidth,
          left: rect.left,
          width: rect.width,
          visible: hasOverflow && isTableCrossingViewport,
        };
        if (
          prev.scrollWidth === next.scrollWidth &&
          prev.left === next.left &&
          prev.width === next.width &&
          prev.visible === next.visible
        ) {
          return prev;
        }
        return next;
      });

      if (!isSyncing && bar.scrollLeft !== wrap.scrollLeft) {
        bar.scrollLeft = wrap.scrollLeft;
      }
    };

    updateMetrics();

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => updateMetrics())
        : null;
    if (ro) {
      ro.observe(wrap);
      const tableEl = wrap.querySelector("table");
      if (tableEl) ro.observe(tableEl);
    }

    window.addEventListener("scroll", updateMetrics, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", updateMetrics);

    const onWrapScroll = () => {
      if (isSyncing) return;
      isSyncing = true;
      bar.scrollLeft = wrap.scrollLeft;
      requestAnimationFrame(() => {
        isSyncing = false;
      });
    };

    const onBarScroll = () => {
      if (isSyncing) return;
      isSyncing = true;
      wrap.scrollLeft = bar.scrollLeft;
      requestAnimationFrame(() => {
        isSyncing = false;
      });
    };

    wrap.addEventListener("scroll", onWrapScroll, { passive: true });
    bar.addEventListener("scroll", onBarScroll, { passive: true });

    return () => {
      ro?.disconnect();
      window.removeEventListener("scroll", updateMetrics, { capture: true });
      window.removeEventListener("resize", updateMetrics);
      wrap.removeEventListener("scroll", onWrapScroll);
      bar.removeEventListener("scroll", onBarScroll);
    };
  }, [visibleColumns, userWidths, sortedData.length, loading]);

  const suppressClickRef = useRef(null);

  const handleColMouseDown = (e, key) => {
    if (e.button !== 0) return;
    if (key.startsWith('__')) return;
    if (personalTableKey && !personal.ready) return;
    dragCleanupRef.current?.();
    if (personalTableKey) { e.preventDefault(); e.stopPropagation(); }
    const th = personalTableKey ? e.currentTarget.parentElement : e.currentTarget;
    const startWidth = th.getBoundingClientRect().width;
    const startX = e.clientX;
    const state = { key, startX, startWidth, current: startWidth };
    dragRef.current = state;
    const onMove = (ev) => {
      const d = dragRef.current;
      if (!d || d.key !== key) return;
      d.current = Math.max(personalTableKey ? 120 : 40, d.startWidth + (ev.clientX - d.startX));
      setUserWidths((prev) => ({ ...prev, [personalTableKey ? preferenceKey(d.key) : d.key]: d.current }));
    };
    const cleanup = () => {
      window.removeEventListener(personalTableKey ? 'pointermove' : 'mousemove', onMove);
      window.removeEventListener(personalTableKey ? 'pointerup' : 'mouseup', onUp);
      if (personalTableKey) window.removeEventListener('pointercancel', onCancel);
      dragCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      const d = dragRef.current;
      dragRef.current = null;
      if (d && (!personalTableKey || Math.abs(d.current - d.startWidth) > 3)) {
        onColumnWidthsChangeRef.current?.(d.key, d.current);
        if (personalTableKey && personal.ready) {
          personal.update(current => ({ ...current, widths: { ...current.widths, [preferenceKey(d.key)]: d.current } }));
        }
        if (Math.abs(d.current - d.startWidth) > 3) suppressClickRef.current = { key: d.key, at: Date.now() };
      }
    };
    const onCancel = () => {
      cleanup();
      dragRef.current = null;
      setUserWidths(personal.prefs.widths);
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener(personalTableKey ? 'pointermove' : 'mousemove', onMove);
    window.addEventListener(personalTableKey ? 'pointerup' : 'mouseup', onUp);
    if (personalTableKey) window.addEventListener('pointercancel', onCancel);
  };

  useEffect(() => () => { dragCleanupRef.current?.(); dragRef.current = null; }, []);

  if (error) return <div className="alert alert-error"><span>{error}</span></div>;
  if (columns.length === 0 && !loading) return <div className="text-center py-8 text-base-content/40">Chưa có cột nào được cấu hình</div>;

  const frozenCell = (key, kind, base = '') => {
    if (!frozenMap || !frozenMap.has(key)) return base ? { className: base } : {};
    const { left, last } = frozenMap.get(key);
    const bg = !frozenBgs
      ? undefined
      : kind === 'filter' ? frozenBgs.filter
        : kind === 'th' ? frozenBgs.head
          : undefined;
    return {
      className: `${base} dt-frozen ${last ? 'dt-frozen-last' : ''} ${kind === 'th' ? 'dt-frozen-head' : kind === 'filter' ? 'dt-frozen-filter' : ''}`.trim(),
      style: {
        position: 'sticky',
        left,
        zIndex: kind === 'th' ? 20 : kind === 'filter' ? 15 : 10,
        backgroundColor: bg,
        borderRight: last ? '1px solid var(--fallback-b3, #e5e7eb)' : undefined,
      },
    };
  };
  const allSelected = hasSelection && sortedData.length > 0 && sortedData.every(row => selectedIds.includes(row.id));

  const handleToggleAll = () => {
    if (allSelected) {
      onSelectionChange([]);
    } else {
      onSelectionChange(sortedData.map(row => row.id));
    }
  };

  const handleToggleRow = (id) => {
    if (!hasSelection) return;
    if (selectedIds.includes(id)) {
      onSelectionChange(selectedIds.filter(x => x !== id));
    } else {
      onSelectionChange([...selectedIds, id]);
    }
  };

  const widthStyle = (col) => {
    const key = col.field_key || col.key;
    if (!personalTableKey) return { ...colWidthStyle(col), ...columnStyleOverrides?.[key], ...(userWidths[key] ? { width: userWidths[key], minWidth: userWidths[key] } : {}) };
    const width = Math.max(120, Number(userWidths[preferenceKey(key)] || columnStyleOverrides?.[key]?.width || col.width) || 150);
    return { ...columnStyleOverrides?.[key], width, minWidth: width, maxWidth: width };
  };
  const maxFrozen = 1 + Number(hasLeading) + visibleColumns.length + Number(showActions);

  return (
    <div className="dynamic-table-container">
      {personalTableKey && (
        <div className="mb-2">
          {personal.error && (
            <div role="alert" className="alert alert-error mb-2">
              {personal.error}
            </div>
          )}
          <details className="personal-table-settings">
            <summary className="btn btn-outline btn-sm">Cấu hình bảng</summary>
            <div className="flex flex-wrap items-end gap-3 p-3 border border-base-300 rounded">
              <label className="text-sm">
                Cột đóng băng (gồm STT)
                <select
                  aria-label="Cột đóng băng"
                  className="select select-bordered select-sm block mt-1"
                  disabled={!personal.ready}
                  value={frozenEff}
                  onChange={(event) =>
                    personal.update((current) => ({
                      ...current,
                      frozen: Number(event.target.value),
                    }))
                  }
                >
                  {Array.from(
                    { length: Math.max(maxFrozen, frozenEff) + 1 },
                    (_, n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <div className="w-72 max-w-full">
                <span className="text-sm">Cột hiển thị</span>
                <SearchableMultiSelect
                  ariaLabel="Chọn cột hiển thị"
                  selectedLabel="cột"
                  showSelectedChips={false}
                  disabled={!personal.ready}
                  options={configurableColumns.map((col) => ({
                    value: col.field_key || col.key,
                    label: col.label,
                  }))}
                  values={visibleColumns.map((col) => col.field_key || col.key)}
                  onChange={(selected) =>
                    personal.update((current) => {
                      const selectedSet = new Set(selected);
                      const visibility = { ...current.visibility };
                      configurableColumns.forEach((col) => {
                        const key = col.field_key || col.key;
                        const prefKey = preferenceKey(key);
                        const selectedNow = selectedSet.has(key);
                        if (
                          (current.visibility[prefKey] ??
                            !col.personalDefaultHidden) !== selectedNow
                        )
                          visibility[prefKey] = selectedNow;
                      });
                      return { ...current, visibility };
                    })
                  }
                />
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={!user?.id}
                onClick={personal.reset}
              >
                Khôi phục mặc định
              </button>
              <span className="text-xs">
                Kéo mép cột hoặc dùng phím mũi tên để chỉnh độ rộng (tối thiểu
                120px).
              </span>
              {hasSelection && (
                <span className="text-xs">
                  Cột chọn dòng không tính vào số cột và được đóng băng cùng
                  STT.
                </span>
              )}
            </div>
          </details>
        </div>
      )}
      {personalTableKey && freezeLimited && (
        <p className="text-xs mb-2" role="status">
          Màn hình hẹp: tạm giảm số cột đóng băng để có thể cuộn bảng.
        </p>
      )}
      <div className="overflow-x-auto" ref={tableWrapRef}>
        {loading && (
          <div className="px-2 py-1 text-xs text-base-content/50 border-b border-base-300">
            Đang tải cấu hình...
          </div>
        )}
        <table
          className={`table table-zebra dynamic-table w-full text-sm${density === "compact" ? " proposal-table-compact" : ""}${entity === "charging_stations" ? " on-station-table" : ""}${personalTableKey ? " personal-table" : ""}`}
          style={{
            borderCollapse: "separate",
            borderSpacing: 0,
            overflow: "visible",
          }}
        >
          <thead>
            <tr>
              {hasSelection && (
                <th
                  {...frozenCell(
                    "__sel",
                    "th",
                    personalTableKey ? "personal-selection" : "w-10",
                  )}
                >
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm"
                    checked={allSelected}
                    onChange={handleToggleAll}
                  />
                </th>
              )}
              <th
                {...frozenCell(
                  "__stt",
                  "th",
                  `${entity === "charging_stations" ? "text-center w-10" : "text-center w-12"}${personalTableKey ? " personal-index" : ""}`,
                )}
              >
                STT
              </th>
              {hasLeading && (
                <th
                  {...frozenCell(
                    "__lead",
                    "th",
                    "text-center min-w-[110px] whitespace-nowrap",
                  )}
                >
                  {leadingActionTitle}
                </th>
              )}
              {visibleColumns.map((col, ci) => {
                const key = col.field_key || col.key;
                const sortable = col.sortable;
                const fp = frozenCell(`__d:${key}`, "th");
                const fpPin =
                  pinActions && ci === pinAfterIdx
                    ? frozenCell("__pin", "th")
                    : null;
                return (
                  <Fragment key={key}>
                    <th
                      aria-label={personalTableKey ? col.label : undefined}
                      onMouseDown={
                        personalTableKey
                          ? undefined
                          : (e) => handleColMouseDown(e, key)
                      }
                      onClick={() => {
                        if (
                          suppressClickRef.current?.key === key &&
                          Date.now() - suppressClickRef.current.at < 400
                        ) {
                          suppressClickRef.current = null;
                          return;
                        }
                        suppressClickRef.current = null;
                        sortable && handleSort(key);
                      }}
                      className={`${sortable ? "cursor-pointer select-none" : ""} ${fp.className || ""}`}
                      style={{
                        ...widthStyle(col),
                        ...(personalTableKey ? { position: "relative" } : {}),
                        ...fp.style,
                      }}
                    >
                      {col.label}
                      {sortable && (
                        <span className="ml-1 text-xs">{getSortIcon(key)}</span>
                      )}
                      {personalTableKey && (
                        <span
                          className="personal-table-resize"
                          role="separator"
                          aria-label={`Chỉnh độ rộng ${col.label}`}
                          aria-orientation="vertical"
                          aria-valuemin={120}
                          aria-valuemax={10000}
                          aria-valuenow={Math.round(
                            Math.min(
                              10000,
                              Math.max(
                                120,
                                Number(
                                  userWidths[preferenceKey(key)] ||
                                    columnStyleOverrides?.[key]?.width ||
                                    col.width,
                                ) || 150,
                              ),
                            ),
                          )}
                          tabIndex={0}
                          onPointerDown={(e) => handleColMouseDown(e, key)}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (
                              !personal.ready ||
                              !["ArrowLeft", "ArrowRight"].includes(e.key)
                            )
                              return;
                            e.preventDefault();
                            e.stopPropagation();
                            const width = Math.min(
                              10000,
                              Math.max(
                                120,
                                e.currentTarget.parentElement.getBoundingClientRect()
                                  .width + (e.key === "ArrowRight" ? 10 : -10),
                              ),
                            );
                            personal.update((current) => ({
                              ...current,
                              widths: {
                                ...current.widths,
                                [preferenceKey(key)]: width,
                              },
                            }));
                          }}
                        />
                      )}
                    </th>
                    {pinActions && ci === pinAfterIdx && (
                      <th
                        className={`text-center min-w-[120px] whitespace-nowrap ${fpPin.className || ""}`}
                        style={fpPin.style}
                      >
                        Hành động
                      </th>
                    )}
                  </Fragment>
                );
              })}
              {!pinActions && showActions && (
                <th
                  {...frozenCell(
                    "__end",
                    "th",
                    "text-center min-w-[230px] whitespace-nowrap",
                  )}
                >
                  Hành động
                </th>
              )}
            </tr>
            {hasFilters && (
              <tr className="bg-base-200">
                {hasSelection && <th {...frozenCell("__sel", "filter")}></th>}
                <th
                  {...frozenCell(
                    "__stt",
                    "filter",
                    personalTableKey ? "personal-index" : "",
                  )}
                ></th>
                {hasLeading && <th {...frozenCell("__lead", "filter")}></th>}
                {visibleColumns.map((col, ci) => {
                  const key = col.field_key || col.key;
                  const fp = frozenCell(`__d:${key}`, "filter");
                  const fpPin =
                    pinActions && ci === pinAfterIdx
                      ? frozenCell("__pin", "filter")
                      : null;
                  return (
                    <Fragment key={key}>
                      <th
                        style={{ ...widthStyle(col), ...fp.style }}
                        className={fp.className}
                      >
                        {col.filterable &&
                        numberedStatuses &&
                        entity === "station_proposals" &&
                        key === "status" &&
                        multiStatusFilter ? (
                          <SearchableMultiSelect
                            ariaLabel="Lọc trạng thái quy trình"
                            placeholder="Tất cả trạng thái"
                            selectedLabel="mục"
                            options={col.options}
                            values={filters[key] || []}
                            onChange={(value) => handleFilterChange(key, value)}
                          />
                        ) : col.filterable &&
                          numberedStatuses &&
                          entity === "station_proposals" &&
                          key === "status" ? (
                          <select
                            aria-label="Lọc trạng thái quy trình"
                            className="select select-bordered select-xs w-full"
                            value={filters[key] || ""}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              handleFilterChange(key, e.target.value)
                            }
                          >
                            <option value="">Tất cả trạng thái</option>
                            {col.options.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        ) : col.filterable ? (
                          <input
                            type="text"
                            className="input input-bordered input-xs w-full"
                            placeholder={
                              col.type === "user"
                                ? "ID, #id, tên..."
                                : serverMode
                                  ? "Lọc toàn bộ..."
                                  : "Lọc..."
                            }
                            title={
                              col.type === "user"
                                ? "Lọc user: nhập nhiều ID cách nhau dấu phẩy (1,2), #id để khớp chính xác, hoặc tên user"
                                : serverMode
                                  ? "Lọc trên toàn bộ dữ liệu"
                                  : "Lọc trong trang hiện tại"
                            }
                            value={filters[key] || ""}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              handleFilterChange(key, e.target.value)
                            }
                          />
                        ) : null}
                      </th>
                      {pinActions && ci === pinAfterIdx && (
                        <th
                          className={fpPin.className}
                          style={fpPin.style}
                        ></th>
                      )}
                    </Fragment>
                  );
                })}
                {!pinActions && showActions && (
                  <th {...frozenCell("__end", "filter")}></th>
                )}
              </tr>
            )}
          </thead>
          <tbody>
            {!sortedData || sortedData.length === 0 ? (
              <tr>
                <td
                  colSpan={emptyColSpan}
                  className="text-center py-10 text-base-content/40"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              sortedData.map((row, idx) => {
                const rowStyle =
                  typeof getRowStyle === "function"
                    ? getRowStyle(row, cellStyleNow) || {}
                    : {};
                const selectionCell = hasSelection
                  ? frozenCell("__sel", "td")
                  : null;
                const indexCell = frozenCell(
                  "__stt",
                  "td",
                  `text-center${personalTableKey ? " personal-index" : ""}`,
                );
                const leadingCell = hasLeading
                  ? frozenCell("__lead", "td", "text-center whitespace-nowrap")
                  : null;
                const endCell =
                  !pinActions && showActions ? frozenCell("__end", "td") : null;
                return (
                  <tr key={row.id || idx} className="hover" style={rowStyle}>
                    {hasSelection && (
                      <td
                        {...selectionCell}
                        style={{ ...selectionCell.style, ...rowStyle }}
                      >
                        <input
                          type="checkbox"
                          className="checkbox checkbox-sm"
                          checked={selectedIds.includes(row.id)}
                          onChange={() => handleToggleRow(row.id)}
                        />
                      </td>
                    )}
                    <td
                      {...indexCell}
                      style={{ ...indexCell.style, ...rowStyle }}
                    >
                      {startIndex + idx + 1}
                    </td>
                    {hasLeading && (
                      <td
                        {...leadingCell}
                        style={{ ...leadingCell.style, ...rowStyle }}
                      >
                        {leadingAction(row)}
                      </td>
                    )}
                    {visibleColumns.map((col, colIdx) => {
                      const key = col.field_key || col.key;
                      const depth =
                        typeof rowDepth === "function" ? rowDepth(row) || 0 : 0;
                      const fp = frozenCell(`__d:${key}`, "td");
                      const fpPin =
                        pinActions && colIdx === pinAfterIdx
                          ? frozenCell("__pin", "td")
                          : null;
                      const extraCellStyle =
                        typeof getCellStyle === "function"
                          ? getCellStyle(row, key, col, cellStyleNow) || {}
                          : {};
                      const cell =
                        cellRenderers &&
                        typeof cellRenderers[key] === "function" ? (
                          cellRenderers[key](
                            row,
                            getFieldValue(row, col),
                            col,
                            dataListOptions,
                          )
                        ) : (
                          <FieldRenderer
                            field={col}
                            value={getFieldValue(row, col)}
                            entity={entity}
                            entityId={row.id}
                            dataListOptions={dataListOptions}
                            showFullText={!!personalTableKey}
                          />
                        );
                      return (
                        <Fragment key={key}>
                          <td
                            style={{
                              ...widthStyle(col),
                              ...fp.style,
                              ...rowStyle,
                              ...extraCellStyle,
                            }}
                            className={fp.className}
                          >
                            {colIdx === 0 && depth > 0 ? (
                              <div style={{ paddingLeft: depth * 24 }}>
                                {cell}
                              </div>
                            ) : (
                              cell
                            )}
                            {entity === "station_proposals" &&
                              Object.hasOwn(row, "status_started_at") &&
                              (key === "proposal_status" ||
                                (key === "status" && !row.proposal_status)) && (
                                <WorkflowStatusElapsed
                                  status={row.proposal_status || row.status}
                                  value={row.status_started_at}
                                  estimated={row.status_started_estimated}
                                />
                              )}
                            {typeof cellFooter === "function"
                              ? cellFooter(row, key)
                              : null}
                          </td>
                          {pinActions && colIdx === pinAfterIdx && (
                            <td
                              className={`text-center whitespace-nowrap ${fpPin.className || ""}`}
                              style={{ ...fpPin.style, ...rowStyle }}
                            >
                              <div className="dynamic-table-actions">
                                {actions(row)}
                              </div>
                            </td>
                          )}
                        </Fragment>
                      );
                    })}
                    {!pinActions && showActions && (
                      <td
                        {...endCell}
                        style={{ ...endCell.style, ...rowStyle }}
                      >
                        {actions ? (
                          <div className="dynamic-table-actions">
                            {actions(row)}
                          </div>
                        ) : (
                          <div className="dynamic-table-actions">
                            <button
                              className="btn btn-primary btn-xs"
                              onClick={() => handleViewClick(row)}
                            >
                              Xem
                            </button>
                            {onRowClick && (
                              <button
                                className="btn btn-warning btn-xs"
                                onClick={() => handleEditClick(row)}
                              >
                                Sửa
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div
        ref={stickyScrollRef}
        className="overflow-x-auto fixed bottom-1 z-40 bg-base-100/95 border-t border-base-300 shadow-sm"
        style={{
          left: stickyMetrics.left,
          width: stickyMetrics.width,
          height: 16,
          visibility: stickyMetrics.visible ? "visible" : "hidden",
          pointerEvents: stickyMetrics.visible ? "auto" : "none",
        }}
      >
        <div style={{ width: stickyMetrics.scrollWidth, height: 1 }} />
      </div>
    </div>
  );
});

export default DynamicTable;
