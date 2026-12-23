import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import SearchableMultiSelect from '../../../../../components/ui/SearchableMultiSelect';
import { formatContractDateInput, parseContractDateInput } from '../../../../../utils/contractDates';
import {
  draftFromFilters, filterOptions, QUICK_KEYS, SIGNATURE_DATE_RANGES,
  SIGNATURE_MULTI_FILTERS, SIGNATURE_SORT_OPTIONS, SIGNATURE_SORT_ORDERS, validateSignatureDraft
} from '../../../../../utils/signatureFilters';

const SignatureDateInput = ({ label, value, onChange, disabled }) => {
  const calendar = useRef(null);
  const [fallback, setFallback] = useState(false);
  return <div className="relative flex gap-1">
    <input aria-label={label} type="text" maxLength={10} placeholder="dd/mm/yyyy" disabled={disabled}
      className="input input-bordered input-sm min-w-0 flex-1" value={value} onChange={e => onChange(e.target.value)} />
    {!fallback && <button type="button" className="btn btn-outline btn-sm" aria-label={`Chọn ${label.toLowerCase()}`}
      disabled={disabled} onClick={() => {
        if (typeof calendar.current?.showPicker === 'function') calendar.current.showPicker();
        else setFallback(true);
      }}><CalendarDays size={16} /></button>}
    <input ref={calendar} aria-label={`Lịch ${label.toLowerCase()}`} type="date" disabled={disabled}
      tabIndex={fallback ? 0 : -1} aria-hidden={!fallback}
      className={fallback ? 'input input-bordered input-sm w-32' : ''}
      style={fallback ? undefined : { position: 'absolute', right: 0, width: 1, height: 1, opacity: 0 }}
      value={parseContractDateInput(value)} onChange={e => onChange(formatContractDateInput(e.target.value))} />
  </div>;
};

