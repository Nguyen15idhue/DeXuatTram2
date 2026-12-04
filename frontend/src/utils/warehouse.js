export const comparePolesByPower = (a, b) =>
  Number(a.power_kw) - Number(b.power_kw)
  || String(a.charging_type || '').localeCompare(String(b.charging_type || ''))
  || String(a.name || '').localeCompare(String(b.name || ''), 'vi')
  || String(a.supplier_name || '').localeCompare(String(b.supplier_name || ''), 'vi')
  || String(a.id || '').localeCompare(String(b.id || ''));

export const loadStockSuppliers = async (getAll, token) => {
  const suppliers = [];
  let page = 1;
  let totalPages;
  do {
    const response = await getAll(`limit=200&page=${page}`, token);
    if (!response?.success) {
      throw new Error(response?.message || 'Không tải được danh sách nhà cung cấp');
    }
    if (!Array.isArray(response.data) || !Number.isInteger(response.pagination?.totalPages)
      || response.pagination.totalPages < 0) {
      throw new Error('Dữ liệu phân trang nhà cung cấp không hợp lệ');
    }
    suppliers.push(...response.data);
    totalPages = response.pagination.totalPages;
    page += 1;
  } while (page <= totalPages);
  return suppliers;
};
