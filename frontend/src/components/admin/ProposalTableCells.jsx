import { createPortal } from 'react-dom';
import { useEffect, useId, useRef, useState } from 'react';
import { getProposalAddress } from '../../utils/proposalGrading';
import { resolveRegion, REGION_LABELS } from '../../utils/proposalReview';
import { ProposalPersonLink } from './ProposalLinkCells';

export const PROPOSAL_CONTEXT_COLUMNS = [
  { key: 'owner_department', field_key: 'owner_department', label: 'Phòng ban đề xuất', width: 180, sortable: false, filterable: false, visible: true, type: 'text' },
  { key: 'vung_mien', field_key: 'vung_mien', label: 'Miền đề xuất', width: 120, sortable: false, filterable: false, visible: true, type: 'text' },
  { key: 'manager_name', field_key: 'manager_name', label: 'Người phụ trách', width: 160, sortable: false, filterable: false, visible: true, type: 'text' },
  { key: 'province', field_key: 'province', label: 'Tỉnh/Thành phố', width: 150, sortable: false, filterable: false, visible: true, type: 'text' },
  { key: 'address', field_key: 'address', label: 'Địa chỉ chi tiết', width: 240, sortable: false, filterable: false, visible: true, type: 'text' },
  { key: 'created_at', field_key: 'created_at', label: 'Thời gian tạo', width: 160, sortable: true, filterable: false, visible: true, type: 'datetime' },
  { key: 'updated_at', field_key: 'updated_at', label: 'Lần cập nhật cuối', width: 160, sortable: true, filterable: false, visible: true, type: 'datetime' }
];

export const PROPOSAL_HIDDEN_COLUMN_KEYS = [
  'submission_source',
  'he_thong_nguon',
  'loai_uu_tien',
  'review_level',
  'vung_mien',
  'nguon_dien',
  'manager_name'
];
export const PROPOSAL_HIDDEN_COLUMN_LABELS = [
  'Hệ thống nguồn',
  'Loại ưu tiên',
  'Mức độ xem xét',
  'Miền đề xuất',
  'Nguồn điện',
  'Người phụ trách'
];

export const PROPOSAL_SCALE_COLUMN = {
  key: 'scale',
  field_key: 'scale',
  label: 'Quy mô trụ',
  width: 240,
  sortable: false,
  filterable: false,
  visible: true
};

export const STATUS_STARTED_COLUMN = {
  key: 'status_started_at',
  field_key: 'status_started_at',
  label: 'Thời gian chuyển trạng thái',
  width: 175,
  sortable: false,
  filterable: false,
  visible: true,
  type: 'datetime'
};

const formatStatusStartedAt = (value) => {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export const renderStatusStartedCell = (row, value) => {
  const text = formatStatusStartedAt(value ?? row?.status_started_at);
  const estimated = row?.status_started_estimated;
  return (
    <span className="whitespace-nowrap">
      {text}
      {estimated ? (
        <span className="text-base-content/50" title="Thời gian ước tính (suy từ nhật ký hoặc ngày tạo)">
          {' '}
          (ước tính)
        </span>
      ) : null}
    </span>
  );
};

export const PROPOSAL_MONEY_COLUMN_KEYS = [
  'cost',
  'investment_cost',
  'tong_chi_phi',
  'tong_gia_tri_chot'
];

export const PERSONAL_PROPOSAL_TOGGLE_KEYS = [
  'ma_de_xuat', 'owner_name', 'owner_department', 'vung_mien', 'manager_name',
  'province', 'address', 'created_at', 'updated_at', 'nguoi_de_xuat', 'status',
  'status_started_at',
  ...PROPOSAL_MONEY_COLUMN_KEYS, 'scale'
];

export const PROPOSAL_LEGAL_NAME_COLUMN_STYLES = {
  owner_name: { width: 180, minWidth: 180, maxWidth: 180, whiteSpace: 'normal', overflowWrap: 'anywhere' }
};

export const ProposalManagerCell = ({ row }) => (
  <ProposalPersonLink id={row.manager_user_id} name={row.manager_name} />
);

export const ProposalRegionCell = ({ value }) => {
  const region = resolveRegion(value);
  return <span>{region ? REGION_LABELS[region] : '-'}</span>;
};

export const ProposalProvinceCell = ({ value }) => <span>{value || '-'}</span>;

const ProposalTextTooltip = ({ text, label, className }) => {
  const tooltipId = useId();
  const triggerRef = useRef(null);
  const [active, setActive] = useState(false);
  const [position, setPosition] = useState(null);

  useEffect(() => {
    if (!active || !triggerRef.current) return undefined;

    const updatePosition = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const width = Math.min(360, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const showBelow = rect.bottom + 12 + 72 < window.innerHeight;
      setPosition({
        left,
        top: showBelow ? rect.bottom + 8 : Math.max(12, rect.top - 8),
        transform: showBelow ? 'none' : 'translateY(-100%)',
        maxWidth: width
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [active, text]);

  if (!text || text === '-') return <span className="text-base-content/50">-</span>;

  return (
    <>
      <span
        ref={triggerRef}
        className={className}
        tabIndex={0}
        aria-label={`${label}: ${text}`}
        aria-describedby={active ? tooltipId : undefined}
        onMouseEnter={() => setActive(true)}
        onMouseLeave={() => setActive(false)}
        onFocus={() => setActive(true)}
        onBlur={() => setActive(false)}
      >
        {text}
      </span>
      {active && position && createPortal(
        <span
          id={tooltipId}
          role="tooltip"
          className="proposal-address-tooltip"
          style={position}
        >
          {text}
        </span>,
        document.body
      )}
    </>
  );
};

export const ProposalAddressCell = ({ row, value }) => (
  <ProposalTextTooltip text={value || getProposalAddress(row)} label="Địa chỉ chi tiết" className="block max-w-[220px] truncate" />
);

export const ProposalLegalNameCell = ({ value }) => (
  <ProposalTextTooltip text={value} label="Tên pháp nhân" className="block max-w-[148px] truncate" />
);
