import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { proposalSignatureService } from '../../services/api';
import useDefaultViewId from '../../hooks/useDefaultViewId';
import useDebouncedValue from '../../hooks/useDebouncedValue';
import useFieldOptions from '../../hooks/useFieldOptions';
import useMediaQuery from '../../hooks/useMediaQuery';
import DynamicTable from '../dynamic/DynamicTable';
import Pagination from '../Pagination';
import Toast from '../Toast';
import FilterBar from '../ui/FilterBar';
import SearchableMultiSelect from '../ui/SearchableMultiSelect';
import { appendMultiFilter, hasFilterValue } from '../../utils/proposalMultiFilters';
import ProposalSignedFileModal from './ProposalSignedFileModal';
import ReviewActionDialog from './ReviewActionDialog';
import { ProposalCodeLink, ProposalPersonLink } from './ProposalLinkCells';
import {
  PROPOSAL_CONTEXT_COLUMNS,
  PROPOSAL_HIDDEN_COLUMN_KEYS,
  PROPOSAL_HIDDEN_COLUMN_LABELS,
  ProposalAddressCell,
  ProposalManagerCell,
  ProposalProvinceCell,
  ProposalRegionCell
} from './ProposalTableCells';
import { ProposalColorBadge, ProposalModelBadge, ProposalStatusBadge } from './ProposalTableBadges';
import {
  formatProposalScale,
  getProposalAddress,
  getProposalLegalName,
  getProposalPhone
} from '../../utils/proposalGrading';
import {
  getSignStatusColor,
  getSignStatusLabel,
  SIGN_STATUS,
  SIGN_STATUS_LABELS,
  SIGN_STATUS_HINTS
} from '../../utils/proposalSignature';
import { Download, FileUp, PenSquare, Search, X } from 'lucide-react';

const PROPOSALS_VIEW_ID = 8;

const SIGN_STATUS_FILTER_OPTIONS = Object.values(SIGN_STATUS);

