import { formatContractDateInput, parseContractDateInput } from './contractDates';
import { SIGN_STATUS, SIGN_STATUS_LABELS } from './proposalSignature';

const missing = { value: '__missing__', label: 'Chưa có thông tin' };
export const SIGNATURE_MULTI_FILTERS = [
  { key: 'sign_status', label: 'Kết quả ký', options: Object.values(SIGN_STATUS).map(value => ({ value, label: SIGN_STATUS_LABELS[value] })) },
  { key: 'my_status', label: 'Công việc của tôi', options: [{ value: 'my_pending', label: 'Tôi cần ký' }, { value: 'my_signed', label: 'Tôi đã ký xong' }] },
  { key: 'mo_hinh', label: 'Mô hình', source: 'models', missing: true },
  { key: 'signing_phase', label: 'Giai đoạn trình ký', options: [
    { value: 'NO_CONFIG', label: 'Chưa cấu hình ký' }, { value: 'PENDING', label: 'Cần thực hiện' },
    { value: 'DOING', label: 'Đang thực hiện' }, { value: 'DONE', label: 'Đã hoàn thành ký' },
    { value: 'CEO_SIGNED', label: 'Chủ tịch đã phê duyệt' }
  ] },
  { key: 'proposal_status', label: 'Trạng thái đề xuất', source: 'proposalStatuses' },
  { key: 'printed', label: 'In và trình chủ tịch', options: [{ value: 'yes', label: 'Đã in và trình ký' }, { value: 'no', label: 'Chưa in và trình ký' }, { value: 'unknown', label: 'Chưa xác nhận' }] },
  { key: 'completion_source', label: 'Nguồn hoàn tất ký', options: [{ value: 'normal', label: 'Ký thông thường' }, { value: 'manual', label: 'Xác nhận thủ công' }, { value: 'unknown', label: 'Không xác định' }] },
  { key: 'region', label: 'Vùng miền', source: 'regions', missing: true },
  { key: 'province', label: 'Tỉnh/thành', source: 'provinces', missing: true },
  { key: 'proposer_id', label: 'Người đề xuất', source: 'proposers', missing: true },
  { key: 'responsible_id', label: 'Người phụ trách', source: 'responsibles', missing: true },
  { key: 'sales_manager_id', label: 'Sales quản lý', source: 'salesManagers', missing: true },
  { key: 'proposer_department', label: 'Phòng ban người đề xuất', source: 'proposerDepartments', missing: true },
  { key: 'responsible_department', label: 'Phòng ban người phụ trách', source: 'responsibleDepartments', missing: true },
  { key: 'sales_department', label: 'Phòng ban sales quản lý', source: 'salesDepartments', missing: true },
  { key: 'committed_pole_type', label: 'Loại trụ chốt', source: 'committedPoleTypes' }
];
export const SIGNATURE_QUANTITY_SOURCE_OPTIONS = [
  { value: 'committed', label: 'Trụ chốt' }, { value: 'proposed', label: 'Trụ đề xuất' },
  { value: 'unknown', label: 'Chưa có dữ liệu' }, { value: 'invalid', label: 'Dữ liệu không hợp lệ' }
];
export const REMOVED_SIGNATURE_FILTER_KEYS = [
  'quantity_source', 'pole_min', 'pole_max', 'nq_min', 'nq_max', 'lk_min', 'lk_max'
];
export const SIGNATURE_DATE_RANGES = [
  { prefix: 'created', label: 'Ngày tạo đề xuất' }, { prefix: 'signing', label: 'Ngày hoàn tất ký' },
  { prefix: 'chairman', label: 'Ngày upload file chủ tịch lần đầu' }
];
export const QUICK_KEYS = ['sign_status', 'my_status', 'mo_hinh'];
export const MULTI_KEYS = SIGNATURE_MULTI_FILTERS.map(item => item.key);
export const SCALAR_KEYS = ['search',
  ...SIGNATURE_DATE_RANGES.flatMap(({ prefix }) => [`${prefix}_from`, `${prefix}_to`, `${prefix}_missing`])];
export const FILTER_KEYS = [...MULTI_KEYS, ...SCALAR_KEYS];

export function filterOptions(spec, options) {
  const list = spec.options || options?.[spec.source] || [];
  return spec.missing && !list.some(item => String(item.value) === missing.value) ? [...list, missing] : list;
}

export function readSignatureFilters(params) {
  const result = {};
  MULTI_KEYS.forEach(key => { result[key] = params.getAll(key).filter(Boolean); });
  SCALAR_KEYS.forEach(key => { result[key] = params.get(key) || ''; });
  return result;
}

export function writeSignatureFilters(params, filters) {
  const next = new URLSearchParams(params);
  [...FILTER_KEYS, ...REMOVED_SIGNATURE_FILTER_KEYS].forEach(key => next.delete(key));
  MULTI_KEYS.forEach(key => (filters[key] || []).forEach(value => next.append(key, value)));
  SCALAR_KEYS.forEach(key => { if (filters[key]) next.set(key, filters[key]); });
  return next;
}

export function draftFromFilters(filters) {
  const draft = { ...filters };
  SIGNATURE_DATE_RANGES.forEach(({ prefix }) => {
    ['from', 'to'].forEach(part => { const key = `${prefix}_${part}`; draft[key] = formatContractDateInput(filters[key]); });
  });
  return draft;
}

export function validateSignatureDraft(draft) {
  const result = { ...draft };
  for (const { prefix, label } of SIGNATURE_DATE_RANGES) {
    for (const part of ['from', 'to']) {
      const key = `${prefix}_${part}`;
      const value = (draft[key] || '').trim();
      result[key] = value ? parseContractDateInput(value) : '';
      if (value && !result[key]) return { error: `${label}: nhập ngày hợp lệ theo dd/mm/yyyy.` };
    }
    if (result[`${prefix}_from`] && result[`${prefix}_to`] && result[`${prefix}_from`] > result[`${prefix}_to`])
      return { error: `${label}: ngày bắt đầu phải trước hoặc bằng ngày kết thúc.` };
    if (draft[`${prefix}_missing`] === '1' && (result[`${prefix}_from`] || result[`${prefix}_to`]))
      return { error: `${label}: không chọn thiếu ngày cùng khoảng ngày.` };
  }
  return { filters: result };
}
