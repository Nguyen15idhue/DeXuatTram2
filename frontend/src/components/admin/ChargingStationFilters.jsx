import { Fragment, useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import SearchableMultiSelect from '../ui/SearchableMultiSelect';
import { chargingStationService } from '../../services/api';
import { formatContractDateInput, parseContractDateInput } from '../../utils/contractDates';
import { cleanChargingFilterParams, FILTER_KEYS, getChargingFilterQuery, isChargingFilterVisible, pruneChargingFilterDraft, readChargingFilters, stationDateFilters, STATION_FILTERS, writeChargingFilters } from '../../utils/chargingStationFilters';

const DateInput = ({ label, value, onChange }) => {
  const calendar = useRef(null);
  const [fallback, setFallback] = useState(false);
  return <div className="relative flex gap-1">
    <input aria-label={label} type="text" maxLength={10} placeholder="dd/mm/yyyy"
      className="input input-bordered input-sm min-w-0 flex-1" value={value} onChange={event => onChange(event.target.value)} />
    {!fallback && <button type="button" className="btn btn-outline btn-sm" aria-label={`Chọn ${label.toLowerCase()}`}
      onClick={() => typeof calendar.current?.showPicker === 'function' ? calendar.current.showPicker() : setFallback(true)}>
      <CalendarDays size={16} />
    </button>}
    <input ref={calendar} type="date" aria-label={`Lịch ${label.toLowerCase()}`} tabIndex={fallback ? 0 : -1}
      aria-hidden={!fallback} className={fallback ? 'input input-bordered input-sm w-32' : ''}
      style={fallback ? undefined : { position: 'absolute', right: 0, width: 1, height: 1, opacity: 0 }}
      value={parseContractDateInput(value)} onChange={event => onChange(formatContractDateInput(event.target.value))} />
  </div>;
};

const ChargingStationFilters = ({ params, setParams, token, stage }) => {
  const query = getChargingFilterQuery(params, stage);
  const dates = stationDateFilters(stage);
  const [draft, setDraft] = useState(() => readChargingFilters(new URLSearchParams(query), stage));
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState({});
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [optionsError, setOptionsError] = useState('');
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const paramsString = params.toString();
  useEffect(() => {
    const cleaned = cleanChargingFilterParams(new URLSearchParams(paramsString), stage);
    if (cleaned.toString() !== paramsString) setParams(cleaned, { replace: true });
  }, [paramsString, setParams, stage]);
  useEffect(() => { setDraft(readChargingFilters(new URLSearchParams(query), stage)); setError(''); }, [query, stage]);
  useEffect(() => {
    if (!token || !open) return undefined;
    let active = true;
    setOptionsLoading(true);
    setOptionsError('');
    chargingStationService.getFilterOptions(token).then(response => {
      if (!response?.success) throw new Error(response?.message || 'Không tải được danh mục bộ lọc');
      if (active) setOptions(response.data);
    }).catch(err => { if (active) setOptionsError(err.message || 'Không tải được danh mục bộ lọc'); })
      .finally(() => { if (active) setOptionsLoading(false); });
    return () => { active = false; };
  }, [token, open, retry]);
  const current = new URLSearchParams(query);
  const count = STATION_FILTERS.filter(({ key }) => current.has(key)).length
    + dates.filter(({ key }) => current.has(`${key}_from`) || current.has(`${key}_to`)).length;
  const update = (key, value) => setDraft(previous => {
    const next = { ...previous, [key]: value };
    return key === 'station_status' ? pruneChargingFilterDraft(next) : next;
  });
  const apply = () => {
    const result = writeChargingFilters(params, draft, stage);
    if (result.error) { setError(result.error); return; }
    setError('');
    setParams(result.params);
  };
  const reset = () => {
    const next = new URLSearchParams(params);
    FILTER_KEYS.forEach(key => next.delete(key));
    setDraft(readChargingFilters(new URLSearchParams(), stage));
    setError('');
    setParams(cleanChargingFilterParams(next, stage));
  };
  const remove = key => {
    const next = new URLSearchParams(params);
    if (dates.some(item => item.key === key)) {
      next.delete(`${key}_from`); next.delete(`${key}_to`);
    } else next.delete(key);
    setParams(cleanChargingFilterParams(next, stage));
  };
  return <div className="space-y-2">
    <div className="border rounded-lg bg-base-100">
      <button type="button" className="btn btn-ghost btn-sm w-full justify-between" aria-expanded={open} onClick={() => setOpen(!open)}>
        Bộ lọc chi tiết{count ? ` (${count})` : ''}<span>{open ? '▲' : '▼'}</span>
      </button>
      {open && <div className="p-3 border-t space-y-3">
        <p className="text-xs text-base-content/70">Các trường kết hợp đồng thời; nhiều lựa chọn trong một trường là “hoặc”. Chọn trạng thái quy trình để hiện bộ lọc tiến độ tương ứng. Phòng ban theo người tạo hiện tại. Ngày ON là ngày trên hồ sơ ON trạm.</p>
        {optionsLoading && <div role="status">Đang tải danh mục bộ lọc...</div>}
        {optionsError && <div role="alert" className="text-error text-sm">{optionsError} <button type="button" className="underline" onClick={() => setRetry(value => value + 1)}>Thử lại</button></div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {STATION_FILTERS.filter(spec => isChargingFilterVisible(spec, draft.station_status || [])).map(spec => <Fragment key={spec.key}>
            {spec.group && <h3 className="col-span-full font-semibold text-sm">{spec.group}</h3>}
            <label className="block text-sm space-y-1">
              <span>{spec.label}</span>
              <SearchableMultiSelect ariaLabel={spec.label} placeholder={`Tất cả ${spec.label.toLowerCase()}`}
                options={spec.options || options[spec.source] || []} values={draft[spec.key]} onChange={value => update(spec.key, value)}
                disabled={!!spec.source && (optionsLoading || !!optionsError)} selectedLabel="mục" showSelectedChips={false} />
            </label>
          </Fragment>)}
          <h3 className="col-span-full font-semibold text-sm">Thời gian</h3>
          {dates.map(({ key, label }) => <fieldset key={key} className="space-y-1">
            <legend className="text-sm">{label}</legend>
            {['from', 'to'].map(part => <DateInput key={part} label={`${label} ${part === 'from' ? 'từ' : 'đến'}`}
              value={draft[`${key}_${part}`]} onChange={value => update(`${key}_${part}`, value)} />)}
          </fieldset>)}
        </div>
        {error && <div role="alert" className="text-error text-sm">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={reset}>Xóa tất cả</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={apply}>Áp dụng bộ lọc</button>
        </div>
      </div>}
    </div>
    {count > 0 && <div className="flex flex-wrap gap-1">
      {STATION_FILTERS.filter(({ key }) => current.has(key)).map(({ key, label, options: staticOptions, source }) => {
        const choices = staticOptions || options[source] || [];
        const selected = current.getAll(key).map(value => choices.find(item => String(item.value) === value)?.label || value).join(', ');
        return <button type="button" key={key} className="badge badge-outline h-auto py-1 text-left" onClick={() => remove(key)} title="Bỏ bộ lọc">{label}: {selected} ×</button>;
      })}
      {dates.filter(({ key }) => current.has(`${key}_from`) || current.has(`${key}_to`)).map(({ key, label }) =>
        <button type="button" key={key} className="badge badge-outline h-auto py-1" onClick={() => remove(key)} title="Bỏ bộ lọc">
          {label}: {formatContractDateInput(current.get(`${key}_from`)) || '…'} – {formatContractDateInput(current.get(`${key}_to`)) || '…'} ×
        </button>)}
    </div>}
  </div>;
};

export default ChargingStationFilters;
