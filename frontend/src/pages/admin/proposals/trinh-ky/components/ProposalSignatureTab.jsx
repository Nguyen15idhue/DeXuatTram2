import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../../../features/identity/AuthContext';
import { proposalSignatureService } from '../../../../../services/api';
import useDebouncedValue from '../../../../../hooks/useDebouncedValue';
import useFieldOptions from '../../../../../hooks/useFieldOptions';
import useMediaQuery from '../../../../../hooks/useMediaQuery';
import DynamicTable from '../../../../../components/dynamic/DynamicTable';
import Pagination from '../../../../../components/Pagination';
import Toast from '../../../../../components/Toast';
import FilterBar from '../../../../../components/ui/FilterBar';
import { FilterBody, FilterToggle } from '../../../../../components/ui/FilterPanel';
import SearchableMultiSelect from '../../../../../components/ui/SearchableMultiSelect';
import ProposalSignatureFilters from './ProposalSignatureFilters';
import { filterOptions, MULTI_KEYS, QUICK_KEYS, readSignatureFilters, SIGNATURE_ALL_MULTI_FILTERS,
  SIGNATURE_DATE_RANGES, SIGNATURE_MULTI_FILTERS, REMOVED_SIGNATURE_FILTER_KEYS,
  SIGNATURE_QUANTITY_SOURCE_OPTIONS, SIGNATURE_QUICK_PANEL_FILTERS, SIGNATURE_QUICK_PANEL_KEYS,
  writeSignatureFilters } from '../../../../../utils/signatureFilters';
import ProposalSignedFileModal from '../../../../../components/admin/ProposalSignedFileModal';
import ReviewActionDialog from '../../../../../components/admin/ReviewActionDialog';
import { ProposalCodeLink, ProposalPersonLink } from '../../../../../components/admin/ProposalLinkCells';
import {
  PROPOSAL_CONTEXT_COLUMNS,
  PROPOSAL_HIDDEN_COLUMN_KEYS,
  PROPOSAL_HIDDEN_COLUMN_LABELS,
  ProposalAddressCell,
  ProposalManagerCell,
  ProposalProvinceCell,
  ProposalRegionCell,
  STATUS_STARTED_COLUMN,
  renderStatusStartedCell
} from '../../../../../components/admin/ProposalTableCells';
import { ProposalColorBadge, ProposalModelBadge, ProposalStatusBadge } from '../../../../../components/admin/ProposalTableBadges';
import {
  formatProposalScale,
  getProposalAddress,
  getProposalLegalName,
  getProposalPhone
} from '../../../../../utils/proposalGrading';
import {
  getSignStatusColor,
  getSignStatusLabel,
  SIGN_STATUS,
  SIGN_STATUS_HINTS
} from '../../../../../utils/proposalSignature';
import { Download, FileUp, PenSquare, RotateCcw, Search, X } from 'lucide-react';

const OPTIONAL_COLUMNS = [
  ['signing_completed_at', 'Ngày hoàn tất ký'], ['chairman_uploaded_at', 'Ngày upload file chủ tịch lần đầu'],
  ['quantity_source', 'Nguồn số lượng trụ'], ['pole_total', 'Tổng số trụ'],
  ['pole_nq', 'Số trụ NQ'], ['pole_lk', 'Số trụ LK'], ['pole_tdt', 'Số trụ TDT'],
  ['responsible_name', 'Người phụ trách'], ['sales_manager_name', 'Sales quản lý'],
  ['proposer_department', 'Phòng ban người đề xuất'], ['responsible_department', 'Phòng ban người phụ trách'],
  ['sales_department', 'Phòng ban sales quản lý'], ['signing_phase', 'Giai đoạn trình ký']
];
const OPTIONAL_COLUMN_KEYS = OPTIONAL_COLUMNS.map(([key]) => key);
const formatDate = value => {
  if (!value) return '—';
  if (String(value).includes('T')) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleDateString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric'
    });
  }
  const date = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return date ? `${date[3]}/${date[2]}/${date[1]}` : String(value);
};

const pickQuickFilters = (source) => Object.fromEntries(SIGNATURE_QUICK_PANEL_KEYS.map(key =>
  [key, MULTI_KEYS.includes(key) ? [...(source[key] || [])] : (source[key] || '')]));

