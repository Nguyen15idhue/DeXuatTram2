import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../../../../features/identity/AuthContext';
import { adminProposalService } from '../../../../services/api';
import DynamicField from '../../../../components/dynamic/DynamicField';
import UserField from '../../../../components/dynamic/UserField';

const GROUPS = {
  identity: 'Người tạo và nguồn đề xuất',
  location: 'Liên hệ và vị trí',
  workflow: 'Trạng thái và tiến trình',
  links: 'Liên kết',
  commitments: 'Trụ chốt',
  dynamic: 'Dữ liệu sinh tự động',
  timestamps: 'Thời gian hệ thống',
  unclassified: 'Trường chưa phân loại'
};

const RELATED = {
  requests: 'Yêu cầu',
  report_documents: 'Tài liệu BCĐX',
  chairman_files: 'File Chủ tịch',
  signature_configs: 'Cấu hình ký',
  initial_signature_configs: 'Cấu hình ký nháy',
  signature_rounds: 'Vòng trình ký',
  commitments: 'Dòng trụ chốt ON',
  deployments: 'Các phần trụ thực tế',
  warehouse_exports: 'Phiếu xuất kho',
  warehouse_imports: 'Phiếu nhập kho',
  invoices: 'Hóa đơn'
};
const USER_KEYS = new Set(['user_id', 'nguoi_de_xuat', 'nguoi_phu_trach', 'sales_quan_ly', 'nguoi_giao_phu_trach']);
const JSON_FIXED_KEYS = new Set(['ma_de_xuat', 'nguoi_de_xuat', 'nguoi_phu_trach', 'sales_quan_ly', 'nguoi_giao_phu_trach']);
const FIXED_LABELS = {
  user_id: 'Người tạo', owner_name: 'Tên liên hệ', owner_phone: 'Số điện thoại liên hệ',
  address: 'Địa chỉ', area: 'Diện tích', land_type: 'Loại đất', description: 'Mô tả',
  latitude: 'Vĩ độ', longitude: 'Kinh độ', ma_de_xuat: 'Mã đề xuất',
  nguoi_de_xuat: 'Người đề xuất', nguoi_phu_trach: 'Người phụ trách',
  sales_quan_ly: 'Sales quản lý', nguoi_giao_phu_trach: 'Người giao phụ trách'
};

const displayValue = (value) => {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
};

const parseCustomData = (value) => {
  if (value === null || value === undefined) return {};
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error('Dữ liệu động của đề xuất không hợp lệ');
    }
  }
  if (parsed === null) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Dữ liệu động của đề xuất không hợp lệ');
  }
  return parsed;
};

