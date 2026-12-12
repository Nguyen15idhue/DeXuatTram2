import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../../../../../features/identity/AuthContext";
import {
  proposalSignatureService,
  proposalApprovalService,
} from "../../../../../services/api";
import {
  documentFile,
  ensureDocumentResponse,
  fileName,
  getDocumentSigners,
  isUnsupportedSigningFile,
  reportDocumentName,
} from "../../../../../utils/proposalDocuments";
import PageHeader from "../../../../../components/ui/PageHeader";
import ProposalSigningDocument from "../../../../../components/admin/ProposalSigningDocument";
import SignatureRepairAction from "../components/SignatureRepairAction";
import ProposalSignedFileModal from "../../../../../components/admin/ProposalSignedFileModal";
import ProposalChairmanFilesEditor from "../components/ProposalChairmanFilesEditor";
import ProposalDocumentRecoveryModal from "../components/ProposalDocumentRecoveryModal";
import ProposalStaticInfo from "../../components/ProposalStaticInfo";
import ProposalProgressiveDetails from "../../components/ProposalProgressiveDetails";
import ProposalLocationMapButton from "../../../../../components/admin/ProposalLocationMapButton";
import ProposalActivityButton from "../../components/ProposalActivityButton";
import ProposalTableFieldValue from "../../../../../components/admin/ProposalTableFieldValue";
import ProposalGoogleMapLink from "../../../../../components/admin/ProposalGoogleMapLink";
import { ProposalProposerCell } from "../../../../../components/admin/ProposalLinkCells";
import FileViewer from "../../../../../components/dynamic/FileViewer";
import AuthenticatedImage from "../../../../../components/common/AuthenticatedImage";
import AuthenticatedFileLink from "../../../../../components/common/AuthenticatedFileLink";
import ConfirmDialog from "../../../../../components/ui/ConfirmDialog";
import Toast from "../../../../../components/Toast";
import {
  formatChotTotal,
  formatChotTruRows,
  formatProposedScale,
  formatSignedTime,
  getSignStatusColor,
  getSignStatusLabel,
  SIGN_STATUS,
} from "../../../../../utils/proposalSignature";
import {
  formatProposalCost,
  getFieldValue,
  getProposalFieldLabel,
  getProposalModelCode,
  getProposalAddress,
  getProposalLegalName,
  getProposalPhone,
} from "../../../../../utils/proposalGrading";
import {
  ArrowLeft,
  CheckCircle2,
  Crosshair,
  Download,
  FileSignature,
  FileText,
  LayoutTemplate,
  Paperclip,
  PenSquare,
  Printer,
  RotateCcw,
  Upload,
} from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3000/api";

const formatDate = (value) => {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("vi-VN", { hour12: false });
};

const parseChotRows = (value) => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const formatCurrency = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return "-";
  return `${num.toLocaleString("vi-VN")} ₫`;
};

const InfoItem = ({ label, value }) => (
  <div className="flex flex-col gap-0.5">
    <span className="text-xs text-base-content/60">{label}</span>
    <span className="text-sm font-medium break-words">{value || "-"}</span>
  </div>
);

