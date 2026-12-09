import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../features/identity/AuthContext';
import { api } from '../../services/api';
import FileViewer from '../../components/dynamic/FileViewer';

export default function FileAccessPage() {
  const { id } = useParams();
  const { user, token } = useAuth();
  const [file, setFile] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!user || !token) return undefined;
    let cancelled = false;
    setFile(null);
    setError('');
    if (!/^[1-9]\d*$/.test(id)) {
      setError('Mã file không hợp lệ');
      return undefined;
    }
    setLoading(true);
    api.getWithAuth(`/files/${id}`, token)
      .then(result => {
        if (cancelled) return;
        if (!result.success || !result.data) throw new Error(result.message || 'Không thể mở file');
        setFile(result.data);
      })
      .catch(cause => { if (!cancelled) setError(cause.message || 'Không thể mở file'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id, token, user]);

  if (!user) {
    return <div className="card bg-base-100 shadow p-6">
      <p>Đăng nhập để mở file và kiểm tra quyền truy cập.</p>
      <Link className="btn btn-primary mt-3" to="/login" state={{ returnTo: `/xem-tep/${id}` }}>Đăng nhập</Link>
    </div>;
  }
  return <div className="w-full max-w-6xl">
    {loading && <p role="status">Đang tải file...</p>}
    {error && <div role="alert" className="alert alert-error">{error}</div>}
    {file && <FileViewer file={file} inline inlineHeight="70vh" />}
  </div>;
}
