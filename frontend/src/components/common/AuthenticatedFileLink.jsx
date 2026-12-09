import { useState } from 'react';
import { useAuth } from '../../features/identity/AuthContext';
import { downloadFile, openFileInNewTab } from '../../utils/filePreviewActions';

export default function AuthenticatedFileLink({ file, children, className, title, download = false }) {
  const { token } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const handleClick = async () => {
    setError('');
    setBusy(true);
    try {
      await (download ? downloadFile : openFileInNewTab)(file, token);
    } catch (cause) {
      setError(cause?.message || 'Không thể mở tệp');
    } finally {
      setBusy(false);
    }
  };
  return <>
    <button type="button" className={className} title={title} onClick={handleClick} disabled={busy}>{children}</button>
    {error && <span role="alert" className="text-error text-xs">{error}</span>}
  </>;
}