const AdminProposalSignDetailPage = () => {
  const { id } = useParams();
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const docRef = useRef(null);
  const printRef = useRef(null);
  const printMounted = useRef(false);
  const [printUrl, setPrintUrl] = useState("");
  const [preparingPrint, setPreparingPrint] = useState(false);
  const [printReady, setPrintReady] = useState(false);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [signing, setSigning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [noSignature, setNoSignature] = useState(false);
  const [reworkModal, setReworkModal] = useState(false);
  const [reworkReason, setReworkReason] = useState("");
  const [reworkError, setReworkError] = useState("");
  const [reworkSaving, setReworkSaving] = useState(false);
  const [reworkConfirm, setReworkConfirm] = useState(false);
  const [signedModal, setSignedModal] = useState(false);
  const [chairmanEditor, setChairmanEditor] = useState(false);
  const [viewing, setViewing] = useState(null);
  const [toast, setToast] = useState({ message: "", type: "success" });
  const [documentId, setDocumentId] = useState(null);
  const [recoveryModal, setRecoveryModal] = useState(false);

  useEffect(() => {
    printMounted.current = true;
    return () => { printMounted.current = false; };
  }, []);

  useEffect(() => () => {
    if (printUrl) URL.revokeObjectURL(printUrl);
  }, [printUrl]);

  const printPdf = () => {
    try {
      if (!printRef.current?.contentWindow) throw new Error("Chưa tải xong PDF để in");
      printRef.current.contentWindow.focus();
      printRef.current.contentWindow.print();
    } catch (cause) {
      setToast({
        message: `${cause.message || "Trình duyệt không hỗ trợ in tự động"}. Bạn có thể chọn “Mở PDF để in”.`,
        type: "error",
      });
    }
  };

  const handlePrint = async () => {
    setPreparingPrint(true);
    setPrintReady(false);
    try {
      const { blob } = await proposalSignatureService.downloadSignedDocument(id, token, {
        documentId: activeDocument?.id, format: "pdf",
      });
      if (!printMounted.current) return;
      setPrintUrl(URL.createObjectURL(blob));
    } catch (cause) {
      setToast({ message: cause.message || "Không chuẩn bị được bản in BCĐX", type: "error" });
    } finally {
      if (printMounted.current) setPreparingPrint(false);
    }
  };

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError("");
    try {
      const res = await proposalSignatureService.getDetail(id, token);
      ensureDocumentResponse(res);
      setDetail(res?.data || null);
      setDocumentId((current) =>
        res?.data?.documents?.some(
          (document) => String(document.id) === String(current),
        )
          ? current
          : res?.data?.documents?.[0]?.id || null,
      );
    } catch (err) {
      setError(err?.message || "Không tải được hồ sơ trình ký");
    } finally {
      setLoading(false);
    }
  }, [id, token]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const documents = detail?.documents || [];
  const activeDocument = documents.find(
    (document) => String(document.id) === String(documentId),
  );
  const activeSigners = activeDocument
    ? getDocumentSigners(activeDocument, detail?.signers)
    : detail?.signers || [];
  const activeConfig = activeDocument
    ? activeDocument.my_config ||
      activeSigners.find(
        (signer) =>
          String(signer.user_id) === String(detail?.my_config?.user_id),
      )
    : detail?.my_config;
  const activeInitialConfig = activeDocument?.my_initial_config || null;
  const activeFile = activeDocument
    ? documentFile(activeDocument)
    : detail?.report_files?.[0] || null;
  const activeCanSign =
    (activeDocument ? activeDocument.can_sign : detail?.can_sign) &&
    !isUnsupportedSigningFile(activeFile);
  const activeCanSignInitial = !!activeDocument?.can_sign_initial
    && !isUnsupportedSigningFile(activeFile);

  const handleSign = async () => {
    setSigning(true);
    setToast({ message: "", type: "success" });
    try {
      const response = await proposalSignatureService.sign(
        id,
        token,
        activeDocument?.id,
      );
      if (response && response.success === false) {
        if (String(response?.message || "").includes("chưa tải chữ ký số")) {
          setNoSignature(true);
        } else {
          setToast({
            message: response?.message || "Không ký được",
            type: "error",
          });
        }
        return;
      }
      setToast({ message: "Đã ký BCĐX", type: "success" });
      await loadDetail();
    } catch (err) {
      const message = err?.message || "Không ký được";
      if (String(message).includes("chưa tải chữ ký số")) {
        setNoSignature(true);
      } else {
        setToast({ message, type: "error" });
      }
    } finally {
      setSigning(false);
    }
  };

  const handleSignInitials = async () => {
    setSigning(true);
    setToast({ message: "", type: "success" });
    try {
      const response = await proposalSignatureService.signInitials(
        id,
        token,
        activeDocument?.id,
      );
      if (response && response.success === false) {
        const message = response?.message || "Không ký nháy được";
        if (message.includes("chưa tải chữ ký số")) setNoSignature(true);
        else setToast({ message, type: "error" });
        return;
      }
      setToast({ message: "Đã ký nháy BCĐX", type: "success" });
      await loadDetail();
    } catch (err) {
      const message = err?.message || "Không ký nháy được";
      if (message.includes("chưa tải chữ ký số")) setNoSignature(true);
      else setToast({ message, type: "error" });
    } finally {
      setSigning(false);
    }
  };

  const handleExport = async ({ all = false, chairman = false, fileId, auto = false } = {}) => {
    setExporting(true);
    try {
      const { blob, filename } =
        await proposalSignatureService.downloadSignedDocument(
          id,
          token,
          chairman ? { chairman: true, fileId }
            : auto ? { auto: true }
              : all ? { all: true }
                : { documentId: activeDocument?.id },
        );
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    } catch (err) {
      setToast({
        message: err?.message || "Không xuất được file",
        type: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadAll = async () => {
    setDownloadingAll(true);
    try {
      const { blob, filename } = await proposalSignatureService.downloadAllFiles(id, token);
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    } catch (err) {
      setToast({ message: err?.message || "Không tải được toàn bộ file", type: "error" });
    } finally {
      setDownloadingAll(false);
    }
  };

  const openRework = () => {
    setReworkConfirm(false);
    setReworkModal(true);
    setReworkReason("");
    setReworkError("");
  };

  const handleRework = async () => {
    setReworkError("");
    const reason = String(reworkReason || "").trim();
    if (!reason) {
      setReworkError("Vui lòng nhập lý do yêu cầu làm lại BCĐX");
      return;
    }
    setReworkSaving(true);
    try {
      const response = await proposalSignatureService.requestRework(
        id,
        { reason },
        token,
      );
      if (response && response.success === false) {
        setReworkError(
          response?.message || "Không gửi được yêu cầu làm lại BCĐX",
        );
        return;
      }
      setReworkModal(false);
      setToast({
        message: "Đã yêu cầu làm lại BCĐX — đề xuất quay về bước lập BCĐX",
        type: "success",
      });
      navigate("/admin/proposals/trinh-ky");
    } catch (err) {
      setReworkError(err?.message || "Không gửi được yêu cầu làm lại BCĐX");
    } finally {
      setReworkSaving(false);
    }
  };

  const handleSignedFileUploaded = () => {
    setSignedModal(false);
    setToast({
      message: "Đã tải lên file BCĐX đã ký — đề xuất hoàn thành",
      type: "success",
    });
    loadDetail();
  };

  const withdraw = async () => {
    setSigning(true);
    try {
      ensureDocumentResponse(
        await proposalApprovalService.withdrawSignature(id, token),
      );
      setToast({ message: "Đã thu hồi cấu hình ký", type: "success" });
      await loadDetail();
    } catch (err) {
      setToast({
        message: err.message || "Không thể thu hồi cấu hình ký",
        type: "error",
      });
    } finally {
      setSigning(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <span className="loading loading-spinner loading-lg" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          className="btn btn-ghost btn-sm gap-1"
          onClick={() => navigate("/admin/proposals/trinh-ky")}
        >
          <ArrowLeft size={16} />
          Quay lại
        </button>
        <div className="alert alert-error text-sm">
          {error || "Không tìm thấy hồ sơ trình ký"}
        </div>
      </div>
    );
  }

  const allSigned =
    detail.sign_status === SIGN_STATUS.DONE ||
    detail.sign_status === SIGN_STATUS.CEO_SIGNED;
  const showSignButton = activeCanSign;
  const chotRows = parseChotRows(detail.chot_so_luong_tru);
  const initialProposalData =
    detail.initial_proposal_data &&
    typeof detail.initial_proposal_data === "object"
      ? detail.initial_proposal_data
      : {};
  const proposalInfo = {
    ...detail,
    ...initialProposalData,
    custom_data: initialProposalData.custom_data || detail.custom_data,
  };
  const poleFields = getProposalModelCode(proposalInfo) === "NQ_LK"
    ? ["loai_tru_nq", "loai_tru_lk"].map((key) => ({
        key,
        field: (detail.fieldDefinitions || []).find((item) => item.key === key),
        value: getFieldValue(proposalInfo, key),
      })).filter(({ field, value }) => field?.status !== "inactive" && (field || value))
    : [];

  return (
    <div className="p-4 md:p-6 space-y-3 pb-20">
      <PageHeader
        title={`Chi tiết trình ký — ${detail.ma_de_xuat || `#${detail.id}`}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <ProposalActivityButton proposalId={detail.id} context="signature" />
            <ProposalLocationMapButton proposal={detail} />
            <button
              type="button"
              className="btn btn-outline btn-primary btn-sm gap-1"
              onClick={handleDownloadAll}
              disabled={downloadingAll}
            >
              <Download size={16} />
              {downloadingAll ? "Đang tải…" : "Tải toàn bộ file (ZIP)"}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm gap-1"
              onClick={() => navigate("/admin/proposals/trinh-ky")}
            >
              <ArrowLeft size={16} />
              Quay lại
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm gap-1"
              onClick={() => handleExport({ auto: true })}
              disabled={exporting}
            >
              <Download size={16} />
              {exporting ? "Đang tạo file…" : "Tải BCĐX đã ký nội bộ"}
            </button>
          </div>
        }
      />

      <ProposalProgressiveDetails
        record={detail}
        progress={detail.progress}
        currentStep={6}
        onViewFile={setViewing}
        signers={detail.signers}
        showStepDetails={false}
        showNotes={false}
      />

      {detail.signature_config_conflict && !detail.signed_file_id && (
        <div className="alert alert-error text-sm">
          Cấu hình người ký đang gắn với nhiều file hoặc lặp người ký. Tạm khóa
          ký và tải file; Back Office cần cấu hình lại toàn bộ người ký trên một
          file BCĐX duy nhất.
        </div>
      )}

      <div className="border rounded-lg bg-base-100 p-4 grid gap-3 grid-cols-2 md:grid-cols-4">
        <InfoItem
          label="Người đề xuất"
          value={
            <ProposalProposerCell
              row={detail}
              value={proposalInfo.nguoi_de_xuat ?? proposalInfo.custom_data?.nguoi_de_xuat}
            />
          }
        />
        <InfoItem label="Tên pháp nhân" value={getProposalLegalName(detail)} />
        {/* <InfoItem label="SĐT liên hệ" value={getProposalPhone(detail)} /> */}
        <InfoItem label="Mô hình đầu tư" value={detail.mo_hinh_dau_tu || "-"} />
        <InfoItem label="Địa chỉ" value={getProposalAddress(detail)} />
        <InfoItem
          label="Google Maps"
          value={<ProposalGoogleMapLink proposal={detail} />}
        />
        <InfoItem
          label="Quy mô trụ đề xuất"
          value={formatProposedScale(detail)}
        />
        <InfoItem
          label="Số lượng trụ chốt"
          value={formatChotTruRows(detail.chot_so_luong_tru)}
        />
        <InfoItem
          label="Tổng giá trị chốt"
          value={formatChotTotal(detail.tong_gia_tri_chot)}
        />
        <InfoItem label="Tổng chi phí" value={formatProposalCost(detail)} />
        <InfoItem label="Ngày tạo" value={formatDate(detail.created_at)} />
        <InfoItem
          label="Trạng thái ký"
          value={
            <span
              className="badge badge-sm"
              style={{
                backgroundColor: `${getSignStatusColor(detail.sign_status)}1a`,
                color: getSignStatusColor(detail.sign_status),
                borderColor: getSignStatusColor(detail.sign_status),
              }}
            >
              {getSignStatusLabel(detail.sign_status)}
            </span>
          }
        />
        <InfoItem
          label="Mức độ xem xét"
          value={detail.review_level ? `Mức ${detail.review_level}` : "-"}
        />
      </div>

      {detail.can_view && (
        <>
          <ProposalStaticInfo record={proposalInfo} onViewFile={setViewing} />
          {poleFields.length > 0 && (
            <section className="rounded-xl border border-base-300 bg-base-100 p-4">
              <h2 className="mb-3 text-sm font-semibold">Loại trụ đề xuất</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                {poleFields.map(({ key, field }) => (
                  <div key={key} className="min-w-0">
                    <h3 className="mb-1 text-xs font-semibold text-base-content/60">
                      {getProposalFieldLabel(field || { key })}
                    </h3>
                    {field?.type === "table" ? (
                      <ProposalTableFieldValue record={proposalInfo} field={field} />
                    ) : (
                      <p role="alert" className="text-sm text-error">Không có cấu hình bảng loại trụ hợp lệ.</p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {chotRows.length > 0 && (
        <section className="border rounded-lg bg-base-100 p-4 space-y-2">
          <h2 className="font-semibold text-sm">Chốt số lượng trụ</h2>
          <div className="overflow-x-auto">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>Mô hình</th>
                  <th className="text-right">Số lượng</th>
                  <th>Loại trụ</th>
                  <th className="text-right">Giá chốt</th>
                  <th className="text-right">Thành tiền</th>
                </tr>
              </thead>
              <tbody>
                {chotRows.map((row, index) => {
                  const quantity = Number(row.so_luong) || 0;
                  const price = Number(row.gia_chot) || 0;
                  const amount =
                    row.thanh_tien !== undefined && row.thanh_tien !== null
                      ? Number(row.thanh_tien)
                      : quantity * price;
                  return (
                    <tr key={`chot-${index}`}>
                      <td>{row.mo_hinh || "-"}</td>
                      <td className="text-right">{quantity}</td>
                      <td>{row.loai_tru || "-"}</td>
                      <td className="text-right">{formatCurrency(price)}</td>
                      <td className="text-right">{formatCurrency(amount)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4} className="text-right">
                    Tổng giá trị chốt
                  </th>
                  <th className="text-right">
                    {formatChotTotal(detail.tong_gia_tri_chot)}
                  </th>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      <section className="border rounded-lg bg-base-100 p-4 space-y-3">
        <div className="flex items-start gap-2">
          <LayoutTemplate size={16} className="mt-0.5 text-primary" />
          <div>
            <h2 className="font-semibold text-sm">Bản vẽ layout</h2>
            <p className="text-xs text-base-content/60">
              Tệp do phòng Công nghệ và Quy hoạch đẩy lên
            </p>
          </div>
        </div>
        {(detail.layout_files || []).length === 0 ? (
          <p className="text-sm text-base-content/60">Chưa có bản vẽ layout.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {detail.layout_files.map((file, index) => {
              const name = file.name || `File #${file.id}`;
              const mime = String(file.mime_type || "");
              if (mime.startsWith("image/")) {
                return (
                  <button
                    key={`${file.id}-${index}`}
                    type="button"
                    className="border rounded p-1 hover:border-primary transition-colors"
                    title={name}
                    onClick={() =>
                      setViewing({
                        id: file.id,
                        original_name: file.name,
                        mime_type: file.mime_type,
                      })
                    }
                  >
                    <AuthenticatedImage
                      src={`${API_URL}/files/${file.id}/image`}
                      alt={name}
                      className="h-24 object-contain rounded"
                    />
                  </button>
                );
              }
              return (
                <button
                  key={`${file.id}-${index}`}
                  type="button"
                  className="btn btn-ghost btn-xs gap-1 self-center"
                  title={name}
                  onClick={() =>
                    setViewing({
                      id: file.id,
                      original_name: file.name,
                      mime_type: file.mime_type,
                    })
                  }
                >
                  <Paperclip size={12} />
                  {name}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="border rounded-lg bg-base-100 p-4 space-y-2">
        <h2 className="font-semibold">Ghi chú của phòng Back Office</h2>
        <p className="whitespace-pre-wrap break-words">{detail.back_office_note || "Chưa có ghi chú"}</p>
      </section>

      <section className="border rounded-lg bg-base-100 p-4 space-y-2">
        {documents.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-semibold">
              Hoàn tất ký{" "}
              {
                documents.filter(
                  (document) =>
                    getDocumentSigners(document, detail.signers).length > 0 &&
                    getDocumentSigners(document, detail.signers).every(
                      (signer) => signer.status === "SIGNED",
                    ),
                ).length
              }
              /{documents.length} tài liệu
            </p>
            <select
              aria-label="Tài liệu cần ký"
              className="select select-bordered w-full"
              value={documentId || ""}
              disabled={signing}
              onChange={(event) => setDocumentId(event.target.value)}
            >
              {documents.map((document) => (
                <option key={document.id} value={document.id}>
                  {reportDocumentName(document)} ·{" "}
                  {
                    getDocumentSigners(document, detail.signers).filter(
                      (signer) => signer.status === "SIGNED",
                    ).length
                  }
                  /{getDocumentSigners(document, detail.signers).length} chữ ký
                </option>
              ))}
            </select>
            {activeDocument?.source_file?.id && (
              <AuthenticatedFileLink
                className="link link-primary text-sm"
                file={activeDocument.source_file}
                download
              >
                Tải bản gốc
              </AuthenticatedFileLink>
            )}
            {documents.length > 1 && (
              <button
                type="button"
                className="btn btn-outline btn-sm ml-2"
                onClick={() => handleExport({ all: true })}
                disabled={exporting}
              >
                Tải tất cả (ZIP)
              </button>
            )}
            {isUnsupportedSigningFile(activeFile) && (
              <p className="alert alert-warning text-sm">
                Định dạng .doc không hỗ trợ ký; hãy yêu cầu cập nhật PDF hoặc
                DOCX.
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText size={18} />
            <h2 className="card-title text-base font-semibold">
              Tờ trình BCĐX và vị trí ký
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn-outline btn-sm gap-1"
              onClick={handlePrint} disabled={preparingPrint || !activeFile}>
              <Printer size={15} /> {preparingPrint ? "Đang chuẩn bị bản in…" : "In BCĐX"}
            </button>
            {showSignButton && (
              <>
                <button
                  type="button"
                  className="btn btn-outline btn-xs gap-1"
                  title={`Cuộn tới ô ký của bạn ở trang ${activeConfig?.page || 1}`}
                  onClick={() =>
                    docRef.current?.scrollToOverlay?.(
                      Number(activeConfig?.page) || 1,
                    )
                  }
                >
                  <Crosshair size={13} />
                  Đến vị trí ký của tôi
                </button>
                <span className="badge badge-success badge-sm gap-1">
                  <CheckCircle2 size={12} />
                  Bạn được phân công ký
                </span>
              </>
            )}
            {activeCanSignInitial && (
              <span className="badge badge-secondary badge-sm">
                Bạn được giao ký nháy ({activeInitialConfig?.positions?.length || 0} vị trí)
              </span>
            )}
          </div>
        </div>
        <p className="text-xs text-base-content/60">
          Nhấn "Ký ngay" tại ô ký của bạn để đóng dấu chữ ký số đã tải trong hồ
          sơ cá nhân.
        </p>
        {user?.role === "SUPER_ADMIN" &&
          detail.status === "SIGNATURE_PENDING" &&
          detail.sign_status === "DONE" &&
          !detail.signed_file_id &&
          activeDocument?.source_file?.original_name
            ?.toLowerCase()
            .endsWith(".docx") && (
            <button
              className="btn btn-warning btn-sm mb-2"
              onClick={() => setRecoveryModal(true)}
            >
              Phục hồi BCĐX đã ký
            </button>
          )}
        {activeDocument?.recovery_file && (
          <p className="text-info text-sm mb-2">
            Đang dùng bản phục hồi #{activeDocument.recovery_id}; chữ ký đã được
            đóng băng trong PDF.
          </p>
        )}
        <ProposalSigningDocument
          key={activeDocument?.id || activeFile?.id}
          ref={docRef}
          file={activeFile}
          proposalId={detail.id}
          myConfig={activeConfig}
          signers={activeDocument?.recovery_file ? [] : activeSigners}
          initialSignatures={activeDocument?.initial_signatures || []}
          myInitialConfig={activeInitialConfig}
          canSign={activeCanSign}
          canSignInitial={activeCanSignInitial}
          onSign={handleSign}
          onSignInitials={handleSignInitials}
          signing={signing}
        />
      </section>
      {printUrl && (
        <div className="modal modal-open z-[100]" role="dialog" aria-modal="true" aria-label="In BCĐX">
          <div className="modal-box w-11/12 max-w-6xl">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold">In BCĐX</h3>
              <div className="flex gap-2">
                <button className="btn btn-primary btn-sm" disabled={!printReady} onClick={printPdf}>In lại</button>
                <a className="btn btn-outline btn-sm" href={printUrl} target="_blank" rel="noreferrer">Mở PDF để in</a>
                <button className="btn btn-ghost btn-sm" onClick={() => setPrintUrl("")}>Đóng</button>
              </div>
            </div>
            <iframe ref={printRef} title="PDF in BCĐX" src={printUrl} className="h-[75vh] w-full border-0"
              onLoad={() => { setPrintReady(true); printPdf(); }}
              onError={() => setToast({ message: "Không mở được bản in. Hãy chọn “Mở PDF để in”.", type: "error" })} />
          </div>
        </div>
      )}
      {recoveryModal && activeDocument && (
        <ProposalDocumentRecoveryModal
          proposalId={detail.id}
          document={activeDocument}
          onClose={() => setRecoveryModal(false)}
          onApplied={loadDetail}
        />
      )}

      <section className="border rounded-lg bg-base-100 p-4 space-y-2">
        <div className="flex items-center gap-2">
          <FileSignature size={16} className="text-primary" />
          <h2 className="font-semibold text-sm">
            Người ký chính ({detail.primary_signer_signed}/{detail.primary_signer_total})
          </h2>
        </div>
        <ul className="space-y-1 text-sm">
          {activeSigners.map((signer) => (
            <li
              key={signer.id}
              className="flex items-center justify-between gap-2 border-b last:border-b-0 py-1"
            >
              <span className="truncate">
                {signer.full_name}
                {signer.signer_title ? ` · ${signer.signer_title}` : ""}
              </span>
              <div className="text-right">
                <span className="text-xs text-base-content/60 whitespace-nowrap">
                  {signer.status === "SIGNED"
                    ? `Đã ký ${formatSignedTime(signer.signed_at)}`
                    : "Chờ ký"}
                </span>
                <SignatureRepairAction
                  proposalId={detail.id}
                  signer={signer}
                  onRepaired={loadDetail}
                />
              </div>
            </li>
          ))}
        </ul>
      </section>
      {detail.initial_signature_total > 0 && (
        <section className="border rounded-lg bg-base-100 p-4 space-y-2">
          <div className="flex items-center gap-2">
            <FileSignature size={16} className="text-secondary" />
            <h2 className="font-semibold text-sm">
              Chữ ký nháy ({detail.initial_signature_signed}/{detail.initial_signature_total} người được giao)
            </h2>
          </div>
          <ul className="space-y-1 text-sm">
            {(activeDocument?.initial_signatures || []).map((initial) => (
              <li key={initial.id} className="flex items-center justify-between gap-2 border-b last:border-b-0 py-1">
                <span className="truncate">{initial.full_name} · {initial.positions.length} vị trí</span>
                <span className="text-xs text-base-content/60 whitespace-nowrap">
                  {initial.status === "SIGNED"
                    ? `Đã ký nháy ${formatSignedTime(initial.signed_at)}`
                    : initial.status === "SKIPPED"
                      ? "Bỏ qua theo xác nhận SUPER_ADMIN"
                      : "Chờ ký nháy"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex flex-wrap justify-center gap-2 rounded-full bg-base-100 border shadow-lg px-3 py-2">
        {detail.can_withdraw && (
          <button
            type="button"
            className="btn btn-warning btn-outline btn-sm"
            disabled={signing}
            onClick={withdraw}
          >
            Thu hồi cấu hình ký
          </button>
        )}
        {showSignButton && (
          <button
            type="button"
            className="btn btn-primary btn-sm gap-1 rounded-full"
            onClick={() =>
              docRef.current?.scrollToOverlay?.(Number(activeConfig?.page) || 1)
            }
          >
            <Crosshair size={14} />
            Đến vị trí ký của tôi
          </button>
        )}
        {activeCanSignInitial && (
          <button
            type="button"
            className="btn btn-secondary btn-sm gap-1 rounded-full"
            onClick={() => handleSignInitials()}
            disabled={signing || !detail.has_signature}
          >
            Ký nháy ({activeInitialConfig?.positions?.length || 0})
          </button>
        )}
        {detail.can_request_rework && (
          <button
            type="button"
            className="btn btn-outline btn-error btn-sm gap-1 rounded-full"
            onClick={() => setReworkConfirm(true)}
          >
            <RotateCcw size={14} />
            Yêu cầu làm lại BCĐX
          </button>
        )}
        {allSigned && (
          <>
            <button
              type="button"
              className="btn btn-success btn-sm gap-1 rounded-full"
              onClick={() => handleExport({ auto: true })}
              disabled={exporting}
            >
              <Download size={14} />
              {exporting ? "Đang tạo file…" : "Xuất BCĐX đã ký nội bộ"}
            </button>
            {detail.can_upload_signed && (
              <button
                type="button"
                className="btn btn-primary btn-sm gap-1 rounded-full"
                onClick={() => setSignedModal(true)}
              >
                <Upload size={14} />
                Upload file chủ tịch đã ký
              </button>
            )}
          </>
        )}
      </div>
      {detail.chairman_files?.length > 0 && (
        <section className="card bg-base-100 border p-4 space-y-3">
          <div className="flex flex-wrap justify-between gap-2 items-center">
            <h2 className="font-semibold">
              File BCĐX chủ tịch đã ký ({detail.chairman_files.length})
            </h2>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={exporting}
              onClick={() => handleExport({ chairman: true })}
            >
              Tải tất cả file chủ tịch (ZIP)
            </button>
            {detail.can_manage_chairman_files && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setChairmanEditor(true)}>
                Thêm / thay thế / xóa file
              </button>
            )}
          </div>
          <p className="text-xs text-base-content/60">
            File nguyên bản, không chuyển PDF hoặc đóng dấu lại.
          </p>
          {detail.chairman_files.map((file) => (
            <div key={file.id} className="flex flex-wrap gap-2 items-center">
              <button
                type="button"
                className="link text-left flex-1"
                onClick={() => setViewing(file)}
              >
                {file.original_name}
              </button>
              <span className="text-xs">
                {(Number(file.size || 0) / 1024 / 1024).toFixed(2)}MB
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={exporting}
                onClick={() => handleExport({ chairman: true, fileId: file.id })}
              >
                Tải nguyên bản
              </button>
            </div>
          ))}
        </section>
      )}
      <ProposalChairmanFilesEditor open={chairmanEditor} proposalId={id}
        files={detail.chairman_files || []} onClose={() => setChairmanEditor(false)}
        onSaved={async () => { setChairmanEditor(false); await loadDetail(); setToast({ message: "Đã cập nhật file chủ tịch", type: "success" }); }} />

      <ConfirmDialog
        isOpen={reworkConfirm}
        title="Yêu cầu làm lại BCĐX"
        message="Đề xuất sẽ quay về trạng thái Chờ cập nhật lại BCĐX và tạo yêu cầu cho người đề xuất cùng các cấp trên. Tiến hành?"
        cancelText="Hủy"
        confirmText="Tiếp tục"
        type="warning"
        onCancel={() => setReworkConfirm(false)}
        onConfirm={openRework}
      />

      {reworkModal && (
        <dialog className="modal modal-open" style={{ zIndex: 60 }}>
          <div className="modal-box max-w-lg">
            <div className="flex items-start justify-between gap-2 mb-3">
              <div>
                <h3 className="font-bold text-lg">Yêu cầu làm lại BCĐX</h3>
                <p className="text-sm text-base-content/70">
                  Mã đề xuất: {detail.ma_de_xuat || `#${detail.id}`}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-circle"
                onClick={() => setReworkModal(false)}
                disabled={reworkSaving}
                title="Đóng"
              >
                ×
              </button>
            </div>
            <textarea
              className="textarea textarea-bordered w-full min-h-24"
              placeholder="Nhập lý do yêu cầu làm lại BCĐX (bắt buộc)"
              value={reworkReason}
              onChange={(event) => setReworkReason(event.target.value)}
              disabled={reworkSaving}
            />
            {reworkError ? (
              <div className="alert alert-error text-sm py-2 mt-2">
                {reworkError}
              </div>
            ) : null}
            <div className="modal-action">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setReworkModal(false)}
                disabled={reworkSaving}
              >
                Hủy
              </button>
              <button
                type="button"
                className="btn btn-primary gap-1"
                onClick={handleRework}
                disabled={reworkSaving}
              >
                {reworkSaving ? (
                  <span className="loading loading-spinner loading-sm" />
                ) : (
                  <PenSquare size={16} />
                )}
                Gửi yêu cầu
              </button>
            </div>
          </div>
          <form
            method="dialog"
            className="modal-backdrop"
            onClick={reworkSaving ? undefined : () => setReworkModal(false)}
          >
            <button type="button">close</button>
          </form>
        </dialog>
      )}

      <ProposalSignedFileModal
        open={signedModal}
        record={detail}
        onClose={() => setSignedModal(false)}
        onSaved={handleSignedFileUploaded}
      />

      <ConfirmDialog
        isOpen={noSignature}
        title="Bạn chưa có chữ ký số"
        message="Vui lòng tải lên ảnh chữ ký số trong phần Quản lý chữ ký số, sau đó quay lại đây để ký BCĐX."
        cancelText="Để sau"
        confirmText="Cấu hình ngay"
        type="warning"
        onCancel={() => setNoSignature(false)}
        onConfirm={() => {
          setNoSignature(false);
          navigate("/admin/e-sign");
        }}
      />

      {viewing && (
        <FileViewer
          file={viewing}
          onClose={() => setViewing(null)}
          fullScreen
        />
      )}

      <Toast
        message={toast.message}
        type={toast.type}
        onClose={() => setToast({ message: "", type: "success" })}
      />
    </div>
  );
};

export default AdminProposalSignDetailPage;
