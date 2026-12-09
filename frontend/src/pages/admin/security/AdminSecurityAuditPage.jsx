import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../../features/identity/AuthContext';
import { securityAuditService } from '../../../services/api';
import PageHeader from '../../../components/ui/PageHeader';
import Pagination from '../../../components/Pagination';

const ACTIONS = {
  login_success: 'Đăng nhập bằng mật khẩu thành công',
  otp_send: 'Gửi OTP đăng nhập',
  otp_verify: 'Xác minh OTP đăng nhập',
  trusted_login: 'Đăng nhập bằng trình duyệt tin cậy',
  browser_revoke: 'Thu hồi trình duyệt tin cậy',
  recovery_request: 'Yêu cầu khôi phục mật khẩu',
  recovery_verify: 'Xác minh khôi phục mật khẩu',
  recovery_completed: 'Hoàn tất khôi phục mật khẩu',
  recovery_cancelled: 'Hủy khôi phục mật khẩu',
  recovery_send: 'Gửi mã khôi phục mật khẩu',
  admin_revoke_session: 'Quản trị thu hồi một phiên',
  admin_revoke_all: 'Quản trị thu hồi mọi phiên',
  refresh_reuse: 'Phát hiện refresh token đã sử dụng',
  password_change: 'Tự đổi mật khẩu',
  password_reset: 'Quản trị đặt lại mật khẩu',
  account_locked: 'Khóa tài khoản',
  account_unlocked: 'Mở khóa tài khoản',
  role_changed: 'Thay đổi vai trò',
};

const formatDate = value => value ? new Date(value).toLocaleString('vi-VN') : '—';
const ALERT_STATES = { OPEN: 'Mới', ACKNOWLEDGED: 'Đã tiếp nhận', RESOLVED: 'Đã xử lý' };

