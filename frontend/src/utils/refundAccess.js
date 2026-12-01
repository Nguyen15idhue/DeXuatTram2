import { normalizeLeadText } from './leadAccess';

export const canAccessRefund = user => {
  const department = normalizeLeadText(user?.department || user?.custom_data?.department);
  return user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN'
    || (user?.role === 'SALES' && department === 'ban tong giam doc');
};
