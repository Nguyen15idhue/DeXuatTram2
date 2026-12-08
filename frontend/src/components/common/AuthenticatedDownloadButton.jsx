import { useState } from 'react';
import { useAuth } from '../../features/identity/AuthContext';
import { downloadAuthenticatedFile } from '../../services/api';

export default function AuthenticatedDownloadButton({ endpoint, filename, contentTypes, children, className, title }) {
  const { token } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const download = async () => {
    setError('');
    setBusy(true);
    try { await downloadAuthenticatedFile(endpoint, token, filename, contentTypes); }
    catch (cause) { setError(cause?.message || 'Không thể tải tệp'); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" className={className} title={title} onClick={download} disabled={busy}>{children}</button>
    {error && <span role="alert" className="text-error text-xs">{error}</span>}
  </>;
}
