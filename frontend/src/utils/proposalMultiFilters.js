export const appendMultiFilter = (params, key, values) => {
  (Array.isArray(values) ? values : values ? [values] : [])
    .forEach((value) => params.append(key, value));
};

export const hasFilterValue = (value) => Array.isArray(value) ? value.length > 0 : Boolean(value);

export const buildProposalListFilters = ({
  filter, filterUuTien, search, filterProvince, filterRegion, filterDepartment,
  filterOwner, filterLeadLink, dateFrom, dateTo, dateField, columnFilters
}) => {
  const params = new URLSearchParams();
  appendMultiFilter(params, 'status', filter);
  if (hasFilterValue(columnFilters?.status)) {
    params.append('statuses', Array.isArray(columnFilters.status) ? columnFilters.status.join(',') : columnFilters.status);
  }
  appendMultiFilter(params, 'uu_tien', filterUuTien);
  if (search) params.append('search', search);
  appendMultiFilter(params, 'province', filterProvince);
  appendMultiFilter(params, 'region', filterRegion);
  appendMultiFilter(params, 'department', filterDepartment);
  appendMultiFilter(params, 'owner_user_id', filterOwner);
  appendMultiFilter(params, 'lead_link', filterLeadLink);
  if (dateFrom || dateTo) {
    params.append('date_field', dateField);
    if (dateFrom) params.append('date_from', dateFrom);
    if (dateTo) params.append('date_to', dateTo);
  }
  const active = Object.fromEntries(Object.entries(columnFilters || {})
    .filter(([key, value]) => key !== 'status' && String(value ?? '').trim()));
  if (Object.keys(active).length) params.append('filters', JSON.stringify(active));
  return params;
};
