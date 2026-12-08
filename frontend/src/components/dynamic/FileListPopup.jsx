import { useState, useCallback } from 'react';
import { useAuth } from '../../features/identity/AuthContext';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import FileViewer from './FileViewer';
import { downloadFile, fetchFileResponse, openFileInNewTab } from '../../utils/filePreviewActions';

const getFileIcon = (file) => {
  const mime = (file.mime_type || '').toLowerCase();
  const name = (file.original_name || file.name || '').toLowerCase();
  if (mime.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp|svg)$/.test(name)) return '🖼️';
  if (mime.startsWith('video/') || /\.(mp4|webm|mov)$/.test(name)) return '🎬';
  if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|ogg)$/.test(name)) return '🎵';
  if (mime.includes('pdf') || name.endsWith('.pdf')) return '📄';
  if (mime.includes('word') || name.endsWith('.doc') || name.endsWith('.docx')) return '📝';
  if (mime.includes('excel') || name.endsWith('.xls') || name.endsWith('.xlsx')) return '📊';
  return '📁';
};

const FileListPopup = ({ files = [], onClose, title = 'Danh sách file', entity, entityId }) => {
  const { token } = useAuth();
  const [viewingFile, setViewingFile] = useState(null);
  const [selected, setSelected] = useState({});
  const [downloading, setDownloading] = useState(false);
  const [actionError, setActionError] = useState('');

  const list = Array.isArray(files) ? files : files ? [files] : [];

  const toggleSelect = useCallback((idx) => {
    setSelected(prev => ({ ...prev, [idx]: !prev[idx] }));
  }, []);

  const toggleSelectAll = useCallback(() => {
    const allSelected = list.length > 0 && list.every((_, i) => selected[i]);
    const newSel = {};
    if (!allSelected) list.forEach((_, i) => { newSel[i] = true; });
    setSelected(newSel);
  }, [list, selected]);

  const selectedCount = Object.values(selected).filter(Boolean).length;

  const handleDownloadSelected = useCallback(async () => {
    const filesToDownload = list.filter((_, i) => selected[i]);
    if (filesToDownload.length === 0) return;

    setDownloading(true);
    setActionError('');
    try {
      if (filesToDownload.length === 1) {
        await downloadFile(filesToDownload[0], token);
      } else {
        const blobs = await Promise.all(filesToDownload.map(async (file, index) => {
          try {
            const response = await fetchFileResponse(file, token);
            return await response.blob();
          } catch (error) {
            throw new Error(`Không thể tải tệp ${index + 1}: ${error.message}`);
          }
        }));
        const zip = new JSZip();
        const folder = zip.folder('files');
        const names = new Set();
        filesToDownload.forEach((file, index) => {
          const base = String(file.original_name || file.name || `file_${index + 1}`).replace(/[\\/]/g, '_');
          const dot = base.lastIndexOf('.');
          const stem = dot > 0 ? base.slice(0, dot) : base;
          const ext = dot > 0 ? base.slice(dot) : '';
          let name = base;
          let suffix = 2;
          while (names.has(name.toLowerCase())) name = `${stem}_${suffix++}${ext}`;
          names.add(name.toLowerCase());
          folder.file(name, blobs[index]);
        });
        const content = await zip.generateAsync({ type: 'blob' });
        saveAs(content, `tonghop_${Date.now()}.zip`);
      }
    } catch (err) {
      console.error('Download error:', err);
      setActionError(err?.message || 'Không thể tải file');
    } finally {
      setDownloading(false);
    }
  }, [list, selected, token]);

  const handleViewFile = useCallback((file) => {
    setViewingFile(file);
  }, []);

  const handleOpenNewTab = useCallback(async (file) => {
    setActionError('');
    try {
      await openFileInNewTab(file, token);
    } catch (err) {
      console.error('Open new tab error:', err);
      setActionError(err?.message || 'Không thể mở file trong trang mới');
    }
  }, [token]);

  if (viewingFile) {
    return (
      <FileViewer
        file={viewingFile}
        onClose={() => setViewingFile(null)}
        entity={entity}
        entityId={entityId}
        fullScreen={entity === 'station_proposals'}
      />
    );
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="legacy-modal max-w-[600px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-4">
          <h2 className="m-0">{title}</h2>
          <button className="btn btn-sm btn-secondary" onClick={onClose}>✕</button>
        </div>

        {list.length === 0 ? (
          <div className="text-center p-6 text-gray-400">Không có file nào</div>
        ) : (
          <>
            <div className="mb-3 flex items-center gap-2">
              <label className="text-[13px] flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  className="file-card-checkbox"
                  checked={list.length > 0 && list.every((_, i) => selected[i])}
                  onChange={toggleSelectAll}
                />
                Chọn tất cả ({list.length} file)
              </label>
            </div>

            {actionError && <div className="alert alert-error mb-3 py-2 text-sm" role="alert">{actionError}</div>}
            <div className="flex flex-col gap-2 max-h-[55vh] overflow-y-auto">
              {list.map((file, idx) => {
                const name = file.original_name || file.name || `File ${idx + 1}`;
                return (
                  <div key={idx} className="file-card">
                    <input
                      type="checkbox"
                      className="file-card-checkbox"
                      checked={!!selected[idx]}
                      onChange={() => toggleSelect(idx)}
                    />
                    <span className="file-card-icon">{getFileIcon(file)}</span>
                    <div className="file-card-info">
                      <div className="file-card-name">{name}</div>
                      <div className="file-card-meta">{file.mime_type || file.type || ''}</div>
                    </div>
                    <div className="file-card-actions">
                      <button className="btn btn-sm btn-primary" onClick={() => handleViewFile(file)}>Xem</button>
                      <button className="btn btn-sm btn-secondary" onClick={() => handleOpenNewTab(file)}>Tab mới</button>
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedCount > 0 && (
              <div className="mt-4 text-right pt-3 border-t border-gray-200">
                <button
                  className="btn btn-primary"
                  onClick={handleDownloadSelected}
                  disabled={downloading}
                >
                  {downloading ? 'Đang tải...' : `Tải xuống ${selectedCount} file`}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default FileListPopup;
