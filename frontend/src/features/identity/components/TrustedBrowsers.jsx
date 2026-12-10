import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../AuthContext';
import { trustedBrowserService } from '../../../services/api';
import Dialog from '../../../components/ui/Dialog';

const labels = { ACTIVE: 'Còn hiệu lực', EXPIRED: 'Hết hạn', REVOKED: 'Đã thu hồi' };
const date = value => value ? new Date(value).toLocaleString('vi-VN') : '—';

export default function TrustedBrowsers({ userId }) {
  const { token, logout } = useAuth();
  const [rows, setRows] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const revision = useRef(0);
  const mutation = useRef(false);

  const load = useCallback(async () => {
    const requestId = ++revision.current;
    setRows([]);
    setError('');
    setLoading(true);
    try {
      const result = await trustedBrowserService.list(token, userId);
      if (!result.success || !Array.isArray(result.data)) throw new Error(result.message || 'Không tải được trình duyệt tin cậy.');
      if (requestId === revision.current) setRows(result.data);
    } catch (cause) {
      if (requestId === revision.current) setError(cause.message || 'Không tải được trình duyệt tin cậy.');
    } finally {
      if (requestId === revision.current) setLoading(false);
    }
  }, [token, userId]);

  useEffect(() => {
    setSelected(null);
    if (token) load();
    return () => { revision.current += 1; };
  }, [load, token]);

  async function revoke() {
    if (!selected || mutation.current) return;
    mutation.current = true;
    setBusy(true);
    const target = selected;
    const requestId = revision.current;
    try {
      const result = await trustedBrowserService.revoke(token, target.id, target.version);
      if (!result.success) throw new Error(result.message || 'Không thu hồi được trình duyệt.');
      if (target.current_browser) {
        const signedOut = await logout({ alreadyRevoked: true });
        if (signedOut?.success === false) throw new Error(signedOut.message);
      } else if (requestId === revision.current) {
        setSelected(null);
        await load();
      }
    } catch (cause) {
      if (requestId === revision.current) {
        setSelected(null);
        await load();
        setError(`${cause.message || 'Không nhận được kết quả thu hồi.'} Hãy kiểm tra trạng thái trước khi thử lại.`);
      }
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }

  return <section className="card bg-base-100 shadow-sm border border-base-300 mt-6">
    <div className="card-body">
      <div className="flex items-center justify-between gap-2">
        <h3 className="card-title">Trình duyệt tin cậy</h3>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || loading} onClick={load}>Làm mới</button>
      </div>
      {error && <div role="alert" className="alert alert-error">{error}</div>}
      {loading ? <p role="status">Đang tải trình duyệt...</p> : <div className="overflow-x-auto">
        <table className="table"><thead><tr><th>Trình duyệt</th><th>Tạo lúc</th><th>Xác thực gần nhất</th><th>Hết hạn</th><th>Trạng thái</th><th>Thao tác</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td><code>{row.id.slice(0, 8)}…</code>{row.current_browser && <div>Trình duyệt hiện tại</div>}</td>
            <td>{date(row.created_at)}</td><td>{date(row.verified_at)}</td><td>{date(row.expires_at)}</td>
            <td>{labels[row.effective_status] || row.effective_status}</td>
            <td>{row.effective_status === 'ACTIVE' && <button type="button" className="btn btn-warning btn-xs" disabled={busy}
              onClick={() => setSelected(row)}>Quên trình duyệt</button>}</td>
          </tr>)}
          {!rows.length && !error && <tr><td colSpan={6}>Không có trình duyệt tin cậy.</td></tr>}</tbody>
        </table>
      </div>}
      <Dialog isOpen={Boolean(selected)} portal title="Quên trình duyệt" onClose={() => { if (!busy) setSelected(null); }}>
        <p>Thu hồi quyền tin cậy của trình duyệt đã chọn?</p>
        {selected?.current_browser && <p role="alert" className="alert alert-warning mt-3">Đây là trình duyệt hiện tại. Bạn sẽ đăng xuất trên các tab.</p>}
        <div className="flex justify-end gap-2 mt-4">
          <button className="btn btn-ghost" disabled={busy} onClick={() => setSelected(null)}>Hủy</button>
          <button className="btn btn-error" disabled={busy} onClick={revoke}>Xác nhận</button>
        </div>
      </Dialog>
    </div>
  </section>;
}