export default function AdminSecurityAuditPage() {
  const { token } = useAuth();
  const [filters, setFilters] = useState({ action: '', user_id: '', from: '', to: '' });
  const [applied, setApplied] = useState(filters);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [metrics, setMetrics] = useState(null);
  const [error, setError] = useState('');
  const [metricsError, setMetricsError] = useState('');
  const [loading, setLoading] = useState(true);
  const [alertStatus, setAlertStatus] = useState('OPEN');
  const [alertPage, setAlertPage] = useState(1);
  const [alerts, setAlerts] = useState([]);
  const [alertPagination, setAlertPagination] = useState(null);
  const [alertError, setAlertError] = useState('');
  const [alertLoading, setAlertLoading] = useState(true);
  const [alertBusy, setAlertBusy] = useState(false);
  const alertMutation = useRef(false);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    setRows([]);
    setPagination(null);
    const params = { page, limit: 20, ...Object.fromEntries(Object.entries(applied).filter(([, value]) => value)) };
    securityAuditService.events(params, token).then(result => {
      if (!result.success || !Array.isArray(result.data) || !result.pagination) {
        throw new Error(result.message || 'Không tải được nhật ký bảo mật');
      }
      if (!active) return;
      const lastPage = Math.max(1, result.pagination.totalPages);
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setRows(result.data);
      setPagination(result.pagination);
    }).catch(err => {
      if (active) setError(err.message || 'Không tải được nhật ký bảo mật');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [token, applied, page, revision]);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    setMetrics(null);
    setMetricsError('');
    securityAuditService.metrics(token).then(result => {
      if (!result.success || !result.data || !Array.isArray(result.data.data)) {
        throw new Error(result.message || 'Không tải được số liệu chống dò');
      }
      if (active) setMetrics(result.data);
    }).catch(err => {
      if (active) setMetricsError(err.message || 'Không tải được số liệu chống dò');
    });
    return () => { active = false; };
  }, [token, revision]);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    setAlertLoading(true);
    setAlertError('');
    setAlerts([]);
    setAlertPagination(null);
    securityAuditService.alerts({ page: alertPage, limit: 20, status: alertStatus }, token).then(result => {
      if (!result.success || !Array.isArray(result.data) || !result.pagination) {
        throw new Error(result.message || 'Không tải được cảnh báo bảo mật');
      }
      if (!active) return;
      const lastPage = Math.max(1, result.pagination.totalPages);
      if (alertPage > lastPage) {
        setAlertPage(lastPage);
        return;
      }
      setAlerts(result.data);
      setAlertPagination(result.pagination);
    }).catch(err => {
      if (active) setAlertError(err.message || 'Không tải được cảnh báo bảo mật');
    }).finally(() => {
      if (active) setAlertLoading(false);
    });
    return () => { active = false; };
  }, [token, alertPage, alertStatus, revision]);

  async function reviewAlert(alert, state) {
    if (alertMutation.current) return;
    alertMutation.current = true;
    setAlertBusy(true);
    setAlertError('');
    try {
      const result = await securityAuditService.reviewAlert(alert.id, state, alert.version, token);
      if (!result.success) throw new Error(result.message || 'Không cập nhật được cảnh báo');
      setRevision(value => value + 1);
    } catch (err) {
      setAlertError(`${err.message || 'Không nhận được kết quả'}. Tải lại và kiểm tra trước khi thử lại.`);
    } finally {
      alertMutation.current = false;
      setAlertBusy(false);
    }
  }

  const change = (key, value) => setFilters(previous => ({ ...previous, [key]: value }));

  return <div>
    <PageHeader title="Nhật ký bảo mật" subtitle="Chỉ SUPER_ADMIN có quyền xem."
      actions={<button className="btn btn-outline btn-sm" onClick={() => setRevision(value => value + 1)}>Làm mới</button>} />
    <div className="alert alert-info mb-4 text-sm">
      <div>
        <p>Đây là dữ liệu quan sát, không phải lịch sử đầy đủ của mọi lần đăng nhập. Tài khoản liên quan đến lượt OTP sai không chứng minh ai thực hiện.</p>
        <p>Trang chỉ hiển thị sự kiện trong 90 ngày gần nhất. Ghi nhật ký mới là cố gắng ghi sau thao tác và có thể thiếu nếu hệ thống gặp lỗi.</p>
        <p>Cảnh báo theo ngưỡng chưa bật; cần quan sát và thống nhất ngưỡng trước. Phát hiện dùng lại refresh token không khẳng định đã bị tấn công.</p>
      </div>
    </div>
    <section className="mb-6">
      <h2 className="text-lg font-semibold mb-2">Cảnh báo bảo mật</h2>
      <p className="text-sm mb-2">Cảnh báo từ sự kiện thu hồi mọi phiên và phát hiện refresh token đã sử dụng. Chưa có cảnh báo theo ngưỡng hoặc thông báo email.</p>
      <label className="form-control mb-2 w-fit"><span className="label-text mb-1">Trạng thái cảnh báo</span>
        <select className="select select-bordered" value={alertStatus} disabled={alertBusy}
          onChange={event => { setAlertStatus(event.target.value); setAlertPage(1); }}>
          <option value="ALL">Tất cả</option>
          {Object.entries(ALERT_STATES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {alertError && <div role="alert" className="alert alert-error mb-2">{alertError}</div>}
      {alertLoading ? <p role="status">Đang tải cảnh báo...</p> : !alertError && <>
        <div className="overflow-x-auto"><table className="table table-zebra w-full">
          <thead><tr><th>Thời gian</th><th>Sự kiện</th><th>Tài khoản liên quan</th><th>Trạng thái</th><th>Thao tác</th></tr></thead>
          <tbody>{alerts.map(alert => <tr key={alert.id}>
            <td>{formatDate(alert.created_at)}</td><td>{ACTIONS[alert.action] || alert.action}</td>
            <td>{alert.user_name || 'Tài khoản không còn tồn tại'} (#{alert.user_id})</td>
            <td>{ALERT_STATES[alert.state]}</td>
            <td className="space-x-2">
              {alert.state === 'OPEN' && <button className="btn btn-outline btn-xs" disabled={alertBusy}
                onClick={() => reviewAlert(alert, 'ACKNOWLEDGED')}>Tiếp nhận</button>}
              {alert.state !== 'RESOLVED' && <button className="btn btn-outline btn-xs" disabled={alertBusy}
                onClick={() => reviewAlert(alert, 'RESOLVED')}>Đã xử lý</button>}
            </td>
          </tr>)}
          {!alerts.length && <tr><td colSpan={5} className="text-center">Không có cảnh báo phù hợp. Nhật ký có thể thiếu khi ghi sự kiện gặp lỗi.</td></tr>}
          </tbody>
        </table></div>
        {alertPagination && <Pagination {...alertPagination} onPageChange={setAlertPage} />}
      </>}
    </section>
    <section className="mb-6">
      <h2 className="text-lg font-semibold mb-2">Số liệu chống dò trong 24 giờ</h2>
      {metricsError && <div role="alert" className="alert alert-error">{metricsError}</div>}
      {!metrics && !metricsError && <p role="status">Đang tải số liệu...</p>}
      {metrics && !metrics.enabled && <div className="alert alert-warning">Chống dò chưa bật; không có số liệu để kết luận an toàn.</div>}
      {metrics?.enabled && <>
        <p className="text-sm mb-2">Chế độ: {metrics.mode}. Số liệu theo giờ tròn, không tính phần giờ đầu chưa đủ; có thể chưa đủ 24 giờ và không bao gồm các giới hạn khác.</p>
        <p className="text-sm mb-2">ADMITTED là được lớp chống dò tiếp nhận, VALID là mật khẩu hợp lệ, không khẳng định đã cấp phiên. BLOCKED là chặn thật; WOULD_BLOCK chỉ dự kiến chặn. RESERVED không xác nhận email đã được gửi.</p>
        {metrics.data.length === 0 ? <p>Chưa có số liệu trong khoảng này; điều đó không chứng minh không có sự cố.</p> :
          <div className="overflow-x-auto"><table className="table table-zebra">
            <thead><tr><th>Loại</th><th>Kết quả</th><th>Số lượt</th></tr></thead>
            <tbody>{metrics.data.map(row => <tr key={`${row.action}:${row.outcome}`}>
              <td>{row.action}</td><td>{row.outcome === 'WOULD_BLOCK' ? 'WOULD_BLOCK (chỉ quan sát)' : row.outcome}</td><td>{row.attempts}</td>
            </tr>)}</tbody>
          </table></div>}
      </>}
    </section>
    <section>
      <h2 className="text-lg font-semibold mb-2">Sự kiện bảo mật</h2>
      <form className="flex flex-wrap gap-3 items-end mb-4" onSubmit={event => {
        event.preventDefault();
        setPage(1);
        setApplied({ ...filters });
      }}>
        <label className="form-control"><span className="label-text mb-1">Loại sự kiện</span>
          <select className="select select-bordered" value={filters.action} onChange={event => change('action', event.target.value)}>
            <option value="">Tất cả</option>
            {Object.entries(ACTIONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="form-control"><span className="label-text mb-1">ID tài khoản liên quan</span>
          <input className="input input-bordered" inputMode="numeric" pattern="[0-9]*" value={filters.user_id}
            onChange={event => change('user_id', event.target.value)} />
        </label>
        <label className="form-control"><span className="label-text mb-1">Từ ngày (UTC)</span>
          <input className="input input-bordered" type="date" value={filters.from} onChange={event => change('from', event.target.value)} />
        </label>
        <label className="form-control"><span className="label-text mb-1">Đến ngày (UTC)</span>
          <input className="input input-bordered" type="date" value={filters.to} onChange={event => change('to', event.target.value)} />
        </label>
        <button className="btn btn-primary" type="submit">Áp dụng</button>
      </form>
      {error && <div role="alert" className="alert alert-error mb-3">{error}</div>}
      {loading ? <p role="status">Đang tải nhật ký...</p> : !error && <>
        <div className="overflow-x-auto"><table className="table table-zebra w-full">
          <thead><tr><th>Thời gian</th><th>Sự kiện</th><th>Kết quả</th><th>Tài khoản liên quan</th><th>Người thực hiện đã xác định</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td>{formatDate(row.created_at)}</td><td>{ACTIONS[row.action] || row.action}</td><td>{row.outcome}</td>
            <td>{row.user_name || 'Tài khoản không còn tồn tại'} (#{row.user_id})</td>
            <td>{row.actor_id ? `#${row.actor_id}` : 'Không xác định'}</td>
          </tr>)}
          {!rows.length && <tr><td colSpan={5} className="text-center">Không có sự kiện phù hợp.</td></tr>}
          </tbody>
        </table></div>
        {pagination && <Pagination {...pagination} onPageChange={setPage} />}
      </>}
    </section>
  </div>;
}
