import Dialog from '../ui/Dialog';

const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('vi-VN');
};

const statusLabels = { OPEN: 'Đang mở', DONE: 'Đã hoàn thành', CANCELLED: 'Đã đóng' };

const ProposalRevisionHistory = ({ open, onClose, requests = [], loading = false, error = '' }) => (
  <Dialog isOpen={open} onClose={onClose} title="Lịch sử yêu cầu cập nhật BCĐX" size="xl" portal>
    {loading ? <p>Đang tải lịch sử...</p> : error ? (
      <p role="alert" className="text-error">{error}</p>
    ) : !requests.length ? (
      <p>Chưa có yêu cầu BCĐX được ghi nhận. Một số hồ sơ cũ có thể không đủ lịch sử.</p>
    ) : (
      <div className="space-y-3">
        {[...requests].reverse().map((request, index) => (
          <div className="rounded border border-base-300 p-3 text-sm" key={request.id}>
            <p className="font-semibold">
              Lần {requests.length - index} · {formatDate(request.created_at)} · {statusLabels[request.status] || request.status}
            </p>
            <p>Người yêu cầu: {request.requested_by_name || 'Không xác định'}</p>
            <p className="whitespace-pre-wrap break-words">Nội dung: {request.description || 'Không có nội dung'}</p>
            {request.resolution_note && <p className="whitespace-pre-wrap break-words">Kết quả: {request.resolution_note}</p>}
            {request.resolved_at && <p>Hoàn thành: {formatDate(request.resolved_at)} · {request.resolved_by_name || 'Không xác định'}</p>}
          </div>
        ))}
      </div>
    )}
  </Dialog>
);

export default ProposalRevisionHistory;
