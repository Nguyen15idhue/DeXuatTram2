import { useState, useEffect, useMemo } from "react";
import { X, History, ArrowDownUp } from "lucide-react";
import { proposalLogService } from "../../../../services/api";
import { useAuth } from "../../../../features/identity/AuthContext";
import useMapStatuses from "../../../../hooks/useMapStatuses";
import { getStatusLabel } from "../../../../utils/mapStatuses";
import { useNumberedProposalStatuses } from "../../../../contexts/ProposalStatusContext";
import { getNumberedProposalStatusLabel } from "../../../../utils/proposalStatus";

const STATUS_DOT = {
  PENDING: "#facc15",
  REVIEWING: "#3b82f6",
  APPROVED: "#16a34a",
  REJECTED: "#dc2626",
  CANCELLED: "#6b7280",
  CONTRACT_SIGNED: "#0d9488",
  ACTIVE: "#0d9488",
  CONTRACT_FAILED: "#f59e0b",
  ARCHIVED: "#8b5cf6",
  PRINCIPLE_APPROVED: "#6366f1",
  GRADING: "#f59e0b",
  GDTTKD_EVALUATING: "#7c3aed",
  RE_GRADING: "#6366f1",
  RE_GDTTKD_EVALUATING: "#8b5cf6",
  TGD_REVIEW: "#be123c",
  DESIGNING: "#0891b2",
  INFOR_WAITING: "#f97316",
  PROPOSAL_REPORT_CREATING: "#0d9488",
  PROPOSAL_REPORT_RE_CREATING: "#f59e0b",
  PROPOSAL_REPORT_REVIEWING: "#2563eb",
  PROPOSAL_REPORT_UPDATING: "#f97316",
  SIGNATURE_PENDING: "#9333ea",
  COMPLETED: "#16a34a",
};

const ACTION_LABEL = {
  created: "Tạo đề xuất",
  on_station_deleted: "Xóa ON trạm",
  updated: "Cập nhật nội dung",
  status_change: "Đổi trạng thái",
  status_change_denied: "Đổi trạng thái bị chặn",
  station_created: "Tạo trạm",
  auto_failed: "Tự động thất bại",
  info_completed: "Xác nhận đủ thông tin",
  info_reopened: "Mở lại bổ sung",
  deadline_extended: "Gia hạn bổ sung",
  deadline_expiring: "Sắp hết hạn bổ sung",
  deadline_overdue: "Quá hạn bổ sung",
  grading_updated: "Chấm điểm Quy hoạch / Pháp lý",
  review_regrade_requested: "Yêu cầu chấm điểm lại",
  review_to_tgd: "Trình Tổng giám đốc",
  review_cancelled: "Xác nhận hủy đề xuất",
  review_approved: "Tổng giám đốc duyệt đề xuất",
  review_rejected: "Tổng giám đốc không duyệt",
  review_level_changed: "Cập nhật mức độ xem xét",
  layout_updated: "Cập nhật bản vẽ layout",
  layout_approved: "Duyệt bản vẽ layout",
  layout_supplement_requested: "Yêu cầu bổ sung thông tin vẽ layout",
  layout_cancelled: "Hủy đề xuất ở bước đánh giá layout",
  report_uploaded: "Tải lên tờ trình BCĐX",
  report_pdf_converted: "Chuyển tờ trình BCĐX sang PDF",
  report_pdf_failed: "Chuyển PDF thất bại",
  signature_config_withdrawn: "Thu hồi cấu hình ký BCĐX",
  signature_image_repaired: "Phục hồi ảnh chữ ký bằng chữ ký hồ sơ mới",
  report_revision_requested: "Yêu cầu tạo lại tờ trình BCĐX",
  report_update_requested: "Yêu cầu cập nhật thông tin BCĐX",
  signature_configured: "Cấu hình trình ký BCĐX",
};

const SOURCE_LABEL = {
  user: "Người dùng",
  script: "Script demo",
  system_auto: "Tự động",
  admin_override: "Admin ghi đè",
  import: "Nhập Excel",
};

const fmtTime = (t) => {
  if (!t) return "—";
  return new Date(t).toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
};

const RAW_LABELS = {
  fields_updated: "Trường đã cập nhật",
  old_deadline: "Hạn cũ",
  new_deadline: "Hạn mới",
  days: "Số ngày gia hạn",
  hours: "Số giờ gia hạn",
  deadline: "Hạn bổ sung",
  attempt: "Lần thử",
  final: "Kết quả cuối",
  error: "Lỗi",
};

const fmtRawValue = (key, v) => {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  if (/deadline/i.test(key)) {
    const t = new Date(v);
    if (!Number.isNaN(t.getTime())) return fmtTime(v);
  }
  return String(v);
};

