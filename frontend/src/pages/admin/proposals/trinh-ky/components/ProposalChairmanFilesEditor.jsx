import { useEffect, useState } from 'react';
import { useAuth } from '../../../../../features/identity/AuthContext';
import { proposalSignatureService } from '../../../../../services/api';
import FileUpload from '../../../../../components/dynamic/FileUpload';
import Dialog from '../../../../../components/ui/Dialog';

const ProposalChairmanFilesEditor = ({ open, proposalId, files, onClose, onSaved }) => {
  const { token } = useAuth();
  const [rows, setRows] = useState([]);
  const [expected, setExpected] = useState([]);
  const [target, setTarget] = useState(null);
  const [uploaded, setUploaded] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRows(files.map(file => ({ ...file, originId: Number(file.id) })));
    setExpected(files.map(file => Number(file.id)));
    setTarget(null);
    setUploaded(null);
    setUploadError('');
    setError('');
  }, [open, files]);

  const stageFile = () => {
    if (!uploaded?.id) return;
    if (rows.some(row => Number(row.id) === Number(uploaded.id))) {
      setError('File đã có trong danh sách');
      return;
    }
    if (target === 'add') {
      setRows(current => [...current, { ...uploaded, originId: null }]);
    } else {
      setRows(current => current.map((row, index) =>
        index === target ? { ...uploaded, originId: row.originId } : row));
    }
    setTarget(null);
    setUploaded(null);
    setError('');
  };

  const save = async () => {
    setConfirm(false);
    setSaving(true);
    setError('');
    try {
      const response = await proposalSignatureService.updateChairmanFiles(proposalId, {
        files: rows.map(row => Number(row.id)),
        expected_files: expected,
        replacements: rows.filter(row => row.originId && Number(row.id) !== row.originId)
          .map(row => ({ old_id: row.originId, new_id: Number(row.id) }))
      }, token);
      if (!response?.success) throw new Error(response?.message || 'Không cập nhật được file chủ tịch');
      await onSaved();
    } catch (failure) {
      setError(failure.message || 'Không cập nhật được file chủ tịch');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog isOpen={open} onClose={saving || uploading ? undefined : onClose} title="Quản lý file BCĐX chủ tịch đã ký" size="xl" portal>
        <p className="text-sm">Giữ ít nhất một file; file gốc không bị xóa. Tối đa 20 file, 20MB mỗi file.</p>
        <div className="space-y-2 my-3">
          {rows.map((row, index) => (
            <div className="flex flex-wrap gap-2 items-center" key={`${row.originId || 'new'}-${row.id}`}>
              <span className="flex-1 break-all">{row.original_name || row.name || `File #${row.id}`}</span>
              <button type="button" className="btn btn-outline btn-xs" disabled={saving || uploading}
                onClick={() => { setTarget(index); setUploaded(null); setUploadError(''); }}>Thay thế</button>
              <button type="button" className="btn btn-outline btn-error btn-xs" disabled={saving || uploading || rows.length <= 1}
                onClick={() => { setRows(current => current.filter((_, i) => i !== index)); setTarget(null); setUploaded(null); }}>Xóa</button>
            </div>
          ))}
        </div>
        <button type="button" className="btn btn-outline btn-sm" disabled={saving || uploading || rows.length >= 20}
          onClick={() => { setTarget('add'); setUploaded(null); setUploadError(''); }}>Thêm file</button>
        {target !== null && (
          <div className="space-y-2 mt-3">
            <p>{target === 'add' ? 'Chọn file bổ sung' : 'Chọn file thay thế'}</p>
            <FileUpload value={uploaded} onChange={setUploaded} entityId={proposalId} entityType="station_proposals"
              accept=".jpg,.jpeg,.png,.gif,.webp,.doc,.docx,.pdf"
              validateFile={file => /\.(jpe?g|png|gif|webp|docx?|pdf)$/i.test(file.name)}
              fileConfig={{ maxSize: 20, maxFiles: 1 }} disabled={saving}
              onUploadingChange={setUploading} onUploadError={setUploadError} />
            <button type="button" className="btn btn-sm" onClick={stageFile} disabled={!uploaded || uploading || !!uploadError}>Dùng file này</button>
          </div>
        )}
        {error && <p role="alert" className="text-error mt-2">{error}</p>}
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving || uploading}>Hủy</button>
          <button type="button" className="btn btn-primary" onClick={() => setConfirm(true)}
            disabled={saving || uploading || !!uploadError || target !== null || !rows.length}>Lưu thay đổi</button>
        </div>
      </Dialog>
      <Dialog isOpen={confirm} onClose={() => setConfirm(false)} title="Xác nhận cập nhật file" size="sm" portal>
        <p>Danh sách file chủ tịch sẽ được cập nhật; file gốc vẫn được giữ.</p>
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={() => setConfirm(false)}>Hủy</button>
          <button type="button" className="btn btn-primary" onClick={save}>Xác nhận</button>
        </div>
      </Dialog>
    </>
  );
};

export default ProposalChairmanFilesEditor;
