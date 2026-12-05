import { formatContractDateInput, parseContractDateInput } from './contractDates';
import { CS_STATUS_LABELS, CS_CONTRACT_LABELS, CS_FLOW_LABELS } from './chargingStation';

const choices = object => Object.entries(object).map(([value, label]) => ({ value, label }));
export const STATION_FILTERS = [
  { key: 'region', label: 'Vùng miền', source: 'regions', group: 'Địa lý và mô hình' },
  { key: 'province', label: 'Tỉnh/thành phố', source: 'provinces' },
  { key: 'model', label: 'Mô hình đầu tư', source: 'models' },
  { key: 'creator_id', label: 'Người tạo', source: 'people', group: 'Nhân sự' },
  { key: 'proposer_id', label: 'Người đề xuất', source: 'people' },
  { key: 'responsible_id', label: 'Người phụ trách', source: 'people' },
  { key: 'sales_manager_id', label: 'Sales quản lý', source: 'people' },
  { key: 'director_id', label: 'GĐTTKD', source: 'people' },
  { key: 'department', label: 'Phòng ban người tạo', source: 'departments' },
  { key: 'station_status', label: 'Trạng thái quy trình ON', options: choices(CS_STATUS_LABELS), group: 'Tiến độ ON trạm' },
  { key: 'contract_status', label: 'Hợp đồng', stages: ['ONBOARDING'], options: choices(CS_CONTRACT_LABELS) },
  { key: 'infra_power_status', label: 'Hạ tầng điện', stages: ['ONBOARDING'], options: choices(CS_FLOW_LABELS) },
  { key: 'infra_site_status', label: 'Hạ tầng mặt bằng', stages: ['ONBOARDING'], options: choices(CS_FLOW_LABELS) },
  { key: 'finance_status', label: 'Tài chính', stages: ['ONBOARDING'], options: choices({
    NOT_REQUIRED: 'Không yêu cầu', NOT_RECEIVED: 'Chưa nhận cọc', DEPOSIT_RECEIVED: 'Đã nhận cọc',
    PAYING: 'Đang thanh toán', PAID: 'Đã thanh toán toàn bộ', REFUND_PENDING: 'Đã thanh toán - Chờ hoàn cọc',
    REFUNDED: 'Đã thanh toán - Đã hoàn cọc'
  }) },
  { key: 'delivery_status', label: 'Giao trụ', stages: ['DELIVERING'], options: choices({
    NOT: 'Chưa giao', SHIPPING: 'Đang vận chuyển', PARTIAL: 'Đã giao một phần', DONE: 'Đã giao hàng thành công',
    FAILED: 'Giao thất bại', RETURN_PENDING: 'Có chuyến chờ hoàn hàng', RETURNED: 'Đã hoàn'
  }) },
  { key: 'installation_status', label: 'Lắp trụ', stages: ['INSTALLING'], options: choices({ NOT: 'Chưa lắp trụ', DOING: 'Đang lắp trụ', DONE: 'Đã lắp xong' }) },
  { key: 'acceptance_status', label: 'Nghiệm thu', stages: ['ACCEPTANCE'], options: choices({ NOT: 'Chưa nghiệm thu', DOING: 'Đã nghiệm thu một phần', DONE: 'Đã nghiệm thu' }) },
  { key: 'on_status', label: 'ON trạm', stages: ['CONFIGURING', 'OPERATING'], options: choices({ NOT: 'Chưa tích hợp', DOING: 'Đã tích hợp một phần', DONE: 'Đã tích hợp xong' }) }
];
export const STATION_DATE_FILTERS = [
  { key: 'proposal_created', label: 'Ngày tạo đề xuất' },
  { key: 'station_created', label: 'Ngày tạo ON trạm' }, { key: 'station_updated', label: 'Ngày cập nhật ON trạm' },
  { key: 'contract_effective', label: 'Ngày hiệu lực hợp đồng' }, { key: 'expected_on', label: 'Ngày dự kiến ON' },
  { key: 'actual_on', label: 'Ngày ON thực tế' }
];
const EXPORT_DATE_FILTER = { key: 'export_date', label: 'Ngày xuất kho' };
export const stationDateFilters = stage => stage === 'giao-tru'
  ? [...STATION_DATE_FILTERS, EXPORT_DATE_FILTER] : STATION_DATE_FILTERS;
export const FILTER_KEYS = [...STATION_FILTERS.map(item => item.key),
  ...[...STATION_DATE_FILTERS, EXPORT_DATE_FILTER].flatMap(item => [`${item.key}_from`, `${item.key}_to`])];
const REMOVED_FILTER_KEYS = ['proposal_status', 'priority', 'lead_link', 'proposal_updated_from', 'proposal_updated_to'];

export const isChargingFilterVisible = (spec, statuses) =>
  !spec.stages || spec.stages.some(status => statuses.includes(status));

export const cleanChargingFilterParams = (params, stage) => {
  const next = new URLSearchParams(params);
  REMOVED_FILTER_KEYS.forEach(key => next.delete(key));
  if (stage !== 'giao-tru') {
    next.delete('export_date_from');
    next.delete('export_date_to');
  }
  const statuses = next.getAll('station_status');
  for (const spec of STATION_FILTERS) if (!isChargingFilterVisible(spec, statuses)) next.delete(spec.key);
  return next;
};

export const pruneChargingFilterDraft = draft => {
  const result = { ...draft };
  for (const spec of STATION_FILTERS) {
    if (!isChargingFilterVisible(spec, draft.station_status || [])) result[spec.key] = [];
  }
  return result;
};

export const getChargingFilterQuery = (params, stage) => {
  const cleaned = cleanChargingFilterParams(params, stage);
  const result = new URLSearchParams();
  for (const key of FILTER_KEYS) for (const value of cleaned.getAll(key)) if (value) result.append(key, value);
  return result.toString();
};

export const readChargingFilters = (params, stage) => {
  params = cleanChargingFilterParams(params, stage);
  const result = {};
  for (const { key } of STATION_FILTERS) result[key] = params.getAll(key).filter(Boolean);
  for (const { key } of stationDateFilters(stage)) for (const part of ['from', 'to']) {
    result[`${key}_${part}`] = formatContractDateInput(params.get(`${key}_${part}`) || '');
  }
  return result;
};

export const writeChargingFilters = (params, draft, stage) => {
  const next = cleanChargingFilterParams(params, stage);
  draft = pruneChargingFilterDraft(draft);
  FILTER_KEYS.forEach(key => next.delete(key));
  for (const { key } of STATION_FILTERS) for (const value of draft[key] || []) next.append(key, value);
  for (const { key, label } of stationDateFilters(stage)) {
    const dates = {};
    for (const part of ['from', 'to']) {
      const field = `${key}_${part}`;
      const value = (draft[field] || '').trim();
      dates[part] = value ? parseContractDateInput(value) : '';
      if (value && !dates[part]) return { error: `${label}: nhập ngày hợp lệ theo dd/mm/yyyy.` };
      if (dates[part]) next.set(field, dates[part]);
    }
    if (dates.from && dates.to && dates.from > dates.to) return { error: `${label}: ngày bắt đầu phải trước hoặc bằng ngày kết thúc.` };
  }
  return { params: next };
};