const ProposalActivityPopup = ({ proposalId, context, requestId, onClose }) => {
  const numberedStatuses = useNumberedProposalStatuses();
  const statusLabel = (value) =>
    numberedStatuses
      ? getNumberedProposalStatusLabel(value, getStatusLabel(value, "proposal"))
      : getStatusLabel(value, "proposal");
  const { token } = useAuth();
  useMapStatuses();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [oldestFirst, setOldestFirst] = useState(false);
  const shown = useMemo(() => {
    const arr = [...items].sort(
      (a, b) => new Date(a.created_at) - new Date(b.created_at) || a.id - b.id,
    );
    return oldestFirst ? arr : arr.reverse();
  }, [items, oldestFirst]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    proposalLogService
      .timeline(proposalId, token, { context, requestId })
      .then((res) => {
        if (cancelled) return;
        if (res.success) setItems(res.data || []);
        else setError(res.message || "Lỗi tải lịch sử");
      })
      .catch((cause) => {
        if (!cancelled) setError(cause.message || "Lỗi kết nối server");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [proposalId, token, context, requestId]);

  const renderItem = (it) => {
    const dot = STATUS_DOT[it.to_status] || "#9ca3af";
    let changed = null;
    try {
      changed =
        typeof it.changed_fields === "string"
          ? JSON.parse(it.changed_fields)
          : it.changed_fields;
    } catch {
      changed = null;
    }
    return (
      <div key={it.id} className="flex gap-3">
        <div className="flex flex-col items-center">
          <span
            className="w-3 h-3 rounded-full mt-1 shrink-0"
            style={{ backgroundColor: dot }}
          />
          <span className="w-px flex-1 bg-base-300" />
        </div>
        <div className="pb-5 flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-sm">
              {ACTION_LABEL[it.action] || it.action}
            </span>
            {(it.action === "status_change" ||
              it.action === "status_change_denied") && (
              <span className="text-xs text-base-content/70">
                {it.from_status ? statusLabel(it.from_status) : "—"} →{" "}
                <b>{it.to_status ? statusLabel(it.to_status) : "—"}</b>
              </span>
            )}
            <span className="badge badge-ghost badge-xs">
              {SOURCE_LABEL[it.source] || it.source}
            </span>
            {it.manual_override ? (
              <span className="badge badge-warning badge-xs">demo/tay</span>
            ) : null}
          </div>
          <div className="text-xs text-base-content/60 mt-0.5">
            {fmtTime(it.created_at)}
            {it.actor_name ? ` · ${it.actor_name}` : ""}
            {it.actor_role ? ` (${it.actor_role})` : ""}
          </div>
          {it.reject_reason && (
            <div className="alert alert-error py-1.5 px-3 mt-2 text-xs">
              <span>
                <b>Lý do:</b> {it.reject_reason}
              </span>
            </div>
          )}
          {changed && Object.keys(changed).length > 0 && (
            <div className="mt-2 border border-base-300 rounded-lg overflow-hidden">
              <table className="table table-xs">
                <thead>
                  <tr className="bg-base-200">
                    <th>Trường</th>
                    <th>Giá trị</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(changed).map(([k, v]) => {
                    const isDiff =
                      v && typeof v === "object" && ("new" in v || "old" in v);
                    const label = (isDiff && v.label) || RAW_LABELS[k] || k;
                    const rawNew = isDiff ? v.new : v;
                    const newText = isDiff
                      ? (rawNew ?? "") === ""
                        ? "—"
                        : String(rawNew)
                      : fmtRawValue(k, rawNew);
                    return (
                      <tr key={k}>
                        <td className="font-medium">{label}</td>
                        <td className="max-w-[320px] truncate" title={newText}>
                          {newText}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <dialog className="modal modal-open" onClick={(e) => e.stopPropagation()}>
      <div className="modal-box max-w-2xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-lg flex items-center gap-2">
            <History size={18} className="text-primary" />
            Hoạt động đề xuất #{proposalId}
          </h3>
          <div className="flex items-center gap-2">
            <button
              className="btn btn-ghost btn-sm gap-1"
              title={
                oldestFirst
                  ? "Đang xem cũ nhất — bấm để xem mới nhất"
                  : "Đang xem mới nhất — bấm để xem cũ nhất"
              }
              onClick={() => setOldestFirst((v) => !v)}
            >
              <ArrowDownUp size={14} />
              {oldestFirst ? "Cũ nhất" : "Mới nhất"}
            </button>
            <button
              className="btn btn-ghost btn-sm btn-circle"
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
        </div>
        {loading ? (
          <div className="flex justify-center py-8">
            <span className="loading loading-spinner loading-lg"></span>
          </div>
        ) : error ? (
          <div className="alert alert-error text-sm">{error}</div>
        ) : items.length === 0 ? (
          <div className="text-center py-8 text-base-content/50 text-sm">
            Chưa có hoạt động nào được ghi
          </div>
        ) : (
          <div className="max-h-[60vh] overflow-y-auto pr-1">
            {shown.map(renderItem)}
          </div>
        )}
        <div className="modal-action">
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
      <div className="modal-backdrop bg-black/50" onClick={onClose} />
    </dialog>
  );
};

export default ProposalActivityPopup;
