import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../../../services/api';
import { useAuth } from '../../../features/identity/AuthContext';
import ConfirmDialog from '../../../components/ConfirmDialog';
import SearchableMultiSelect from '../../../components/ui/SearchableMultiSelect';

const endpoint = '/admin/refund-policies';
const tabs = [
  ['current', 'Chính sách hoàn tiền hiện tại'],
  ['past', 'Chính sách hoàn tiền cũ'],
  ['future', 'Chính sách hoàn tiền dự kiến triển khai'],
];
const emptyForm = () => ({ start_date: '', end_date: '', rate: '', max_amount: '', model_ids: [] });

export default function AdminRefundPage() {
  const { section } = useParams();
  const { token } = useAuth();
  const [tab, setTab] = useState('current');
  const [policies, setPolicies] = useState([]);
  const [models, setModels] = useState([]);
  const [canWrite, setCanWrite] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState(null);
  const load = useCallback(async () => {
    const [p, m] = await Promise.all([api.getWithAuth(endpoint, token), api.getWithAuth(`${endpoint}/models`, token)]);
    if (!p?.success || !m?.success) throw new Error(p?.message || m?.message || 'Không tải được dữ liệu hoàn tiền');
    setPolicies(p.data.policies);
    setCanWrite(p.data.permissions.canWrite);
    setModels(m.data);
  }, [token]);
  useEffect(() => {
    if (section !== 'cai-dat') return;
    load().catch(e => setError(e.message));
  }, [load, section]);
  const run = async action => {
    setBusy(true); setError(''); setMessage('');
    try { await action(); await load(); }
    catch (e) { setError(e.message || 'Không thực hiện được thao tác'); }
    finally { setBusy(false); }
  };
  const sync = () => run(async () => {
    const result = await api.postWithAuth(`${endpoint}/models/sync`, {}, token);
    if (!result.success) throw new Error(result.message);
    setMessage(`Đã đồng bộ ${result.data.count} dòng xe.`);
  });
  const openEdit = policy => {
    setEditing(policy);
    setForm({ start_date: policy.start_date, end_date: policy.end_date, rate: policy.rate, max_amount: policy.max_amount ?? '', model_ids: policy.models.map(m => String(m.model_id)) });
    setError('');
  };
  const submit = e => {
    e.preventDefault();
    if (editing?.policy_status === 'current') {
      setConfirm({ kind: 'save' });
    } else save();
  };
  const save = () => {
    setConfirm(null);
    run(async () => {
      const payload = { ...form, version: editing?.version, confirm_active_update: editing?.policy_status === 'current' };
      const response = editing
        ? await api.putWithAuth(`${endpoint}/${editing.id}`, payload, token)
        : await api.postWithAuth(endpoint, payload, token);
      if (!response.success) throw new Error(response.message);
      setForm(null); setEditing(null); setMessage('Đã lưu chính sách.');
    });
  };
  const remove = policy => {
    setConfirm(null);
    run(async () => {
      const response = await api.deleteWithAuth(`${endpoint}/${policy.id}?version=${policy.version}`, token);
      if (!response.success) throw new Error(response.message);
      setMessage('Đã xóa chính sách dự kiến.');
    });
  };
  if (section !== 'cai-dat') {
    return <div className="p-6"><h1 className="text-2xl font-bold">{section === 'phien-sac-raw' ? 'Phiên sạc raw' : section === 'lich-su' ? 'Lịch sử hoàn tiền' : 'Quản lý hoàn tiền'}</h1>
      <p className="mt-4">Chức năng này chưa triển khai; cần thống nhất chi tiết nghiệp vụ và tích hợp CMS.</p></div>;
  }
  const selectedIds = new Set((editing?.models || []).map(m => String(m.model_id)));
  const options = models.filter(m => m.is_active || selectedIds.has(String(m.model_id))).map(m => ({
    value: String(m.model_id), label: `${m.brand_name} — ${m.model_name}${m.is_active ? '' : ' (không còn hoạt động)'}`,
  }));
  return <div className="p-4 md:p-6 space-y-4">
    <h1 className="text-2xl font-bold">Cài đặt hoàn tiền</h1>
    <div className="alert alert-warning">Chưa kết nối nhận phiên, gửi hoàn tiền và nhận kết quả từ CMS. Chính sách chưa tạo giao dịch hoàn tiền.</div>
    {error && <div role="alert" className="alert alert-error">{error}</div>}
    {message && <div role="status" className="alert alert-success">{message}</div>}
    <div className="flex flex-wrap gap-2">
      {canWrite && <><button className="btn btn-primary" disabled={busy} onClick={() => { setEditing(null); setForm(emptyForm()); setError(''); }}>Thêm chính sách</button>
        <button className="btn btn-outline" disabled={busy} onClick={sync}>Đồng bộ dòng xe từ CMS</button></>}
    </div>
    {form && <form className="bg-base-100 border rounded-lg p-4 space-y-3" onSubmit={submit}>
      <h2 className="font-semibold">{editing ? 'Sửa chính sách' : 'Thêm chính sách'}</h2>
      <label className="block">Dòng xe áp dụng
        <SearchableMultiSelect options={options} values={form.model_ids} onChange={v => setForm({ ...form, model_ids: v })} selectedLabel="dòng xe" ariaLabel="Dòng xe áp dụng" />
      </label>
      <div className="grid gap-3 md:grid-cols-2">
        <label>Ngày bắt đầu<input className="input input-bordered w-full" type="date" required disabled={editing?.policy_status === 'current'} value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} /></label>
        <label>Ngày kết thúc (hết ngày)<input className="input input-bordered w-full" type="date" required disabled={editing?.policy_status === 'current'} value={form.end_date} onChange={e => setForm({ ...form, end_date: e.target.value })} /></label>
        <label>Tỷ lệ hoàn tiền (%)<input className="input input-bordered w-full" type="number" min="0" max="100" step="0.0001" required value={form.rate} onChange={e => setForm({ ...form, rate: e.target.value })} /></label>
        <label>Mức hoàn tối đa mỗi phiên (đồng; để trống nếu không giới hạn)<input className="input input-bordered w-full" type="text" inputMode="numeric" pattern="[0-9]{1,18}" value={form.max_amount} onChange={e => setForm({ ...form, max_amount: e.target.value })} /></label>
      </div>
      <div className="flex gap-2"><button type="submit" className="btn btn-primary" disabled={busy}>Lưu</button><button type="button" className="btn" disabled={busy} onClick={() => { setForm(null); setEditing(null); }}>Hủy</button></div>
    </form>}
    <div role="tablist" className="flex flex-wrap gap-2">{tabs.map(([key, label]) => <button key={key} role="tab" aria-selected={tab === key} className={`btn btn-sm ${tab === key ? 'btn-primary' : 'btn-outline'}`} onClick={() => setTab(key)}>{label}</button>)}</div>
    <div className="overflow-x-auto"><table className="table table-zebra w-full">
      <thead><tr><th>Dòng xe áp dụng</th><th>Thời gian</th><th>Tỷ lệ</th><th>Mức tối đa/phiên</th><th>Trạng thái</th>{canWrite && <th>Thao tác</th>}</tr></thead>
      <tbody>{policies.filter(p => p.policy_status === tab).map(p => <tr key={p.id}>
        <td>{p.models.map(m => `${m.brand_name} — ${m.model_name}`).join(', ')}</td>
        <td>{p.start_display} – trước {p.end_exclusive_display} <span className="text-xs">(giờ Việt Nam)</span></td>
        <td>{p.rate}%</td><td>{p.max_amount == null ? 'Không giới hạn' : `${String(p.max_amount).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} đ`}</td>
        <td>{p.policy_status === 'current' ? 'Đang triển khai' : p.policy_status === 'future' ? 'Dự kiến triển khai' : 'Đã kết thúc'}</td>
        {canWrite && <td>{p.policy_status !== 'past' && <button className="btn btn-sm mr-2" disabled={busy} onClick={() => openEdit(p)}>Sửa</button>}
          {p.policy_status === 'future' && <button className="btn btn-sm btn-error" disabled={busy} onClick={() => setConfirm({ kind: 'delete', policy: p })}>Xóa</button>}</td>}
      </tr>)}</tbody>
    </table>{!policies.some(p => p.policy_status === tab) && <p className="p-4 text-center">Chưa có chính sách.</p>}</div>
    <ConfirmDialog isOpen={!!confirm} title={confirm?.kind === 'save' ? 'Sửa chính sách đang triển khai' : 'Xóa chính sách dự kiến'}
      message={confirm?.kind === 'save' ? 'Chính sách cũ sẽ kết thúc ngay và một phiên bản mới có hiệu lực từ thời điểm lưu. Các phiên cũ không được tính lại.' : 'Bạn có chắc muốn xóa chính sách dự kiến này?'}
      onCancel={() => setConfirm(null)} onConfirm={() => confirm?.kind === 'save' ? save() : remove(confirm.policy)} />
  </div>;
}