const ProposalSignatureFilters = ({ applied, options, optionsLoading, optionsError, onApply, onReset, resetSignal }) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => draftFromFilters(applied));
  const [error, setError] = useState('');
  const advancedSignature = JSON.stringify(Object.fromEntries(Object.entries(applied)
    .filter(([key]) => key !== 'search' && !QUICK_KEYS.includes(key))));
  const modelSignature = JSON.stringify(applied.mo_hinh || []);

  useEffect(() => {
    setDraft(current => ({ ...current, ...draftFromFilters(applied) }));
    setError('');
  }, [advancedSignature, resetSignal]);

  useEffect(() => {
    setDraft(current => ({ ...current, mo_hinh: JSON.parse(modelSignature) }));
  }, [modelSignature]);

  const fields = useMemo(() => SIGNATURE_MULTI_FILTERS.filter(spec => !QUICK_KEYS.includes(spec.key))
    .flatMap(spec => spec.key === 'committed_pole_type'
      ? [{ ...SIGNATURE_MULTI_FILTERS.find(item => item.key === 'mo_hinh'), label: 'Mô hình đầu tư' }, spec]
      : [spec]), []);
  const count = fields.filter(spec => applied[spec.key]?.length).length
    + SIGNATURE_DATE_RANGES.filter(({ prefix }) => applied[`${prefix}_from`] || applied[`${prefix}_to`] || applied[`${prefix}_missing`]).length
    + (applied.sort_by?.length ? 1 : 0);
  const update = (key, value) => setDraft(current => ({ ...current, [key]: value }));
  const apply = () => {
    const result = validateSignatureDraft({ ...draft, search: applied.search,
      ...Object.fromEntries(QUICK_KEYS.filter(key => key !== 'mo_hinh').map(key => [key, applied[key]])) });
    if (result.error) { setError(result.error); return; }
    setError('');
    onApply(result.filters);
  };

  return (
    <div className="border rounded-lg bg-base-100">
      <button type="button" className="btn btn-ghost btn-sm w-full justify-between" aria-expanded={open} onClick={() => setOpen(!open)}>
        Bộ lọc nâng cao{count ? ` (${count})` : ''} <span>{open ? '▲' : '▼'}</span>
      </button>
      {open && <div className="p-3 border-t space-y-3">
        <p className="text-xs text-base-content/70">Các trường kết hợp đồng thời; nhiều lựa chọn trong một trường là “hoặc”.
          Phòng ban theo tài khoản hiện tại. Ngày upload chủ tịch là ngày ghi nhận lần đầu của vòng ký, không phải ngày ký trên giấy.</p>
        {optionsLoading && <div role="status" className="text-sm">Đang tải lựa chọn bộ lọc...</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {fields.map(spec => <Fragment key={spec.key}>
            {['signing_phase', 'region', 'mo_hinh'].includes(spec.key) && <h3 className="col-span-full font-semibold text-sm">
              {spec.key === 'signing_phase' ? 'Trình ký và chủ tịch' : spec.key === 'region' ? 'Địa lý và nhân sự' : 'Mô hình và loại trụ'}
            </h3>}
            <label className="block text-sm space-y-1">
            <span>{spec.label}</span>
            <SearchableMultiSelect ariaLabel={spec.label} placeholder={`Tất cả ${spec.label.toLowerCase()}`}
              options={filterOptions(spec, options)} values={draft[spec.key]} onChange={value => update(spec.key, value)}
              disabled={!!spec.source && (optionsLoading || !!optionsError)} selectedLabel="mục" showSelectedChips={false} />
          </label></Fragment>)}
          <p className="col-span-full text-xs text-base-content/70">
            Loại trụ được tìm trong bảng trụ chốt; chọn nhiều loại để tìm đề xuất chứa ít nhất một loại. Không dùng trụ đề xuất thay thế.
          </p>
          <h3 className="col-span-full font-semibold text-sm">Thời gian</h3>
          {SIGNATURE_DATE_RANGES.map(({ prefix, label }) => <fieldset key={prefix} className="space-y-1">
            <legend className="text-sm">{label}</legend>
            {['from', 'to'].map(part => {
              const key = `${prefix}_${part}`;
              const dateLabel = `${label} ${part === 'from' ? 'từ' : 'đến'}`;
              return <SignatureDateInput key={key} label={dateLabel} value={draft[key]}
                disabled={draft[`${prefix}_missing`] === '1'} onChange={value => update(key, value)} />;
            })}
            <label className="flex gap-2 items-center text-sm">
              <input type="checkbox" className="checkbox checkbox-xs" checked={draft[`${prefix}_missing`] === '1'}
                onChange={e => setDraft(current => ({ ...current, [`${prefix}_missing`]: e.target.checked ? '1' : '',
                  ...(e.target.checked ? { [`${prefix}_from`]: '', [`${prefix}_to`]: '' } : {}) }))} />
              Chưa có ngày
            </label>
          </fieldset>)}
          <h3 className="col-span-full font-semibold text-sm">Sắp xếp</h3>
          <label className="block text-sm space-y-1">
            <span>Sắp xếp theo tiêu chí</span>
            <SearchableMultiSelect ariaLabel="Sắp xếp theo tiêu chí" placeholder="Thứ tự mặc định"
              options={SIGNATURE_SORT_OPTIONS} values={draft.sort_by || []} selectedLabel="tiêu chí"
              showSelectedChips={false} onChange={value => update('sort_by', value.slice(0, 3))} />
          </label>
          <label className="block text-sm space-y-1">
            <span>Thứ tự</span>
            <select className="select select-bordered select-sm w-full" value={draft.sort_order || 'newest'}
              disabled={!(draft.sort_by || []).length} onChange={event => update('sort_order', event.target.value)}>
              {SIGNATURE_SORT_ORDERS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>
        {error && <div role="alert" className="text-error text-sm">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onReset}>Xóa tất cả</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={apply}>Áp dụng bộ lọc</button>
        </div>
      </div>}
    </div>
  );
};

export default ProposalSignatureFilters;