const signColumns = (tab) => ([
  { key: 'ma_de_xuat', field_key: 'ma_de_xuat', label: 'Mã đề xuất', width: 120, sortable: true, filterable: false, visible: true },
  { key: 'legal_name', field_key: 'legal_name', label: 'Tên pháp nhân', width: 180, sortable: false, filterable: false, visible: true },
  { key: 'phone', field_key: 'phone', label: 'SĐT liên hệ', width: 120, sortable: false, filterable: false, visible: true },
  { key: 'mo_hinh_dau_tu', field_key: 'mo_hinh_dau_tu', label: 'Mô hình đầu tư', width: 140, sortable: false, filterable: false, visible: true },
  { key: 'scale', field_key: 'scale', label: 'Quy mô trụ', width: 160, sortable: false, filterable: false, visible: true },
  { key: 'user_name', field_key: 'user_name', label: 'Người đề xuất', width: 160, sortable: false, filterable: false, visible: true },
  ...PROPOSAL_CONTEXT_COLUMNS,
  STATUS_STARTED_COLUMN,
  { key: 'status', field_key: 'status', label: 'Trạng thái Quy trình', width: 150, sortable: true, filterable: false, visible: true },
  { key: 'back_office_note', field_key: 'back_office_note', label: 'Ghi chú Back Office', width: 220, sortable: false, filterable: false, visible: true },
  ...(tab === 'chairman'
    ? [{ key: 'chairman_printed', field_key: 'chairman_printed', label: 'Trạng thái trình chủ tịch', width: 200, sortable: false, filterable: false, visible: true }]
    : [{ key: 'sign_status', field_key: 'sign_status', label: 'Trạng thái ký duyệt', width: 150, sortable: false, filterable: false, visible: true }]),
  ...OPTIONAL_COLUMNS.map(([key, label]) => ({ key, field_key: key, label, width: 160, sortable: false, filterable: false, visible: true }))
]);

const SignStatusBadge = ({ code }) => {
  return (
    <ProposalColorBadge
      label={getSignStatusLabel(code)}
      color={getSignStatusColor(code)}
      title={SIGN_STATUS_HINTS[code] || ''}
    />
  );
};

