import { normalizeLeadText } from './leadAccess';

const GDKV_TITLES = ['Giám đốc Khu vực'];

function hasGdkvTitle(chuc_vu) {
  return typeof chuc_vu === 'string' && GDKV_TITLES.includes(chuc_vu);
}

export function getProposalDisplayName(item) {
  if (!item) return '';
  if (hasGdkvTitle(item.gdkv_chuc_vu)) return item.gdkv_name || item.user_name || '';
  if (hasGdkvTitle(item.ptr_chuc_vu)) return item.phu_trach_name || item.user_name || '';
  return item.user_name || item.owner_name || item.phu_trach_name || item.gdkv_name || '';
}

export function getProposalDisplayPhone(item) {
  if (!item) return '';
  if (hasGdkvTitle(item.gdkv_chuc_vu)) return item.gdkv_phone || item.user_phone || '';
  if (hasGdkvTitle(item.ptr_chuc_vu)) return item.phu_trach_phone || item.user_phone || '';
  return item.user_phone || item.owner_phone || item.phu_trach_phone || item.gdkv_phone || '';
}

export function isProposalAssignee(item, userId) {
  if (!item || !userId) return false;
  return Number(item.nguoi_phu_trach_id) === Number(userId)
    || Number(item.sales_quan_ly_id) === Number(userId);
}

export function canShowProposalMapField(item, user, field) {
  return ['ADMIN', 'SUPER_ADMIN'].includes(user?.role)
    && Object.prototype.hasOwnProperty.call(item, field);
}

export function getProposalMapPoleGroups(item, user) {
  const canView = ['ADMIN', 'SUPER_ADMIN'].includes(user?.role)
    || (!!user && normalizeLeadText(user.department || user.custom_data?.department) === 'ban tong giam doc');
  return canView && Array.isArray(item?.map_pole_groups)
    ? item.map_pole_groups
    : [];
}
