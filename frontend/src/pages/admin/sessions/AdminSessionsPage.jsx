import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../../../features/identity/AuthContext';
import { sessionMode } from '../../../features/identity/sessions/sessionMode';
import { adminUserService, sessionAdminService } from '../../../services/api';
import useDebouncedValue from '../../../hooks/useDebouncedValue';
import PageHeader from '../../../components/ui/PageHeader';
import SearchableSelect from '../../../components/ui/SearchableSelect';
import Dialog from '../../../components/ui/Dialog';
import Pagination from '../../../components/Pagination';
import TrustedBrowsers from '../../../features/identity/components/TrustedBrowsers';

const STATES = { ACTIVE: 'Còn hiệu lực', REVOKED: 'Đã thu hồi / vô hiệu', EXPIRED: 'Hết hạn' };
const AUTH_METHODS = {
  PASSWORD_OTP: 'Mật khẩu + OTP',
  PASSWORD_TRUSTED: 'Mật khẩu + trình duyệt tin cậy',
  PASSWORD: 'Mật khẩu',
};
const REASONS = {
  logout: 'Đăng xuất',
  account_changed: 'Tài khoản hoặc mật khẩu đã thay đổi',
  refresh_reuse: 'Phát hiện dùng lại refresh token',
  browser_revoked: 'Đã quên trình duyệt tin cậy',
  admin_revoke: 'SUPER_ADMIN thu hồi phiên',
  admin_revoke_all: 'SUPER_ADMIN thu hồi tất cả',
};
const formatDate = value => value ? new Date(value).toLocaleString('vi-VN') : '—';

