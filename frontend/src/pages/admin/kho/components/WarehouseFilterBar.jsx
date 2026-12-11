import { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react';
import { Button, Input, Select } from '../../../../components/ui/index';
import useMediaQuery from '../../../../hooks/useMediaQuery';
import { formatContractDateInput, parseContractDateInput } from '../../../../utils/contractDates';

const WarehouseDateFilter = ({ label, value, onChange }) => {
  const id = useId();
  const calendar = useRef(null);
  const [fallback, setFallback] = useState(false);
  const iso = parseContractDateInput(value);
  const invalid = !!value && !iso;

  const openCalendar = () => {
    if (typeof calendar.current?.showPicker !== 'function') {
      setFallback(true);
      return;
    }
    try {
      calendar.current.showPicker();
    } catch {
      setFallback(true);
    }
  };

  return <div className="form-control w-full">
    <label className="label" htmlFor={id}><span className="label-text font-medium">{label}</span></label>
    <div className="relative flex flex-wrap gap-2">
      <input id={id} type="text" inputMode="numeric" placeholder="dd/mm/yyyy" maxLength={10}
        className={`input input-bordered min-w-0 flex-1 ${invalid ? 'input-error' : ''}`}
        aria-invalid={invalid} value={value} onChange={event => onChange(event.target.value)} />
      {!fallback && <button type="button" className="btn btn-outline" aria-label={`Chọn ${label.toLowerCase()}`}
        onClick={openCalendar}><CalendarDays size={16} /></button>}
      <input ref={calendar} type="date" aria-label={`Lịch ${label.toLowerCase()}`} aria-hidden={!fallback}
        tabIndex={fallback ? 0 : -1} value={iso}
        className={fallback ? 'input input-bordered' : ''}
        style={fallback ? undefined : { position: 'absolute', right: 0, top: 0, width: 1, height: 1, opacity: 0 }}
        onChange={event => onChange(formatContractDateInput(event.target.value))} />
    </div>
    {invalid && <span className="label-text-alt text-error mt-1" role="alert">
      Nhập ngày hợp lệ theo dd/mm/yyyy. Bộ lọc ngày trước đó vẫn được giữ.
    </span>}
  </div>;
};

const WarehouseFilterBar = ({ filters, onChange, suppliers = [], showSupplier = true, showDate = false, showDestination = false, note = 'Bộ lọc dữ liệu kho' }) => {
  const [open, setOpen] = useState(false);
  const [dateFrom, setDateFrom] = useState(() => formatContractDateInput(filters.date_from));
  const [dateTo, setDateTo] = useState(() => formatContractDateInput(filters.date_to));
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const activeCount = Object.entries(filters).filter(([key, value]) => key !== 'search' && Boolean(value)).length;
  const invalidDate = [dateFrom, dateTo].some(value => value && !parseContractDateInput(value));

  useEffect(() => setDateFrom(formatContractDateInput(filters.date_from)), [filters.date_from]);
  useEffect(() => setDateTo(formatContractDateInput(filters.date_to)), [filters.date_to]);

  const update = (key, value) => onChange({ ...filters, [key]: value });
  const updateDate = (key, value) => {
    (key === 'date_from' ? setDateFrom : setDateTo)(value);
    const iso = parseContractDateInput(value);
    if (!value || iso) update(key, iso);
  };
  const apply = () => { if (!invalidDate) setOpen(false); };
  const reset = () => {
    setDateFrom('');
    setDateTo('');
    onChange(Object.fromEntries(Object.keys(filters).map((key) => [key, ''])));
    setOpen(false);
  };

  return (
    <div className="space-y-2 mb-4">
      <div className="flex items-center gap-2">
        <Input
          className="!mb-0 flex-1 min-w-0"
          placeholder={note}
          value={filters.search || ''}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && onChange({ ...filters, search: e.target.value })}
        />
        <Button variant="primary" size="sm" className="shrink-0" onClick={() => onChange({ ...filters, search: filters.search || '' })}>
          <Search size={14} />
          <span className="hidden sm:inline">Tìm</span>
        </Button>
        <button
          type="button"
          aria-label="Bộ lọc"
          className={`btn btn-sm gap-1 shrink-0 ${open ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => setOpen((value) => !value)}
        >
          <SlidersHorizontal size={14} />
          <span className="hidden sm:inline">Bộ lọc</span>
          {activeCount > 0 && <span className="badge badge-primary badge-sm">{activeCount}</span>}
        </button>
      </div>

      {open && isDesktop && (
        <div className="border border-base-300 rounded-lg p-3 bg-base-100">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {showSupplier && <Select label="Nhà cung cấp" options={suppliers.map((supplier) => ({ value: String(supplier.id), label: supplier.name }))} value={filters.supplier_id || ''} onChange={(e) => update('supplier_id', e.target.value)} placeholder="Tất cả nhà cung cấp" />}
            {showDestination && <Select label="Loại nơi nhận" options={[{ value: 'STATION', label: 'Trạm sạc' }, { value: 'WAREHOUSE', label: 'Kho' }, { value: 'PROJECT', label: 'Dự án/công trình' }, { value: 'OTHER', label: 'Khác' }]} value={filters.destination_type || ''} onChange={(e) => update('destination_type', e.target.value)} placeholder="Tất cả nơi nhận" />}
            {showDate && <WarehouseDateFilter label="Từ ngày" value={dateFrom} onChange={value => updateDate('date_from', value)} />}
            {showDate && <WarehouseDateFilter label="Đến ngày" value={dateTo} onChange={value => updateDate('date_to', value)} />}
          </div>
          {(activeCount > 0 || invalidDate) && (
            <div className="flex justify-end gap-2 mt-3">
              <Button variant="ghost" size="sm" onClick={reset}><RotateCcw size={14} /> Xóa lọc</Button>
              <Button variant="primary" size="sm" onClick={apply}>Áp dụng</Button>
            </div>
          )}
        </div>
      )}

      {open && !isDesktop && (
        <dialog className="modal modal-open" onCancel={(e) => { e.preventDefault(); setOpen(false); }}>
          <div className="modal-box max-w-lg" style={{ position: 'fixed', bottom: 0, left: 0, right: 0, margin: 0, borderRadius: '16px 16px 0 0' }}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold text-base">Bộ lọc</h3>
              <button type="button" className="btn btn-ghost btn-sm btn-circle" onClick={() => setOpen(false)}><X size={16} /></button>
            </div>
            <div className="space-y-3">
              {showSupplier && <Select label="Nhà cung cấp" options={suppliers.map((supplier) => ({ value: String(supplier.id), label: supplier.name }))} value={filters.supplier_id || ''} onChange={(e) => update('supplier_id', e.target.value)} placeholder="Tất cả nhà cung cấp" />}
              {showDestination && <Select label="Loại nơi nhận" options={[{ value: 'STATION', label: 'Trạm sạc' }, { value: 'WAREHOUSE', label: 'Kho' }, { value: 'PROJECT', label: 'Dự án/công trình' }, { value: 'OTHER', label: 'Khác' }]} value={filters.destination_type || ''} onChange={(e) => update('destination_type', e.target.value)} placeholder="Tất cả nơi nhận" />}
              {showDate && <WarehouseDateFilter label="Từ ngày" value={dateFrom} onChange={value => updateDate('date_from', value)} />}
              {showDate && <WarehouseDateFilter label="Đến ngày" value={dateTo} onChange={value => updateDate('date_to', value)} />}
            </div>
            <div className="modal-action">
              <button className="btn btn-ghost" onClick={reset}>Xóa lọc</button>
              <button className="btn btn-primary" onClick={apply}>Áp dụng</button>
            </div>
          </div>
          <div className="modal-backdrop bg-black/50" onClick={() => setOpen(false)} />
        </dialog>
      )}
    </div>
  );
};

export default WarehouseFilterBar;
