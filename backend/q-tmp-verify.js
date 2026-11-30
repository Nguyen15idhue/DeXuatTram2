const service = require('/app/src/services/proposalSheetSyncService');
const definitions = [
  { key: 'nguoi_phu_trach', label: 'Phụ trách', type: 'user' },
  { key: 'description', label: 'Mô tả', type: 'textarea' },
  { key: 'quy_hoach_note', label: 'Đánh giá QH', type: 'textarea' },
  { key: 'flag', label: 'Cờ', type: 'boolean' }
];
const fields = service.getExportFields(definitions);
const users = new Map([
  [245, { id: 245, full_name: 'Lê Ngọc Anh', department: 'Trung tâm KD miền Trung', chuc_vu: 'Giám đốc Trung tâm Kinh doanh' }]
]);
const proposal = {
  id: 890,
  ma_de_xuat_gen: 'LK_KHO_0001',
  status: 'CANCELLED',
  user_id: 259,
  owner_name: 'CÔNG TY TNHH CHĂM SÓC BẢO DƯỠNG Ô TÔ AN THÁI NT',
  owner_phone: '0937827906',
  latitude: 11.574701,
  longitude: 108.999984,
  address: '155 Cao Bá Quát, Phường Phan Rang, Tỉnh Khánh Hòa, Việt Nam',
  custom_data: {
    lk_mst: '', lk_sdt: '', lk_tru: [], nq_mst: '4500685895', nq_sdt: '', nq_tru: [],
    dat_coc: '20000000', doi_tac: 'Anh Vinh', ghi_chu: '', ma_tinh: 'KHO', tdt_tru: [],
    loai_tru: '', province: 'Tỉnh Khánh Hòa', vung_mien: 'Trung', xa_phuong: 'Phường Phan Rang',
    ban_ve_tay: []
  },
  sales_quan_ly_name: 'Lê Ngọc Anh',
  sales_quan_ly_department: 'Trung tâm KD miền Trung',
  sales_quan_ly_chuc_vu: 'Giám đốc Trung tâm Kinh doanh',
  created_at: new Date(),
  updated_at: new Date()
};
const row = service.mapProposalToRow(proposal, fields, 1, users, definitions, 'Data_QT1');
const columns = service.buildColumns(fields, 'Data_QT1');
const indexOf = (key) => columns.findIndex((column) => column.key === key);
console.log('GĐKV quản lý (__area_director):', JSON.stringify(row[indexOf('__area_director')]));
console.log('Phòng ban (__area_department):', JSON.stringify(row[indexOf('__area_department')]));
console.log('Giám đốc TTKD (__center_director):', JSON.stringify(row[indexOf('__center_director')]));
process.exit(0);