export default function AdminSessionsPage() {
  const { token, user, logout } = useAuth();
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim());
  const [userId, setUserId] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState([]);
  const [account, setAccount] = useState(null);
  const [options, setOptions] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [optionsError, setOptionsError] = useState('');
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmation, setConfirmation] = useState(null);
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);

  useEffect(() => {
    if (!token || !sessionMode) return undefined;
    let cancelled = false;
    setOptionsError('');
    adminUserService.getOptions(token).then(response => {
      if (!response.success || !Array.isArray(response.data)) {
        throw new Error(response.message || 'Không tải được danh mục tài khoản');
      }
      if (!cancelled) setOptions(response.data.map(item => ({
        value: String(item.id), label: `${item.full_name} (#${item.id} · ${item.role})`,
      })));
    }).catch(error => {
      if (!cancelled) {
        setOptions([]);
        setOptionsError(error.message || 'Không tải được danh mục tài khoản');
      }
    });
    return () => { cancelled = true; };
  }, [token, revision]);

  useEffect(() => {
    if (!token || !sessionMode) return undefined;
    let cancelled = false;
    setLoading(true);
    setListError('');
    setRows([]);
    setAccount(null);
    setPagination(null);
    sessionAdminService.getAll({
      page, limit, status, search: term, ...(userId ? { user_id: userId } : {}),
    }, token).then(response => {
      if (!response.success || !Array.isArray(response.data) || !response.pagination) {
        throw new Error(response.message || 'Không tải được danh sách phiên');
      }
      if (!cancelled) {
        const lastPage = Math.max(1, response.pagination.totalPages);
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
        setRows(response.data);
        setAccount(response.account);
        setPagination(response.pagination);
      }
    }).catch(error => {
      if (!cancelled) setListError(error.message || 'Không tải được danh sách phiên');
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [token, userId, term, status, page, limit, revision]);

  function confirmAll(target) {
    setActionError('');
    setMessage('');
    setConfirmation({
      all: true, user_id: target.user_id ?? target.id, full_name: target.full_name,
      version: target.user_token_version ?? target.token_version,
    });
  }

  async function revoke() {
    if (!confirmation || mutation.current) return;
    mutation.current = true;
    setBusy(true);
    setActionError('');
    const target = confirmation;
    try {
      const response = target.all
        ? await sessionAdminService.revokeAll(target.user_id, target.version, token)
        : await sessionAdminService.revoke(target.id, target.user_id, token);
      if (!response.success) throw new Error(response.message || 'Không thu hồi được phiên');
      setConfirmation(null);
      if (response.data.current_revoked) {
        if (response.data.audit_warning) window.alert(response.data.audit_warning);
        const result = await logout();
        if (result?.success === false) throw new Error(result.message || 'Vui lòng đăng nhập lại');
        return;
      }
      setMessage(target.all
        ? 'Đã thu hồi các phiên mới và vô hiệu hóa JWT cũ của tài khoản.'
        : 'Đã thu hồi phiên đã chọn. Các phiên khác không bị ảnh hưởng.');
      if (response.data.audit_warning) setActionError(response.data.audit_warning);
      setRevision(value => value + 1);
    } catch (error) {
      setConfirmation(null);
      setActionError(`${error.message || 'Không nhận được kết quả thu hồi'}. Danh sách sẽ được tải lại; hãy kiểm tra trạng thái trước khi thử lại.`);
      setRevision(value => value + 1);
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }

  if (!sessionMode) return <div role="alert" className="alert alert-warning">Quản lý phiên chỉ hoạt động khi bật chế độ phiên mới.</div>;
  const controlsDisabled = busy || Boolean(confirmation);
  const actionsDisabled = controlsDisabled || loading || term !== search.trim();
  const includesCurrent = confirmation && (confirmation.all
    ? confirmation.user_id === user.id : confirmation.is_current);

  return (
    <div>
      <PageHeader title="Quản lý phiên đăng nhập" subtitle="Chỉ SUPER_ADMIN quản lý phiên của toàn bộ tài khoản."
        actions={<button className="btn btn-outline btn-sm" disabled={controlsDisabled} onClick={() => {
          setActionError(''); setMessage(''); setRevision(value => value + 1);
        }}><RefreshCw size={16} /> Làm mới</button>} />
      <div className="alert alert-info mb-4 text-sm">
        <div>
          <p>Danh sách chỉ thống kê phiên access/refresh mới. “Còn hiệu lực” không có nghĩa người dùng đang online.</p>
          <p>JWT cũ không được liệt kê; “Đăng xuất tất cả” vẫn vô hiệu hóa JWT cũ. Phiên hết hạn có thể bị dọn tự động; đây không phải lịch sử đăng nhập.</p>
          <p>Chưa thu thập thiết bị hoặc IP. Hoạt động gần nhất là tương tác được ghi nhận, không phải lần gọi API gần nhất.</p>
        </div>
      </div>
      {[optionsError, listError, actionError].filter(Boolean).map((error, index) =>
        <div key={index} role="alert" className="alert alert-error mb-3">{error}</div>)}
      {message && <div role="status" className="alert alert-success mb-3">{message}</div>}
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <label className="form-control flex-1 min-w-[220px]">
          <span className="label-text mb-1">Tìm phiên theo tên / email</span>
          <input className="input input-bordered" placeholder="Tên hoặc email tài khoản" value={search}
            maxLength={100} disabled={controlsDisabled} onChange={event => { setSearch(event.target.value); setPage(1); }} />
        </label>
        <div className="form-control flex-1 min-w-[240px]">
          <span className="label-text mb-1">Tài khoản đang hoạt động</span>
          <SearchableSelect options={options} value={userId} placeholder="Tất cả tài khoản"
            emptyText="Tất cả tài khoản" searchPlaceholder="Tìm tài khoản theo tên hoặc ID"
            disabled={controlsDisabled || Boolean(optionsError)}
            onChange={value => { setUserId(String(value)); setPage(1); }} />
        </div>
        <label className="form-control">
          <span className="label-text mb-1">Trạng thái phiên</span>
          <select className="select select-bordered" value={status} disabled={controlsDisabled}
            onChange={event => { setStatus(event.target.value); setPage(1); }}>
            <option value="ALL">Tất cả trạng thái</option>
            {Object.entries(STATES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      {account && <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <span>Tài khoản: <strong>{account.full_name}</strong> · {account.email} · {account.role}</span>
        <button className="btn btn-error btn-sm" disabled={actionsDisabled} onClick={() => confirmAll(account)}>
          Đăng xuất tất cả phiên của tài khoản
        </button>
      </div>}
      {loading ? <p role="status">Đang tải phiên đăng nhập...</p> : !listError && <div className="overflow-x-auto">
        <table className="table table-zebra w-full">
          <thead><tr>
            <th>Tài khoản</th><th>Phiên</th><th>Đăng nhập</th><th>Tạo lúc</th><th>Hoạt động gần nhất</th>
            <th>Hết hạn không hoạt động</th><th>Trạng thái</th><th>Thu hồi</th><th>Thao tác</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td><div className="font-medium">{row.full_name}</div><div>{row.email}</div><small>{row.role} · #{row.user_id}</small></td>
            <td><code>{row.id.slice(0, 8)}…</code>{row.is_current && <div className="badge badge-info">Phiên hiện tại</div>}
              <div>{row.remember ? 'Ghi nhớ · 30 ngày' : 'Thông thường · 7 ngày'}</div></td>
            <td><div>{AUTH_METHODS[row.auth_method] || '—'}</div>
              {row.otp_verified_at && <div className="text-sm">Xác thực OTP: {formatDate(row.otp_verified_at)}</div>}
              {row.has_browser != null && <div className="text-sm">{row.has_browser ? 'Có liên kết trình duyệt' : 'Không liên kết trình duyệt'}</div>}
            </td>
            <td>{formatDate(row.created_at)}</td><td>{formatDate(row.last_activity_at)}</td><td>{formatDate(row.expires_at)}</td>
            <td>{STATES[row.status]}</td>
            <td>{formatDate(row.revoked_at)}<div className="text-sm">{REASONS[row.revoke_reason] || row.revoke_reason || ''}</div></td>
            <td><div className="flex flex-col items-start gap-2">
              {row.status === 'ACTIVE' && <button className="btn btn-warning btn-xs" disabled={actionsDisabled} onClick={() => {
                setActionError(''); setMessage(''); setConfirmation({ ...row, all: false });
              }}>Thu hồi phiên</button>}
              <button className="btn btn-outline btn-error btn-xs" disabled={actionsDisabled} onClick={() => confirmAll(row)}>
                Đăng xuất tất cả
              </button>
            </div></td>
          </tr>)}
          {!rows.length && <tr><td colSpan={9} className="text-center">Không có phiên phù hợp. Tài khoản dùng JWT cũ có thể không xuất hiện trong bảng.</td></tr>}
          </tbody>
        </table>
      </div>}
      {pagination && <Pagination page={page} totalPages={pagination.totalPages} total={pagination.total}
        pageSize={limit} onPageChange={value => { if (!controlsDisabled) setPage(value); }}
        onPageSizeChange={value => { if (!controlsDisabled) { setLimit(value); setPage(1); } }} />}
      {user?.role === 'SUPER_ADMIN' && userId && <TrustedBrowsers key={userId} userId={userId} />}
      <Dialog isOpen={Boolean(confirmation)} portal title={confirmation?.all ? 'Đăng xuất tất cả phiên' : 'Thu hồi phiên đăng nhập'}
        onClose={() => { if (!mutation.current) setConfirmation(null); }}>
        <p>Bạn xác nhận {confirmation?.all ? 'đăng xuất tất cả phiên của' : 'thu hồi phiên đã chọn của'} <strong>{confirmation?.full_name}</strong>?</p>
        <p className="mt-2">{confirmation?.all
          ? 'Thao tác bao gồm mọi phiên mới và JWT cũ, kể cả khi tài khoản chưa có phiên mới trong danh sách. Không khóa tài khoản; người dùng vẫn có thể đăng nhập lại.'
          : 'Chỉ phiên được chọn bị thu hồi. Những lần đăng nhập khác không bị ảnh hưởng.'}</p>
        {includesCurrent && <p role="alert" className="alert alert-warning mt-3">Bao gồm phiên bạn đang sử dụng. Bạn sẽ phải đăng nhập lại.</p>}
        <p className="text-sm mt-2">Thu hồi có hiệu lực với các yêu cầu tiếp theo; dữ liệu đã tải hoặc thao tác đang xử lý không bị thu hồi ngược.</p>
        <div className="flex justify-end gap-2 mt-4">
          <button className="btn btn-ghost" disabled={busy} onClick={() => setConfirmation(null)}>Hủy</button>
          <button className="btn btn-error" disabled={busy} onClick={revoke}>{busy ? 'Đang thu hồi...' : 'Xác nhận thu hồi'}</button>
        </div>
      </Dialog>
    </div>
  );
}