const signColumns = (tab) => ([
  { key: 'ma_de_xuat', field_key: 'ma_de_xuat', label: 'Mã đề xuất', width: 120, sortable: true, filterable: false, visible: true },
  { key: 'legal_name', field_key: 'legal_name', label: 'Tên pháp nhân', width: 180, sortable: false, filterable: false, visible: true },
  { key: 'phone', field_key: 'phone', label: 'SĐT liên hệ', width: 120, sortable: false, filterable: false, visible: true },
  { key: 'mo_hinh_dau_tu', field_key: 'mo_hinh_dau_tu', label: 'Mô hình đầu tư', width: 140, sortable: false, filterable: false, visible: true },
  { key: 'scale', field_key: 'scale', label: 'Quy mô trụ', width: 160, sortable: false, filterable: false, visible: true },
  { key: 'user_name', field_key: 'user_name', label: 'Người đề xuất', width: 160, sortable: false, filterable: false, visible: true },
  ...PROPOSAL_CONTEXT_COLUMNS,
  { key: 'status', field_key: 'status', label: 'Trạng thái Quy trình', width: 150, sortable: true, filterable: false, visible: true },
  { key: 'back_office_note', field_key: 'back_office_note', label: 'Ghi chú Back Office', width: 220, sortable: false, filterable: false, visible: true },
  ...(tab === 'chairman'
    ? [{ key: 'chairman_printed', field_key: 'chairman_printed', label: 'Trạng thái trình chủ tịch', width: 200, sortable: false, filterable: false, visible: true }]
    : [{ key: 'sign_status', field_key: 'sign_status', label: 'Trạng thái ký duyệt', width: 150, sortable: false, filterable: false, visible: true }])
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
  const viewId = useDefaultViewId('station_proposals', PROPOSALS_VIEW_ID);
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
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 400);
  const [filters, setFilters] = useState({ signStatus: '', myStatus: '', moHinh: '' });
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 0 });
  const [toastMessage, setToastMessage] = useState('');
  const [toastType, setToastType] = useState('success');

  const [signedModal, setSignedModal] = useState({ open: false, record: null });
  const [completionRecord, setCompletionRecord] = useState(null);
  const [completing, setCompleting] = useState(false);
  const [completionError, setCompletionError] = useState('');
  const [meta, setMeta] = useState({ isAdmin: false, isBackOffice: false, isTgd: false, isManager: false });
  const [printingId, setPrintingId] = useState(null);

  const columns = useMemo(() => signColumns(tab), [tab]);

  const loadItems = useCallback(async (targetPage = 1, targetSize = pageSize) => {
    if (!token) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      params.set('tab', tab);
      if (debouncedSearch) params.set('search', debouncedSearch);
      appendMultiFilter(params, 'sign_status', filters.signStatus);
      appendMultiFilter(params, 'my_status', filters.myStatus);
      appendMultiFilter(params, 'mo_hinh', filters.moHinh);
      params.set('page', targetPage);
      params.set('limit', targetSize);
      const res = await proposalSignatureService.getAll(params.toString(), token);
      setItems(res?.data || []);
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
      setError(err?.message || 'Không tải được danh sách đề xuất');
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [token, tab, pageSize, debouncedSearch, filters, onMeta]);

  useEffect(() => {
    setPage(1);
    loadItems(1, pageSize);
  }, [tab, debouncedSearch, filters, pageSize]);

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
      await loadItems(page, pageSize);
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
    loadItems(page, pageSize);
  };

  const handleCompleteSigning = async (reason) => {
    setCompleting(true);
    setCompletionError('');
    try {
      await proposalSignatureService.completeSigning(completionRecord.id, { reason }, token);
      setCompletionRecord(null);
      setToastType('success');
      setToastMessage('Đã hoàn tất ký; chờ Back Office tải file đã ký');
      await loadItems(page, pageSize);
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
    scale: (row) => formatProposalScale(row),
    user_name: (row, value) => <ProposalPersonLink id={row.user_id} name={value} />,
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

    if (tab === 'completed') return null;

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

  const hasActiveFilters = Object.values(filters).some(hasFilterValue) || search;

  return (
    <div className="space-y-2">
      <FilterBar>
        <label className="input input-bordered flex items-center gap-2 input-sm w-72">
          <Search size={14} />
          <input
            className="grow"
            placeholder="Tìm mã, pháp nhân, SĐT, địa chỉ..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button type="button" aria-label="Xóa tìm kiếm" onClick={() => setSearch('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <SearchableMultiSelect
          ariaLabel="Lọc kết quả ký"
          className="w-44"
          placeholder="Kết quả ký: Tất cả"
          selectedLabel="mục"
          options={SIGN_STATUS_FILTER_OPTIONS.map(code => ({ value: code, label: SIGN_STATUS_LABELS[code] }))}
          values={filters.signStatus}
          onChange={(value) => setFilters((current) => ({ ...current, signStatus: value }))}
        />
        <SearchableMultiSelect
          ariaLabel="Lọc công việc ký cá nhân"
          className="w-44"
          placeholder="Của tôi: Tất cả"
          selectedLabel="mục"
          options={[{ value: 'my_pending', label: 'Tôi cần ký' }, { value: 'my_signed', label: 'Tôi đã ký xong' }]}
          values={filters.myStatus}
          onChange={(value) => setFilters((current) => ({ ...current, myStatus: value }))}
        />
        <SearchableMultiSelect
          className="w-44"
          placeholder="Mô hình: Tất cả"
          selectedLabel="mục"
          options={modelOptions || []}
          values={filters.moHinh}
          onChange={(value) => setFilters((current) => ({ ...current, moHinh: value }))}
        />
        {hasActiveFilters && (
          <button
            type="button"
            className="btn btn-ghost btn-sm gap-1"
            onClick={() => {
              setSearch('');
              setFilters({ signStatus: '', myStatus: '', moHinh: '' });
            }}
          >
            <X size={14} />
            Xóa bộ lọc
          </button>
        )}
      </FilterBar>

      {loading ? (
        <div className="flex justify-center py-8">
          <span className="loading loading-spinner" />
        </div>
      ) : error ? (
        <div className="alert alert-error text-sm">{error}</div>
      ) : (
        <>
          <DynamicTable
            personalTableKey="proposals.signature"
            entity="station_proposals"
            density="compact"
            columns={columns}
            hiddenColumnKeys={PROPOSAL_HIDDEN_COLUMN_KEYS}
            hiddenColumnLabels={PROPOSAL_HIDDEN_COLUMN_LABELS}
            data={items}
            startIndex={(page - 1) * pageSize}
            cellRenderers={cellRenderers}
            actions={tab === 'completed' ? undefined : renderActions}
            showActions={tab !== 'completed'}
            frozenColumns={isMobile ? 2 : 3}
          />
          <Pagination
            page={pagination.page}
            totalPages={pagination.totalPages}
            total={pagination.total}
            onPageChange={(p) => { setPage(p); loadItems(p); }}
            pageSize={pageSize}
            onPageSizeChange={(s) => { setPageSize(s); loadItems(1, s); }}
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
