const { values, addInFilter } = require('../../../utils/multiValueFilter');
const { addUserRegionFilter } = require('./userRegionFilter');

const addProposalAdvancedFilters = async (where, params, filters) => {
  addInFilter(where, params, 'p.status', filters.proposalStatus);
  addInFilter(where, params, "JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.mo_hinh_dau_tu'))", filters.model);
  addInFilter(where, params, "JSON_UNQUOTE(JSON_EXTRACT(p.custom_data, '$.province'))", filters.province);
  addUserRegionFilter(where, params, filters.region, { alias: 'p' });
  addInFilter(where, params, 'p.user_id', filters.ownerUserId);
  const managers = values(filters.managerUserId);
  if (managers.length) {
    const { getBranchIds } = require('../../identity/accounts/adminUser.service');
    const branches = await Promise.all(managers.map(id => getBranchIds(Number(id))));
    const ids = [...new Set(branches.flat().map(Number))];
    if (!ids.length) where.push('1 = 0');
    else {
      where.push(`p.user_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }
  }
  if (filters.dateFrom) {
    where.push('p.created_at >= ?');
    params.push(`${String(filters.dateFrom).slice(0, 10)} 00:00:00`);
  }
  if (filters.dateTo) {
    where.push('p.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
    params.push(String(filters.dateTo).slice(0, 10));
  }
};

module.exports = { addProposalAdvancedFilters };
