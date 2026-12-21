import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import RecordDetailPopup from "../../../../components/admin/RecordDetailPopup";
import ConfirmDialog from "../../../../components/ConfirmDialog";
import { ProposalStatusBadge } from "../../../../components/admin/ProposalTableBadges";
import { adminProposalService } from "../../../../services/api";

const EntryApprovalModal = ({ proposalId, token, viewId, onClose, onCompleted }) => {
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState("");
  const [actionError, setActionError] = useState([]);

  const loadRecord = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const res = await adminProposalService.getById(proposalId, token);
      if (res?.success && res.data) {
        setRecord(res.data);
      } else {
        setLoadError(res?.message || "Không tải được đề xuất");
      }
    } catch {
      setLoadError("Lỗi kết nối server");
    } finally {
      setLoading(false);
    }
  }, [proposalId, token]);

  useEffect(() => {
    loadRecord();
  }, [loadRecord]);

  const runStatus = async (status, reasonText) => {
    if (saving) return;
    setConfirmOpen(false);
    setSaving(status === "GRADING" ? "approve" : "reject");
    setActionError([]);
    try {
      const res = await adminProposalService.updateStatus(
        proposalId,
        status,
        token,
        reasonText,
      );
      if (res?.success) {
        onCompleted({
          status,
          message:
            status === "GRADING"
              ? "Đã duyệt đề xuất — chuyển sang chấm điểm"
              : "Đã từ chối đề xuất và thông báo cho người tạo",
        });
        return;
      }
      setActionError(
        Array.isArray(res?.errors) && res.errors.length
          ? res.errors
          : [res?.message || "Thao tác thất bại"],
      );
    } catch (e) {
      setActionError([e?.message || "Lỗi kết nối server"]);
    } finally {
      setSaving("");
    }
  };

  const renderApprovalBlock = ({ record: popupRecord }) => {
    const current = popupRecord || record;
    if (!current) return null;
    const eligible =
      current.status === "PENDING" &&
      ["CTV", "NPP"].includes(current.owner_role) &&
      current.permissions?.canApproveEntry === true;

    return (
      <div className="popup-section" data-entry-approval="true">
        {actionError.length > 0 && (
          <div className="alert alert-error text-sm mb-3 py-2 items-start">
            <div>
              <ul className="list-disc pl-4">
                {actionError.map((msg, idx) => (
                  <li key={idx}>{msg}</li>
                ))}
              </ul>
              <button
                type="button"
                className="btn btn-outline btn-xs mt-2 gap-1"
                onClick={() => {
                  setActionError([]);
                  loadRecord();
                }}
              >
                <RefreshCw size={12} /> Tải lại đề xuất
              </button>
            </div>
          </div>
        )}
        {eligible ? (
          <>
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle2 size={16} className="text-success shrink-0" />
              <span className="font-semibold">
                Duyệt đề xuất để chuyển sang chấm điểm
              </span>
            </div>
            <p className="text-sm opacity-70 mb-3">
              Mã đề xuất:{" "}
              <strong>{current.ma_de_xuat || `#${current.id}`}</strong>
              {" · "}Người đề xuất:{" "}
              <strong>{current.user_name || current.owner_name || "-"}</strong>
              {" · "}Trạng thái: <ProposalStatusBadge value={current.status} />
            </p>
            {!rejecting ? (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-success btn-sm gap-1"
                  disabled={!!saving}
                  onClick={() => setConfirmOpen(true)}
                >
                  <CheckCircle2 size={14} />
                  {saving === "approve" ? "Đang duyệt..." : "Xác nhận duyệt"}
                </button>
                <button
                  type="button"
                  className="btn btn-error btn-sm gap-1"
                  disabled={!!saving}
                  onClick={() => {
                    setRejecting(true);
                    setActionError([]);
                  }}
                >
                  <XCircle size={14} /> Từ chối
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <label className="label py-0" htmlFor="entry-reject-reason">
                  <span className="label-text">Lý do từ chối *</span>
                </label>
                <textarea
                  id="entry-reject-reason"
                  className="textarea textarea-bordered w-full"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Nhập lý do và nội dung cần chỉnh sửa..."
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-error btn-sm"
                    disabled={!reason.trim() || !!saving}
                    onClick={() => runStatus("REJECTED", reason.trim())}
                  >
                    {saving === "reject" ? "Đang gửi..." : "Xác nhận từ chối"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={!!saving}
                    onClick={() => {
                      setRejecting(false);
                      setReason("");
                      setActionError([]);
                    }}
                  >
                    Quay lại
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="alert alert-warning text-sm gap-2 py-2 items-start">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <div>
              Đề xuất không còn ở trạng thái chờ duyệt hoặc bạn không còn quyền
              duyệt đề xuất này.
              <div className="mt-2">
                <button
                  type="button"
                  className="btn btn-outline btn-xs gap-1"
                  onClick={() => {
                    setActionError([]);
                    loadRecord();
                  }}
                >
                  <RefreshCw size={12} /> Tải lại
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div
          className="legacy-modal legacy-modal-lg"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="loading">Đang tải đề xuất...</div>
        </div>
      </div>
    );
  }

  if (loadError || !record) {
    return (
      <div className="modal-overlay" onClick={saving ? undefined : onClose}>
        <div
          className="legacy-modal legacy-modal-lg"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="empty-state">{loadError || "Không tìm thấy đề xuất"}</div>
          <div className="popup-footer">
            <button
              type="button"
              className="btn btn-outline btn-sm gap-1"
              onClick={loadRecord}
            >
              <RefreshCw size={14} /> Thử lại
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Đóng
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <RecordDetailPopup
        entity="station_proposals"
        record={record}
        viewId={viewId}
        mode="view"
        allowEdit={false}
        beforeActions={renderApprovalBlock}
        onClose={onClose}
      />
      <ConfirmDialog
        isOpen={confirmOpen}
        title="Xác nhận duyệt đề xuất"
        message={`Chuyển đề xuất ${record.ma_de_xuat || `#${record.id}`} sang chấm điểm Quy hoạch & Pháp lý?`}
        confirmText="Xác nhận duyệt"
        type="success"
        onCancel={() => {
          if (!saving) setConfirmOpen(false);
        }}
        onConfirm={() => runStatus("GRADING")}
      />
    </>
  );
};

export default EntryApprovalModal;