const ProposalSignatureTab = ({ tab, onMeta }) => {
  const { token } = useAuth();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSignature = searchParams.toString();
  const filters = useMemo(() => readSignatureFilters(new URLSearchParams(urlSignature)), [urlSignature]);
  const filterSignature = useMemo(() => writeSignatureFilters(new URLSearchParams(), filters).toString(), [filters]);
  const debouncedSearch = useDebouncedValue(filters.search, 400);
  const { getSelectOptions } = useFieldOptions('station_proposals', ['mo_hinh_dau_tu', 'status']);

  const modelOptions = getSelectOptions('mo_hinh_dau_tu');
  const statusOptions = getSelectOptions('status');
  const statusOptionMap = useMemo(() => {
    const map = {};
    (statusOptions || []).forEach((option) => { map[option.value] = option; });
    return map;
  }, [statusOptions]);

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 0 });
  const [summary, setSummary] = useState(null);
  const [filterOptionsData, setFilterOptionsData] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsRetry, setOptionsRetry] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const requestId = useRef(0);
  const previousListKey = useRef('');
  const refreshRef = useRef(null);
  const searchEditing = useRef(false);
  const [toastMessage, setToastMessage] = useState('');
  const [toastType, setToastType] = useState('success');

  const [signedModal, setSignedModal] = useState({ open: false, record: null });
  const [completionRecord, setCompletionRecord] = useState(null);
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState('');
  const [meta, setMeta] = useState({ isAdmin: false, isBackOffice: false, isTgd: false, isManager: false });
  const [printingId, setPrintingId] = useState(null);

  useEffect(() => {
    const next = new URLSearchParams(urlSignature);
    if (REMOVED_SIGNATURE_FILTER_KEYS.some(key => next.has(key))) {
      REMOVED_SIGNATURE_FILTER_KEYS.forEach(key => next.delete(key));
      setSearchParams(next, { replace: true });
    }
  }, [urlSignature, setSearchParams]);

  const columns = useMemo(() => signColumns(tab), [tab]);

  const updateFilters = (next, replace = false) => {
    setPage(1);
    setSearchParams(writeSignatureFilters(searchParams, next), { replace });
  };
  const resetFilters = () => {
    setResetSignal(value => value + 1);
    updateFilters(readSignatureFilters(new URLSearchParams()));
  };

  const [showQuickFilter, setShowQuickFilter] = useState(false);
  const [quickError, setQuickError] = useState('');
  const [quickDraft, setQuickDraft] = useState(() => pickQuickFilters(filters));
  useEffect(() => {
    setQuickDraft(pickQuickFilters(filters));
    setQuickError('');
  }, [filterSignature]);
  const quickCount = SIGNATURE_QUICK_PANEL_FILTERS.filter(spec => (filters[spec.key] || []).length).length
    + ((filters.created_from || filters.created_to) ? 1 : 0);
  const updateQuickDraft = (key, value) => setQuickDraft(current => ({ ...current, [key]: value }));
  const applyQuickFilters = () => {
    if (quickDraft.created_from && quickDraft.created_to && quickDraft.created_from > quickDraft.created_to) {
      const message = 'Thời gian tạo: ngày bắt đầu phải trước hoặc bằng ngày kết thúc.';
      setQuickError(message);
      setToastType('error');
      setToastMessage(message);
      return;
    }
    setQuickError('');
    updateFilters({ ...filters, ...quickDraft });
  };

  useEffect(() => {
    let active = true;
    setOptionsLoading(true);
    setOptionsError('');
    setFilterOptionsData(null);
    if (!token) { setOptionsLoading(false); return () => { active = false; }; }
    proposalSignatureService.getFilterOptions(tab, token).then(res => {
      const optionKeys = ['proposers', 'responsibles', 'salesManagers', 'proposerDepartments', 'responsibleDepartments',
        'salesDepartments', 'regions', 'provinces', 'models', 'proposalStatuses', 'committedPoleTypes'];
      if (!res?.success || !res.data || optionKeys.some(key => !Array.isArray(res.data[key]))) {
        throw new Error(res?.message || 'Phản hồi lựa chọn không hợp lệ');
      }
      if (active) setFilterOptionsData(res.data);
    }).catch(err => {
      if (active) setOptionsError(err?.message || 'Không thể tải lựa chọn');
    }).finally(() => { if (active) setOptionsLoading(false); });
    return () => { active = false; };
  }, [token, tab, optionsRetry]);

  const loadItems = useCallback(async (targetPage = 1, targetSize = pageSize) => {
    if (!token) return;
    const request = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams(filterSignature);
      params.set('tab', tab);
      params.set('page', targetPage);
      params.set('limit', targetSize);
      const res = await proposalSignatureService.getAll(params.toString(), token);
      if (request !== requestId.current) return;
      if (!res?.success) throw new Error(res?.message || 'Không tải được danh sách đề xuất');
      setItems(res?.data || []);
      setSummary(res?.summary || null);
      setPagination(res?.pagination || { page: targetPage, limit: targetSize, total: 0, totalPages: 0 });
      if (res?.meta) {
        const nextMeta = {
          isAdmin: !!res.meta.isAdmin,
          isSuperAdmin: !!res.meta.isSuperAdmin,
          isBackOffice: !!res.meta.isBackOffice,
          isFinance: !!res.meta.isFinance,
          can_handle_chairman: !!res.meta.can_handle_chairman,
          can_view_chairman_tab: !!res.meta.can_view_chairman_tab,
          isTgd: !!res.meta.isTgd,
          isManager: !!res.meta.isManager
        };
        setMeta(nextMeta);
        onMeta?.(nextMeta);
      }
    } catch (err) {
      if (request !== requestId.current) return;
      setError(err?.message || 'Không tải được danh sách đề xuất');
      setItems([]);
      setSummary(null);
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [token, tab, pageSize, filterSignature, onMeta]);

  useEffect(() => {
    const listKey = `${tab}?${filterSignature}`;
    const targetPage = previousListKey.current !== listKey ? 1 : page;
    previousListKey.current = listKey;
    if (targetPage !== page) setPage(targetPage);
    if (debouncedSearch !== filters.search) {
      setLoading(true);
      return () => { requestId.current += 1; };
    }
    loadItems(targetPage, pageSize);
    return () => { requestId.current += 1; };
  }, [tab, filterSignature, filters.search, debouncedSearch, page, pageSize, loadItems]);
  refreshRef.current = () => loadItems(page, pageSize);

  const goDetail = (record) => navigate(`/admin/proposals/trinh-ky/${record.id}`);

  const togglePrinted = async (record) => {
    setPrintingId(record.id);
    try {
      const response = await proposalSignatureService.setChairmanPrinted(record.id, {
        printed: Number(record.chairman_printed) !== 1,
        expected_round_id: record.signature_round_id ?? null,
        expected_version: record.signature_round_version ?? null
      }, token);
      if (!response?.success) throw new Error(response?.message || 'Không cập nhật được trạng thái trình chủ tịch');
      setToastType('success');
      setToastMessage('Đã cập nhật trạng thái trình chủ tịch');
    } catch (error) {
      setToastType('error');
      setToastMessage(error.message || 'Không cập nhật được trạng thái trình chủ tịch');
    } finally {
      setPrintingId(null);
      await refreshRef.current?.();
    }
  };

  const handleExport = async (record) => {
    try {
      const { blob, filename } = await proposalSignatureService.downloadSignedDocument(record.id, token);
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    } catch (err) {
      setToastType('error');
      setToastMessage(err?.message || 'Không xuất được file');
    }
  };

  const handleSignedFileUploaded = () => {
    setSignedModal({ open: false, record: null });
    setToastType('success');
    setToastMessage('Đã tải lên file BCĐX đã ký — đề xuất hoàn thành');
    refreshRef.current?.();
  };

  const handleCompleteSigning = async (reason) => {
    setCompleting(true);
    setCompletionError('');
    try {
      await proposalSignatureService.completeSigning(completionRecord.id, { reason }, token);
      setCompletionRecord(null);
      setToastType('success');
      setToastMessage('Đã hoàn tất ký; chờ Back Office tải file đã ký');
      await refreshRef.current?.();
    } catch (error) {
      setCompletionError(error.message || 'Không thể xác nhận hoàn tất ký');
    } finally {
      setCompleting(false);
    }
  };

  const cellRenderers = {
    ma_de_xuat: (row, value) => (
      <ProposalCodeLink
        id={row.id}
        code={value || `#${row.id}`}
        to={`/admin/proposals/trinh-ky/${row.id}`}
      />
    ),
    legal_name: (row) => getProposalLegalName(row),
    phone: (row) => getProposalPhone(row),
    mo_hinh_dau_tu: (row, value) => <ProposalModelBadge value={value} options={modelOptions} />,
    manager_name: (row) => <ProposalManagerCell row={row} />,
    vung_mien: (row, value) => <ProposalRegionCell value={value || row.vung_mien} />,
    province: (row, value) => <ProposalProvinceCell value={value || row.province} />,
    address: (row, value) => <ProposalAddressCell row={row} value={value || getProposalAddress(row)} />,
    scale: (row) => row.quantity_source === 'invalid' ? 'Dữ liệu số lượng không hợp lệ'
      : row.quantity_source === 'unknown' ? 'Chưa xác định số lượng' : formatProposalScale(row),
    user_name: (row, value) => {
      const id = row.proposer_id === undefined ? row.user_id : row.proposer_id;
      return id ? <ProposalPersonLink id={id} name={row.proposer_name || (id === row.user_id ? value : '')} />
        : <span>Chưa xác định</span>;
    },
    responsible_name: row => row.responsible_id ? <ProposalPersonLink id={row.responsible_id} name={row.responsible_name} /> : <span>{row.responsible_name || '—'}</span>,
    sales_manager_name: row => row.sales_manager_id ? <ProposalPersonLink id={row.sales_manager_id} name={row.sales_manager_name} /> : <span>{row.sales_manager_name || '—'}</span>,
    signing_completed_at: row => formatDate(row.signing_completed_at),
    created_at: row => formatDate(row.created_at),
    chairman_uploaded_at: row => formatDate(row.chairman_uploaded_at),
    quantity_source: row => SIGNATURE_QUANTITY_SOURCE_OPTIONS.find(option => option.value === row.quantity_source)?.label || 'Chưa xác định',
    signing_phase: row => filterOptions(SIGNATURE_MULTI_FILTERS.find(spec => spec.key === 'signing_phase')).find(option => option.value === row.signing_phase)?.label || 'Chưa xác định',
    status_started_at: (row, value) => renderStatusStartedCell(row, value),
    status: (row, value) => <ProposalStatusBadge value={value} optionMap={statusOptionMap} />,
    sign_status: (row) => <SignStatusBadge code={row.sign_status} />,
    back_office_note: (row) => <span className="whitespace-pre-wrap break-words">{row.back_office_note || 'Chưa có ghi chú'}</span>,
    chairman_printed: (row) => {
      const label = row.chairman_printed == null ? 'Chưa xác nhận in và trình ký chủ tịch'
        : Number(row.chairman_printed) === 1 ? 'Đã in và trình ký chủ tịch' : 'Chưa in và trình ký chủ tịch';
      return meta.isBackOffice || meta.isSuperAdmin
        ? <button type="button" className="btn btn-xs btn-outline" disabled={printingId === row.id}
            onClick={() => togglePrinted(row)}>{label}</button>
        : <span>{label}</span>;
    }
  };

  const renderActions = (row) => {
    const canSignRow = row.can_sign && row.status === 'SIGNATURE_PENDING';
    const canUploadSigned = meta.can_handle_chairman;
    const canExportCompletedSigning = row.status === 'SIGNATURE_PENDING'
      && row.sign_status === SIGN_STATUS.DONE;

    if (tab === 'completed' || tab === 'history') return null;

    const buttons = [];
    if (meta.isSuperAdmin && row.status === 'SIGNATURE_PENDING' && row.sign_status !== SIGN_STATUS.DONE && row.sign_status !== SIGN_STATUS.CEO_SIGNED) {
      buttons.push(
        <button key="complete-signing" type="button" className="btn btn-xs btn-warning"
          onClick={() => { setCompletionError(''); setCompletionRecord(row); }}>
          Đã hoàn tất ký
        </button>
      );
    }

    if (
      tab === 'all'
      && canSignRow
      && row.sign_status === SIGN_STATUS.DOING
    ) {
      buttons.push(
        <button
          key="sign"
          type="button"
          className="btn btn-xs btn-primary gap-1"
          title="Ký duyệt BCĐX"
          onClick={() => goDetail(row)}
        >
          <PenSquare size={14} />
          Ký duyệt
        </button>
      );
    }

    if (
      (tab === 'all' || tab === 'chairman' || (tab === 'pending' && canUploadSigned))
      && canExportCompletedSigning
    ) {
      buttons.push(
        <button
          key="export"
          type="button"
          className="btn btn-ghost btn-xs gap-1"
          title="Xuất file PDF đã ký"
          onClick={() => handleExport(row)}
        >
          <Download size={14} />
          Xuất file PDF
        </button>
      );
      if (canUploadSigned) {
        buttons.push(
          <button
            key="upload"
            type="button"
            className="btn btn-xs btn-primary gap-1"
            title="Tải lên file BCĐX chủ tịch đã ký"
            onClick={() => setSignedModal({ open: true, record: row })}
          >
            <FileUp size={14} />
            Upload file chủ tịch
          </button>
        );
      }
    }

    if (tab === 'pending' && canSignRow) {
      buttons.push(
        <button
          key="sign"
          type="button"
          className="btn btn-xs btn-primary gap-1"
          title="Ký duyệt BCĐX"
          onClick={() => goDetail(row)}
        >
          <PenSquare size={14} />
          Ký duyệt
        </button>
      );
    }

    if (buttons.length === 0) return null;

    return <div className="flex flex-wrap gap-1">{buttons}</div>;
  };

  const chips = [];
  SIGNATURE_ALL_MULTI_FILTERS.forEach(spec => (filters[spec.key] || []).forEach(value => {
    const option = filterOptions(spec, filterOptionsData).find(item => String(item.value) === value);
    chips.push({ key: spec.key, value, label: `${spec.label}: ${option?.label || value}` });
  }));
  if (filters.search) chips.push({ key: 'search', label: `Tìm kiếm: ${filters.search}` });
  SIGNATURE_DATE_RANGES.forEach(({ prefix, label }) => ['from', 'to', 'missing'].forEach(part => {
    const key = `${prefix}_${part}`;
    if (filters[key]) chips.push({ key, label: part === 'missing' ? `${label}: chưa có ngày` : `${label} ${part === 'from' ? 'từ' : 'đến'}: ${formatDate(filters[key])}` });
  }));

  return (
    <div className="space-y-2">
      <FilterBar>
        <label className="input input-bordered flex items-center gap-2 input-sm w-72">
          <Search size={14} />
          <input
            className="grow"
            placeholder="Tìm mã, pháp nhân, SĐT, địa chỉ..."
            value={filters.search}
            onBlur={() => { searchEditing.current = false; }}
            onChange={(e) => {
              updateFilters({ ...filters, search: e.target.value }, searchEditing.current);
              searchEditing.current = true;
            }}
          />
          {filters.search && (
            <button type="button" aria-label="Xóa tìm kiếm" onClick={() => updateFilters({ ...filters, search: '' })}>
              <X size={14} />
            </button>
          )}
        </label>
        {SIGNATURE_MULTI_FILTERS.filter(spec => QUICK_KEYS.includes(spec.key)).map(spec =>
          <SearchableMultiSelect key={spec.key} ariaLabel={spec.key === 'my_status' ? 'Lọc công việc ký cá nhân' : `Lọc ${spec.label.toLowerCase()}`} className="w-44"
            placeholder={`${spec.label}: Tất cả`} selectedLabel="mục" showSelectedChips={false}
            options={filterOptions(spec, filterOptionsData)} values={filters[spec.key]}
            disabled={!!spec.source && (optionsLoading || !!optionsError)}
            onChange={value => updateFilters({ ...filters, [spec.key]: value })} />)}
        <FilterToggle open={showQuickFilter} onToggle={() => setShowQuickFilter(value => !value)} count={quickCount} />
        {chips.length > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm gap-1"
            onClick={resetFilters}
          >
            <X size={14} />
            Xóa bộ lọc
          </button>
        )}
      </FilterBar>

      <FilterBody
        open={showQuickFilter}
        isDesktop={!isMobile}
        onClose={() => setShowQuickFilter(false)}
        onApply={applyQuickFilters}
        onReset={resetFilters}
        title="Bộ lọc nhanh"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {SIGNATURE_QUICK_PANEL_FILTERS.map(spec => (
            <SearchableMultiSelect
              key={spec.key}
              ariaLabel={`Lọc ${spec.label.toLowerCase()}`}
              placeholder={`Tất cả ${spec.label.toLowerCase()}`}
              selectedLabel="mục"
              showSelectedChips={false}
              options={filterOptions(spec, filterOptionsData)}
              values={quickDraft[spec.key] || []}
              disabled={!!spec.source && (optionsLoading || !!optionsError)}
              onChange={value => updateQuickDraft(spec.key, value)}
            />
          ))}
          <fieldset className="space-y-1">
            <legend className="text-sm">Thời gian tạo đề xuất</legend>
            <div className="flex gap-1">
              <input
                aria-label="Thời gian tạo từ"
                type="date"
                className="input input-bordered input-sm min-w-0 flex-1"
                value={quickDraft.created_from}
                onChange={event => updateQuickDraft('created_from', event.target.value)}
              />
              <input
                aria-label="Thời gian tạo đến"
                type="date"
                className="input input-bordered input-sm min-w-0 flex-1"
                value={quickDraft.created_to}
                onChange={event => updateQuickDraft('created_to', event.target.value)}
              />
            </div>
          </fieldset>
          {quickError && <p role="alert" className="text-error text-sm col-span-full">{quickError}</p>}
          {!isMobile && (
            <div className="flex items-end gap-2 col-span-full">
              <button type="button" className="btn btn-primary btn-sm gap-1" onClick={applyQuickFilters}>
                <Search size={14} /> Áp dụng
              </button>
              <button type="button" className="btn btn-ghost btn-sm gap-1" onClick={resetFilters}>
                <RotateCcw size={14} /> Xóa lọc
              </button>
            </div>
          )}
        </div>
      </FilterBody>

      {optionsError && <div role="alert" className="alert alert-error text-sm flex flex-wrap">
        <span>Không tải được lựa chọn bộ lọc: {optionsError}</span>
        <button type="button" className="btn btn-sm" onClick={() => setOptionsRetry(value => value + 1)}>Thử lại</button>
      </div>}
      <ProposalSignatureFilters applied={filters} options={filterOptionsData} optionsLoading={optionsLoading}
        optionsError={optionsError} onApply={updateFilters} onReset={resetFilters} resetSignal={resetSignal} />
      {chips.length > 0 && <div className="flex flex-wrap gap-1" aria-label="Bộ lọc đang áp dụng">
        {chips.map(chip => <span key={`${chip.key}:${chip.value || ''}`} className="badge badge-outline gap-1 h-auto py-1">
          {chip.label}
          <button type="button" aria-label={`Bỏ lọc ${chip.label}`} onClick={() => updateFilters({
            ...filters, [chip.key]: MULTI_KEYS.includes(chip.key) ? filters[chip.key].filter(value => value !== chip.value) : ''
          })}>×</button>
        </span>)}
      </div>}

      {loading ? (
        <div className="flex justify-center py-8">
          <span className="loading loading-spinner" />
        </div>
      ) : error ? (
        <div className="alert alert-error text-sm">{error}</div>
      ) : (
        <>
          {summary && <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Tổng hợp toàn bộ kết quả">
            {[['total', 'Số hồ sơ'], ['pole_total', 'Tổng trụ'], ['pole_nq', 'Trụ NQ'], ['pole_lk', 'Trụ LK'],
              ['pole_tdt', 'Trụ TDT'], ['pole_other', 'Trụ chưa rõ mô hình'], ['fallback_count', 'Dùng trụ đề xuất'], ['invalid_quantity_count', 'Số lượng không hợp lệ'],
              ['unknown_quantity_count', 'Chưa có số lượng'], ['unknown_date_count', 'Chưa có ngày']].map(([key, label]) =>
              <span key={key}>{label}: <strong>{summary[key] == null ? '—' : Number(summary[key]).toLocaleString('vi-VN')}</strong></span>)}
          </div>}
          <DynamicTable
            personalTableKey="proposals.signature"
            entity="station_proposals"
            density="compact"
            columns={columns}
            hiddenColumnKeys={[...PROPOSAL_HIDDEN_COLUMN_KEYS, ...OPTIONAL_COLUMN_KEYS]}
            hiddenColumnLabels={PROPOSAL_HIDDEN_COLUMN_LABELS}
            personalToggleKeys={OPTIONAL_COLUMN_KEYS}
            data={items}
            startIndex={(page - 1) * pageSize}
            cellRenderers={cellRenderers}
            actions={tab === 'completed' || tab === 'history' ? undefined : renderActions}
            showActions={tab !== 'completed' && tab !== 'history'}
            frozenColumns={isMobile ? 2 : 3}
          />
          <Pagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            total={pagination.total}
            onPageChange={setPage}
            pageSize={pageSize}
            onPageSizeChange={(s) => { setPage(1); setPageSize(s); }}
          />
        </>
      )}

      <ProposalSignedFileModal
        open={signedModal.open}
        record={signedModal.record}
        onClose={() => setSignedModal({ open: false, record: null })}
        onSaved={handleSignedFileUploaded}
      />
      <ReviewActionDialog
        isOpen={!!completionRecord}
        title="Xác nhận đã hoàn tất ký"
        description="Xác nhận thay toàn bộ người ký, kể cả chưa có cấu hình ký. Không chèn ảnh chữ ký. Đề xuất vẫn Đang trình ký; Phòng Tài chính và Kế toán phải trình chủ tịch và tải file đã ký để kết thúc."
        confirmText="Đã hoàn tất ký"
        saving={completing}
        error={completionError}
        onClose={() => { if (!completing) setCompletionRecord(null); }}
        onConfirm={handleCompleteSigning}
      />

      <Toast message={toastMessage} type={toastType} onClose={() => setToastMessage('')} />
    </div>
  );
};

export default ProposalSignatureTab;