export default function AdminProposalDetailEditPage() {
  const { id } = useParams();
  const { token } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setData(null);
    setError('');
    Promise.resolve().then(() => adminProposalService.getDetailEdit(id, token)).then((response) => {
      if (!response?.success || !response.data) throw new Error(response?.message || 'Không thể tải dữ liệu đề xuất');
      if (!response.data.proposal || !Array.isArray(response.data.fields)
        || !Array.isArray(response.data.schema?.columns) || !response.data.related
        || !Array.isArray(response.data.editable?.fixed) || !Array.isArray(response.data.editable?.dynamic)
        || Object.keys(RELATED).some(key => !Array.isArray(response.data.related[key]))) {
        throw new Error('Dữ liệu đề xuất trả về không đầy đủ');
      }
      const customData = parseCustomData(response.data.proposal?.custom_data);
      if (active) setData({ ...response.data, customData });
    }).catch((cause) => {
      if (active) setError(cause?.message || 'Không thể tải dữ liệu đề xuất');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [id, token]);

  const fields = useMemo(() => new Map((data?.fields || []).map(field => [field.key, field])), [data]);
  const custom = data?.customData || {};
  const [kind, fieldKey] = selected.split(':');
  const field = fields.get(fieldKey);
  const currentValue = kind === 'dynamic' || JSON_FIXED_KEYS.has(fieldKey)
    ? custom[fieldKey] ?? null : data?.proposal?.[fieldKey] ?? null;

  const selectField = (event) => {
    const selection = event.target.value;
    const [nextKind, key] = selection.split(':');
    const value = nextKind === 'dynamic' || JSON_FIXED_KEYS.has(key)
      ? custom[key] ?? null : data?.proposal?.[key] ?? null;
    setSelected(selection);
    setDraft(value);
    setError('');
    setMessage('');
  };

  const save = async (event) => {
    event.preventDefault();
    if (!selected || saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    const value = fieldKey === 'user_id' ? (draft?.id ?? null) : draft;
    let responseReceived = false;
    try {
      const payload = { [kind === 'dynamic' ? 'dynamic_changes' : 'changes']: { [fieldKey]: value } };
      const response = await adminProposalService.updateDetailEdit(id, payload, token);
      responseReceived = true;
      if (!response?.success || !response.data?.changes) throw new Error(response?.message || 'Không thể lưu thông tin đề xuất');
      const change = response.data.changes[kind === 'dynamic' ? `custom_data.${fieldKey}` : fieldKey];
      if (!change || !Object.hasOwn(change, 'new')) throw new Error('Đã lưu nhưng máy chủ không trả dữ liệu cập nhật; vui lòng tải lại');
      setData(previous => {
        if (kind === 'dynamic' || JSON_FIXED_KEYS.has(fieldKey)) {
          return { ...previous, customData: { ...previous.customData, [fieldKey]: change.new } };
        }
        return { ...previous, proposal: { ...previous.proposal, [fieldKey]: change.new } };
      });
      setDraft(fieldKey === 'user_id' && change.new !== null ? { id: change.new } : change.new);
      setMessage('Đã lưu thông tin đề xuất.');
    } catch (cause) {
      setError(responseReceived ? (cause.message || 'Không thể lưu thông tin đề xuất')
        : 'Không xác nhận được kết quả lưu. Hãy tải lại đề xuất trước khi thử lại.');
    } finally {
      setSaving(false);
    }
  };

  let landOptions = null;
  if (fieldKey === 'land_type') {
    try {
      landOptions = typeof field?.options === 'string' ? JSON.parse(field.options) : field?.options;
    } catch (cause) {
      if (!(cause instanceof SyntaxError)) throw cause;
    }
  }

  return (
    <div className="max-w-6xl mx-auto p-4 space-y-4">
      <button type="button" className="btn btn-ghost btn-sm gap-2" onClick={() => navigate('/admin/proposals')}>
        <ArrowLeft size={16} /> Về danh sách đề xuất
      </button>
      <h1 className="text-xl font-bold">Sửa chi tiết đề xuất #{id}</h1>
      <div role="status" className="alert alert-warning">
        Hiện hỗ trợ sửa từng trường thông thường. Trụ và tài liệu chưa thể sửa tại đây; trạng thái và ON trạm được xử lý ở chức năng riêng.
      </div>
      {loading && <p>Đang tải dữ liệu đề xuất...</p>}
      {error && <div role="alert" className="alert alert-error">{error}</div>}
      {data && (
        <>
          {data.can_save && (
            <form className="card bg-base-100 shadow-sm p-4 space-y-3" onSubmit={save}>
              <h2 className="font-semibold">Sửa thông tin</h2>
              <label className="form-control">
                <span className="label-text">Trường cần sửa</span>
                <select aria-label="Trường cần sửa" className="select select-bordered" value={selected}
                  onChange={selectField} disabled={saving}>
                  <option value="">-- Chọn trường --</option>
                  {data.editable.fixed.map(key => <option key={`fixed:${key}`} value={`fixed:${key}`}>
                    {FIXED_LABELS[key] || fields.get(key)?.label || key}
                  </option>)}
                  {data.editable.dynamic.map(key => <option key={`dynamic:${key}`} value={`dynamic:${key}`}>
                    {fields.get(key)?.label || key}
                  </option>)}
                </select>
              </label>
              {selected && <>
                <p className="text-sm">Giá trị hiện tại: {displayValue(currentValue)}</p>
                {USER_KEYS.has(fieldKey) ? (
                  <UserField field={{ key: fieldKey, type: 'user' }}
                    value={fieldKey === 'user_id' && draft !== null && typeof draft !== 'object' ? { id: draft } : draft}
                    onChange={setDraft} disabled={saving} />
                ) : fieldKey === 'land_type' ? (
                  Array.isArray(landOptions) ? <select aria-label="Giá trị mới" className="select select-bordered"
                    value={draft ?? ''} onChange={event => setDraft(event.target.value || null)} disabled={saving}>
                    <option value="">-- Chọn loại đất --</option>
                    {landOptions.map(option => <option key={String(option.value)} value={option.value}>{option.label || option.value}</option>)}
                  </select> : <p role="alert" className="text-error">Không tải được cấu hình loại đất.</p>
                ) : (
                  <label>
                    <span className="label-text">Giá trị mới</span>
                    <DynamicField field={kind === 'dynamic' ? field : {
                      key: fieldKey, label: FIXED_LABELS[fieldKey], type: fieldKey === 'description' ? 'textarea' : 'text'
                    }} value={draft} onChange={setDraft} disabled={saving} entityType="station_proposals" />
                  </label>
                )}
                <button className="btn btn-primary" type="submit" disabled={saving || (fieldKey === 'land_type' && !Array.isArray(landOptions))}>
                  {saving ? 'Đang lưu...' : 'Lưu'}
                </button>
              </>}
              {message && <p role="status" className="text-success">{message}</p>}
            </form>
          )}
          <section className="card bg-base-100 shadow-sm p-4 space-y-2">
            <h2 className="font-semibold">Dữ liệu liên quan</h2>
            <p>Hồ sơ ON trạm: {data.related?.charging_station ? 'Đã có' : 'Chưa có'}</p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(RELATED).map(([key, label]) => (
                <span key={key} className="badge badge-outline">{label}: {data.related[key].length}</span>
              ))}
            </div>
          </section>
          {Object.entries(GROUPS).map(([group, title]) => {
            const columns = data.schema.columns.filter(column => column.group === group && column.name !== 'custom_data');
            if (!columns.length) return null;
            return (
              <section key={group} className="card bg-base-100 shadow-sm p-4 space-y-2">
                <h2 className="font-semibold">{title}</h2>
                <dl className="grid gap-3 md:grid-cols-2">
                  {columns.map(column => (
                    <div key={column.name} className="min-w-0">
                      <dt className="text-sm font-medium">{fields.get(column.name)?.label || column.name}</dt>
                      <dd className="whitespace-pre-wrap break-words text-sm">{displayValue(data.proposal?.[column.name])}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
          <section className="card bg-base-100 shadow-sm p-4 space-y-2">
            <h2 className="font-semibold">Trường dữ liệu động</h2>
            <dl className="grid gap-3 md:grid-cols-2">
              {Object.entries(custom).map(([key, value]) => (
                <div key={key} className="min-w-0">
                  <dt className="text-sm font-medium">{fields.get(key)?.label || key}</dt>
                  <dd className="whitespace-pre-wrap break-words text-sm">{displayValue(value)}</dd>
                </div>
              ))}
            </dl>
            {!Object.keys(custom).length && <p>Không có dữ liệu động.</p>}
          </section>
        </>
      )}
    </div>
  );
}
