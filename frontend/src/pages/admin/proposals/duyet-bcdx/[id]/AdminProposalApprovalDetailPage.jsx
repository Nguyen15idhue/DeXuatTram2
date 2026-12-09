import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Download,
  FileText,
  Maximize2,
  PenSquare,
  RefreshCw,
  Upload,
  XCircle,
} from "lucide-react";
import PageHeader from "../../../../../components/ui/PageHeader";
import ConfirmDialog from "../../../../../components/ConfirmDialog";
import ReviewActionDialog from "../../../../../components/admin/ReviewActionDialog";
import {
  ProposalModelBadge,
  ProposalStatusBadge,
} from "../../../../../components/admin/ProposalTableBadges";
import FileViewer from "../../../../../components/dynamic/FileViewer";
import AuthenticatedFileLink from "../../../../../components/common/AuthenticatedFileLink";
import AuthenticatedDownloadButton from "../../../../../components/common/AuthenticatedDownloadButton";
import { useAuth } from "../../../../../features/identity/AuthContext";
import {
  API_URL,
  api,
  fieldDefinitionService,
  proposalApprovalService,
  proposalReportService,
} from "../../../../../services/api";
import {
  documentFile,
  ensureDocumentResponse,
} from "../../../../../utils/proposalDocuments";
import ProposalDocumentConversionList from "../../../../../components/admin/ProposalDocumentConversionList";
import ProposalInitialSignatureLayoutEditor from "../../../../../components/admin/ProposalInitialSignatureLayoutEditor";
import useFieldOptions from "../../../../../hooks/useFieldOptions";
import {
  formatProposalCost,
  formatProposedScale,
  getProposalAddress,
  getProposalLegalName,
  getProposalPhone,
} from "../../../../../utils/proposalGrading";
import {
  canConfigureSignature,
  canRequestUpdate,
  getReportFiles,
} from "../../../../../utils/proposalApproval";
import ProposalProgressiveDetails from "../../components/ProposalProgressiveDetails";
import ProposalActivityButton from "../../components/ProposalActivityButton";
import ProposalEnteredFields from "../../components/ProposalEnteredFields";
import ProposalStaticInfo from "../../components/ProposalStaticInfo";
import ProposalLocationMapButton from "../../../../../components/admin/ProposalLocationMapButton";
import ProposalGoogleMapLink from "../../../../../components/admin/ProposalGoogleMapLink";
import ProposalRevisionHistory from "../../../../../components/admin/ProposalRevisionHistory";

const AdminProposalApprovalDetailPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { token } = useAuth();
  const { getSelectOptions } = useFieldOptions("station_proposals", [
    "mo_hinh_dau_tu",
    "status",
  ]);
  const [proposal, setProposal] = useState(null);
  const [fields, setFields] = useState([]);
  const [fieldsError, setFieldsError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [dialogType, setDialogType] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [fileViewing, setFileViewing] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [initialLayouts, setInitialLayouts] = useState({});
  const [initialLayoutFeedback, setInitialLayoutFeedback] = useState({});
  const [savingInitialLayoutDocumentId, setSavingInitialLayoutDocumentId] = useState(null);
  const [converting, setConverting] = useState(false);
  const [manageBusy, setManageBusy] = useState(false);
  const [manageError, setManageError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [replaceTarget, setReplaceTarget] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const fileInputRef = useRef(null);
  const configSectionRef = useRef(null);

  const refreshInitialLayouts = useCallback(async () => {
    if (!token || !id) return;
    try {
      const response = ensureDocumentResponse(
        await proposalApprovalService.getSignatureConfig(id, token),
      );
      const signatureDocuments = response?.data?.documents || [];
      const nextLayouts = Object.fromEntries(signatureDocuments.map((document) => [
        Number(document.id),
        {
          signers: Array.isArray(document.initial_signers) ? document.initial_signers : [],
          candidates: Array.isArray(document.initial_signer_candidates)
            ? document.initial_signer_candidates
            : [],
          version: document.initial_layout_version || "",
          dirty: false,
        },
      ]));
      setInitialLayouts(nextLayouts);
      setInitialLayoutFeedback({});
    } catch (layoutError) {
      setInitialLayoutFeedback({
        load: {
          error: layoutError?.message || "Không tải được cấu hình ký nháy",
        },
      });
    }
  }, [id, token]);

  const loadProposal = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true);
    setError("");
    setFieldsError("");
    try {
      const response = await proposalApprovalService.getProposal(id, token);
      setProposal(response?.data || null);
      const documentsResponse = ensureDocumentResponse(
        await proposalReportService.getDocuments(id, token),
      );
      setDocuments(documentsResponse?.data?.documents || []);
      await refreshInitialLayouts();
      try {
        const fdRes = await fieldDefinitionService.getByEntity("station_proposals");
        if (!fdRes?.success || !Array.isArray(fdRes.data)) {
          throw new Error(fdRes?.message || "Không tải được cấu hình thông tin đề xuất");
        }
        setFields(fdRes.data);
      } catch (fieldError) {
        setFields([]);
        setFieldsError(`Không tải được cấu hình thông tin đề xuất${fieldError?.message ? `: ${fieldError.message}` : ""}`);
      }
    } catch (loadError) {
      setError(loadError?.message || "Không tải được thông tin đề xuất");
    } finally {
      setLoading(false);
    }
  }, [id, refreshInitialLayouts, token]);

  useEffect(() => {
    loadProposal();
  }, [loadProposal]);

  const conversionPending = documents.some((document) =>
    ["PENDING", "PROCESSING"].includes(document.conversion_status),
  );
  const allDocumentsReady =
    documents.length > 0 &&
    documents.every(
      (document) =>
        document.conversion_status === "READY" &&
        document.signing_file?.mime_type === "application/pdf",
    );
  useEffect(() => {
    if (
      !conversionPending ||
      !token ||
      !id ||
      proposal?.status !== "PROPOSAL_REPORT_REVIEWING"
    )
      return undefined;
    let cancelled = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const response = ensureDocumentResponse(
          await proposalReportService.getDocuments(id, token),
        );
        if (cancelled) return;
        const next = response?.data?.documents || [];
        setDocuments(next);
        const proposalResponse = ensureDocumentResponse(
          await proposalApprovalService.getProposal(id, token),
        );
        if (!cancelled) setProposal(proposalResponse.data);
      } catch (error) {
        if (!cancelled)
          setActionError(
            error.message || "Không cập nhật được trạng thái chuyển PDF",
          );
      } finally {
        busy = false;
      }
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [conversionPending, id, token, proposal?.status]);

  const reportFiles =
    documents.length > 0
      ? documents
          .map(documentFile)
          .filter(Boolean)
          .map((file) => ({ ...file, name: file.name || file.original_name }))
      : getReportFiles(proposal);
  const previewFileId = searchParams.get("previewFile");
  const previewFile = reportFiles.find(
    (file) => String(file.id) === previewFileId,
  );
  const modelOptions = getSelectOptions("mo_hinh_dau_tu");
  const statusOptionMap = Object.fromEntries(
    (getSelectOptions("status") || []).map((option) => [option.value, option]),
  );
  const reviewable = proposal?.status === "PROPOSAL_REPORT_REVIEWING";
  const hasUnsavedInitialLayout = Object.values(initialLayouts).some(
    (layout) => layout.dirty,
  );
  const canManageDocuments =
    !!proposal?.permissions?.canConfigure &&
    [
      "PROPOSAL_REPORT_CREATING",
      "PROPOSAL_REPORT_RE_CREATING",
      "PROPOSAL_REPORT_UPDATING",
      "PROPOSAL_REPORT_REVIEWING",
    ].includes(proposal?.status);

  const refreshAfterManage = useCallback(async () => {
    if (!token || !id) return;
    try {
      const [proposalResponse, documentsResponse] = await Promise.all([
        proposalApprovalService.getProposal(id, token),
        proposalReportService.getDocuments(id, token),
      ]);
      const nextProposal = ensureDocumentResponse(proposalResponse)?.data;
      if (nextProposal) setProposal(nextProposal);
      setDocuments(
        ensureDocumentResponse(documentsResponse)?.data?.documents || [],
      );
      await refreshInitialLayouts();
    } catch (err) {
      setManageError(err?.message || "Không tải lại được tài liệu BCĐX");
    }
  }, [id, refreshInitialLayouts, token]);

  const updateInitialLayout = useCallback((documentId, update) => {
    setInitialLayouts((current) => {
      const key = Number(documentId);
      const layout = current[key] || { signers: [], candidates: [], version: "" };
      return {
        ...current,
        [key]: {
          ...layout,
          signers: typeof update === "function" ? update(layout.signers || []) : update,
          dirty: true,
        },
      };
    });
  }, []);

  const saveInitialLayout = async (document) => {
    const documentId = Number(document.id);
    const layout = initialLayouts[documentId];
    if (!layout?.dirty || !document.signing_file?.id) return;
    setSavingInitialLayoutDocumentId(documentId);
    setInitialLayoutFeedback((current) => ({
      ...current,
      [documentId]: { error: "", success: "" },
    }));
    try {
      const response = ensureDocumentResponse(
        await proposalApprovalService.updateInitialSignatureLayout(
          id,
          {
            document_id: documentId,
            file_id: Number(document.signing_file.id),
            expected_version: layout.version,
            initial_signers: layout.signers,
          },
          token,
        ),
      );
      const saved = response?.data;
      setInitialLayouts((current) => ({
        ...current,
        [documentId]: {
          ...current[documentId],
          signers: saved.initial_signers,
          version: saved.initial_layout_version,
          dirty: false,
        },
      }));
      setInitialLayoutFeedback((current) => ({
        ...current,
        [documentId]: {
          error: "",
          success: response?.message || "Đã lưu cấu hình ký nháy",
        },
      }));
    } catch (saveError) {
      setInitialLayoutFeedback((current) => ({
        ...current,
        [documentId]: {
          error: saveError?.message || "Không lưu được cấu hình ký nháy",
          success: "",
        },
      }));
    } finally {
      setSavingInitialLayoutDocumentId(null);
    }
  };

  const uploadDocuments = async (fileList) => {
    const list = Array.from(fileList || []);
    if (!list.length) return;
    const replacing = replaceTarget;
    setManageBusy(true);
    setManageError("");
    setSuccess("");
    try {
      const uploaded = [];
      for (const file of list) {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("originalName", file.name);
        const res = await api.uploadWithAuth("/files/upload", formData, token);
        if (!res?.success || !res.data) {
          throw new Error(res?.message || `Không tải lên được file ${file.name}`);
        }
        uploaded.push(Array.isArray(res.data) ? res.data[0] : res.data);
      }
      const response = replacing
        ? await proposalReportService.replaceDocument(
            id,
            replacing.id,
            uploaded[0],
            token,
          )
        : await proposalReportService.addDocuments(id, uploaded, token);
      ensureDocumentResponse(response);
      await refreshAfterManage();
      setSuccess(
        replacing
          ? "Đã thay thế tài liệu BCĐX. Cấu hình ký ngay bên dưới khi PDF sẵn sàng."
          : "Đã thêm tài liệu BCĐX. Cấu hình ký ngay bên dưới khi PDF sẵn sàng.",
      );
      setReplaceTarget(null);
      requestAnimationFrame(() =>
        configSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        }),
      );
    } catch (err) {
      setManageError(err?.message || "Không cập nhật được tài liệu BCĐX");
      setReplaceTarget(null);
    } finally {
      setManageBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const confirmDeleteDocument = async () => {
    if (!deleteTarget) return;
    setManageBusy(true);
    setManageError("");
    setSuccess("");
    try {
      const response = await proposalReportService.deleteDocument(
        id,
        deleteTarget.id,
        token,
      );
      ensureDocumentResponse(response);
      await refreshAfterManage();
      setSuccess("Đã xóa tài liệu BCĐX");
      setDeleteTarget(null);
    } catch (err) {
      setManageError(err?.message || "Không xóa được tài liệu BCĐX");
    } finally {
      setManageBusy(false);
    }
  };

  const retryConversion = async (documentId) => {
    setConverting(true);
    setError("");
    try {
      const response = ensureDocumentResponse(
        await proposalReportService.convertDocument(id, documentId, token),
      );
      setDocuments((current) =>
        current.map(
          (document) =>
            response?.data?.documents?.find(
              (item) => String(item.id) === String(document.id),
            ) || document,
        ),
      );
      await loadProposal();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setConverting(false);
    }
  };

  const submitAction = async (value) => {
    if (!proposal) return;
    setSaving(true);
    setActionError("");
    try {
      const response =
        dialogType === "reject"
          ? await proposalApprovalService.tgdReject(
              proposal.id,
              { reason: value },
              token,
            )
          : await proposalApprovalService.requestUpdate(
              proposal.id,
              { description: value },
              token,
            );
      setDialogType("");
      setSuccess(
        response?.message ||
          (dialogType === "reject"
            ? "Đã từ chối duyệt BCĐX"
            : "Đã yêu cầu cập nhật thông tin"),
      );
      await loadProposal();
    } catch (actionFailure) {
      setActionError(actionFailure?.message || "Không thực hiện được thao tác");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <span className="loading loading-spinner loading-lg" />
      </div>
    );
  }

  if (error || !proposal) {
    return (
      <div className="space-y-4">
        <div className="alert alert-error">
          {error || "Không tìm thấy đề xuất"}
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => navigate(-1)}
        >
          <ArrowLeft size={16} /> Trở về
        </button>
      </div>
    );
  }

  if (previewFileId) {
    if (!previewFile) {
      return (
        <div className="space-y-4">
          <div className="alert alert-error">
            Không tìm thấy file tờ trình BCĐX.
          </div>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() =>
              navigate(`/admin/proposals/duyet-bcdx/${proposal.id}`)
            }
          >
            <ArrowLeft size={16} /> Quay lại chi tiết
          </button>
        </div>
      );
    }
    return (
      <FileViewer
        file={{
          id: previewFile.id,
          original_name: previewFile.name,
          mime_type: previewFile.mime_type,
        }}
        fullScreen
        onClose={() => navigate(`/admin/proposals/duyet-bcdx/${proposal.id}`)}
      />
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={`Chi tiết duyệt BCĐX — ${proposal.ma_de_xuat || `#${proposal.id}`}`}
        actions={<><ProposalActivityButton proposalId={proposal.id} context="approval" /><ProposalLocationMapButton proposal={proposal} /></>}
      />

      {success && <div className="alert alert-success py-2">{success}</div>}
      {initialLayoutFeedback.load?.error && (
        <div role="alert" className="alert alert-error py-2">
          {initialLayoutFeedback.load.error}
        </div>
      )}
      <ProposalProgressiveDetails
        record={proposal}
        progress={proposal.progress}
        currentStep={5}
        onViewFile={setFileViewing}
        showNotes={false}
        showTgdApprovals
      />
      <section className="rounded-lg border bg-base-100 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Thông tin cơ bản</h2>
          <ProposalStatusBadge
            value={proposal.status}
            optionMap={statusOptionMap}
          />
        </div>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          <DetailField
            label="Mã đề xuất"
            value={proposal.ma_de_xuat || `#${proposal.id}`}
          />
          <DetailField
            label="Tên pháp nhân"
            value={getProposalLegalName(proposal)}
          />
          <DetailField label="SĐT liên hệ" value={getProposalPhone(proposal)} />
          <DetailField label="Mô hình đầu tư">
            <ProposalModelBadge
              value={proposal.mo_hinh_dau_tu}
              options={modelOptions}
            />
          </DetailField>
          <DetailField label="Địa chỉ" value={getProposalAddress(proposal)} />
          <DetailField label="Google Maps">
            <ProposalGoogleMapLink proposal={proposal} />
          </DetailField>
          <DetailField
            label="Quy mô trụ đề xuất"
            value={formatProposedScale(proposal)}
          />
          <DetailField
            label="Tổng chi phí dự kiến"
            value={formatProposalCost(proposal)}
          />
          <DetailField
            label="Người đề xuất"
            value={proposal.user_name || proposal.owner_name}
          />
          <DetailField
            label="Mô tả việc cần làm"
            value={proposal.task_description}
          />
        </dl>
      </section>

      <ProposalStaticInfo record={proposal} onViewFile={setFileViewing} />

      {fieldsError ? (
        <div role="alert" className="alert alert-error">{fieldsError}</div>
      ) : (
        <ProposalEnteredFields record={proposal} fieldDefinitions={fields} onViewFile={setFileViewing} userDetailAccess={proposal.userDetailAccess} />
      )}
      {(documents.length > 0 || canManageDocuments) && (
        <section className="space-y-2 rounded-lg border p-4" ref={configSectionRef}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Tài liệu BCĐX và bản gốc</h2>
            {canManageDocuments && (
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  className="hidden"
                  onChange={(event) => uploadDocuments(event.target.files)}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary gap-1"
                  disabled={manageBusy || hasUnsavedInitialLayout}
                  onClick={() => {
                    setReplaceTarget(null);
                    fileInputRef.current?.click();
                  }}
                >
                  <Upload size={14} /> Thêm file BCĐX
                </button>
              </div>
            )}
          </div>
          {documents.length === 0 ? (
            <div className="alert">
              Chưa có tài liệu BCĐX.
              {canManageDocuments ? ' Bấm "Thêm file BCĐX" để tải lên.' : ''}
            </div>
          ) : (
            <ProposalDocumentConversionList
              documents={documents}
              onRetry={
                proposal.permissions?.canConfigure &&
                canConfigureSignature(proposal) &&
                !hasUnsavedInitialLayout
                  ? retryConversion
                  : undefined
              }
              onReplace={
                canManageDocuments && !hasUnsavedInitialLayout
                  ? (document) => {
                      setReplaceTarget(document);
                      setManageError("");
                      fileInputRef.current?.click();
                    }
                  : undefined
              }
              onDelete={
                canManageDocuments && !hasUnsavedInitialLayout
                  ? (document) => {
                      setManageError("");
                      setDeleteTarget(document);
                    }
                  : undefined
              }
              busy={converting}
              manageBusy={manageBusy}
            />
          )}
          {manageBusy && (
            <p className="text-sm text-base-content/60">
              Đang tải lên và chuyển PDF, vui lòng đợi...
            </p>
          )}
          {manageError && <p className="text-error text-sm">{manageError}</p>}
          {actionError && <p className="text-error text-sm">{actionError}</p>}
          {hasUnsavedInitialLayout && (
            <p role="status" className="text-sm text-warning">
              Hãy lưu cấu hình ký nháy trước khi thay đổi tài liệu hoặc chuyển bước.
            </p>
          )}
          {canManageDocuments && allDocumentsReady && (
            <div className="flex flex-wrap items-center gap-2 rounded border border-success/40 bg-success/5 p-2">
              <span className="text-sm">
                Tài liệu đã sẵn sàng PDF. Cấu hình ký ngay bên dưới.
              </span>
              <button
                type="button"
                className="btn btn-success btn-sm gap-1"
                disabled={!reviewable || hasUnsavedInitialLayout}
                title={
                  hasUnsavedInitialLayout
                    ? "Hãy lưu cấu hình ký nháy trước"
                    : !reviewable
                    ? "Chỉ khả dụng khi đề xuất đang chờ duyệt BCĐX"
                    : ""
                }
                onClick={() =>
                  navigate(
                    `/admin/proposals/duyet-bcdx/${proposal.id}/cau-hinh-ky`,
                  )
                }
              >
                <PenSquare size={14} /> Cấu hình ký ngay
              </button>
            </div>
          )}
        </section>
      )}

      <section className="space-y-3 rounded-lg border bg-base-100 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-semibold">Yêu cầu cập nhật BCĐX: {proposal.revision_request_count || 0} lần</p>
            <p className="whitespace-pre-wrap break-words text-sm">{proposal.latest_revision_description || "Chưa có nội dung yêu cầu được ghi nhận."}</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setHistoryOpen(true)}>Lịch sử yêu cầu cập nhật BCĐX</button>
        </div>
        <div className="flex items-center gap-2">
          <FileText size={18} />
          <h2 className="font-semibold">Tờ trình BCĐX</h2>
        </div>
        {reportFiles.length === 0 ? (
          <div className="alert">Đề xuất chưa có file tờ trình BCĐX.</div>
        ) : (
          <div className="space-y-4">
            {reportFiles.map((file, index) => {
              const fileDetails = {
                ...file,
                original_name: file.name || `Tệp #${file.id || index + 1}`,
              };
              const approvalDocument = documents.find(
                (document) => Number(document.signing_file?.id) === Number(file.id),
              );
              const initialLayout = approvalDocument
                ? initialLayouts[Number(approvalDocument.id)]
                : null;
              const isPdf = (file.mime_type || '').toLowerCase().includes('pdf')
                || String(file.name || file.original_name || '').toLowerCase().endsWith('.pdf');
              const isDocx = (file.mime_type || '').toLowerCase().includes('word')
                || String(file.name || file.original_name || '').toLowerCase().endsWith('.docx')
                || String(file.name || file.original_name || '').toLowerCase().endsWith('.doc');
              if (isPdf || isDocx) {
                const viewUrl = file.id
                  ? `${API_URL}/files/${file.id}/preview`
                  : file.url;
                return (
                  <div key={file.id || file.name || index} className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium truncate">
                        {file.name || `Tệp #${file.id || index + 1}`}
                      </span>
                      {file.id && (
                        <AuthenticatedFileLink
                          className="btn btn-ghost btn-xs gap-1"
                          file={fileDetails}
                          download
                          title="Tải xuống file"
                        >
                          <Download size={14} />
                          <span className="hidden sm:inline">Tải xuống</span>
                        </AuthenticatedFileLink>
                      )}
                    </div>
                    {approvalDocument?.conversion_status === "READY"
                      && approvalDocument.signing_file?.mime_type === "application/pdf"
                      && initialLayout ? (
                        <div className="space-y-3 rounded border border-secondary/30 p-3">
                          <div>
                            <h3 className="font-medium">Người ký và vị trí ký nháy</h3>
                            <p className="text-xs text-base-content/70">
                              Các ô nét đứt được đóng ảnh chữ ký nháy, không kèm tên hoặc thời gian.
                            </p>
                          </div>
                          <ProposalInitialSignatureLayoutEditor
                            file={{ previewUrl: viewUrl }}
                            layout={initialLayout}
                            editable={
                              !!proposal.permissions?.canConfigure
                              && reviewable
                              && !approvalDocument.has_config
                              && !approvalDocument.has_signed
                            }
                            saving={savingInitialLayoutDocumentId === Number(approvalDocument.id)}
                            error={initialLayoutFeedback[Number(approvalDocument.id)]?.error}
                            success={initialLayoutFeedback[Number(approvalDocument.id)]?.success}
                            onChange={(update) => updateInitialLayout(approvalDocument.id, update)}
                            onSave={() => saveInitialLayout(approvalDocument)}
                          />
                        </div>
                      ) : (
                        <FileViewer file={fileDetails} inline inlineHeight="70vh" />
                      )}
                  </div>
                );
              }
              return (
                <FileViewer
                  key={file.id || file.name || index}
                  file={fileDetails}
                  inline
                  inlineHeight="70vh"
                  inlineActions={
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs gap-1"
                        onClick={() => setFileViewing(fileDetails)}
                        title="Mở toàn màn hình"
                      >
                        <Maximize2 size={14} />
                        <span className="hidden sm:inline">Toàn màn hình</span>
                      </button>
                      {file.id && (
                        <AuthenticatedFileLink
                          className="btn btn-ghost btn-xs gap-1"
                          file={fileDetails}
                          download
                          title="Tải xuống file"
                        >
                          <Download size={14} />
                          <span className="hidden sm:inline">Tải xuống</span>
                        </AuthenticatedFileLink>
                      )}
                    </div>
                  }
                />
              );
            })}
          </div>
        )}
      </section>
      <ProposalRevisionHistory open={historyOpen} onClose={() => setHistoryOpen(false)} requests={proposal.revision_requests || []} />

      <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
        {proposal.permissions?.canConfigure && (
          <button
            type="button"
            className="btn btn-success gap-2"
            disabled={
              !canConfigureSignature(proposal)
              || !allDocumentsReady
              || hasUnsavedInitialLayout
            }
            title={
              hasUnsavedInitialLayout
                ? "Hãy lưu cấu hình ký nháy trước"
                : !allDocumentsReady
                ? "Cần chuyển toàn bộ tài liệu sang PDF trước khi cấu hình ký"
                : !reviewable
                  ? "Chỉ khả dụng khi đề xuất đang chờ duyệt BCĐX"
                  : ""
            }
            onClick={() =>
              navigate(`/admin/proposals/duyet-bcdx/${proposal.id}/cau-hinh-ky`)
            }
          >
            <PenSquare size={16} /> Cấu hình ký
          </button>
        )}
        {proposal.permissions?.canRequestUpdate && (
          <button
            type="button"
            className="btn btn-warning gap-2"
            disabled={!canRequestUpdate(proposal) || hasUnsavedInitialLayout}
            title={
              hasUnsavedInitialLayout
                ? "Hãy lưu cấu hình ký nháy trước"
                : !reviewable ? "Chỉ khả dụng khi đề xuất đang chờ duyệt BCĐX" : ""
            }
            onClick={() => {
              setActionError("");
              setDialogType("update");
            }}
          >
            <RefreshCw size={16} /> Yêu cầu cập nhật thông tin
          </button>
        )}
        {proposal.permissions?.canReject && (
          <button
            type="button"
            className="btn btn-error gap-2"
            disabled={!reviewable || hasUnsavedInitialLayout}
            title={
              hasUnsavedInitialLayout
                ? "Hãy lưu cấu hình ký nháy trước"
                : !reviewable ? "Chỉ khả dụng khi đề xuất đang chờ duyệt BCĐX" : ""
            }
            onClick={() => {
              setActionError("");
              setDialogType("reject");
            }}
          >
            <XCircle size={16} /> Từ chối duyệt
          </button>
        )}
        <AuthenticatedDownloadButton
          className="btn btn-outline btn-primary gap-2"
          endpoint={`/admin/proposal-approvals/${proposal.id}/download-all-files`}
          filename="bcdx.zip"
          contentTypes={['application/zip', 'application/octet-stream']}
          title="Tải toàn bộ ảnh và file của BCĐX (ZIP)"
        >
          <Download size={16} /> Tải toàn bộ file (ZIP)
        </AuthenticatedDownloadButton>
        <button
          type="button"
          className="btn btn-ghost gap-2"
          onClick={() => navigate(-1)}
        >
          <ArrowLeft size={16} /> Trở về
        </button>
      </div>

      <ReviewActionDialog
        isOpen={!!dialogType}
        title={
          dialogType === "reject"
            ? "Từ chối duyệt BCĐX"
            : "Yêu cầu cập nhật thông tin"
        }
        description={`Đề xuất ${proposal.ma_de_xuat || ""}: ${
          dialogType === "reject"
            ? "nhập lý do từ chối duyệt. Đề xuất sẽ chuyển sang chờ cập nhật lại BCĐX."
            : "mô tả nội dung cần cập nhật để gửi cho người tạo đề xuất."
        }`}
        confirmText={dialogType === "reject" ? "Từ chối duyệt" : "Gửi yêu cầu"}
        confirmClass={dialogType === "reject" ? "btn-error" : "btn-warning"}
        reasonLabel={
          dialogType === "reject" ? "Lý do từ chối" : "Nội dung cần cập nhật"
        }
        reasonPlaceholder={
          dialogType === "reject"
            ? "Nhập lý do từ chối duyệt..."
            : "Nhập nội dung cần cập nhật..."
        }
        saving={saving}
        error={actionError}
        onClose={() => {
          if (!saving) setDialogType("");
        }}
        onConfirm={submitAction}
      />
      <ConfirmDialog
        isOpen={!!deleteTarget}
        title="Xóa tài liệu BCĐX"
        message={`Bạn có chắc muốn xóa tài liệu "${
          deleteTarget?.source_file?.original_name ||
          deleteTarget?.source_file_id ||
          ""
        }"? Tài liệu sẽ không còn dùng để cấu hình ký.`}
        confirmText={manageBusy ? "Đang xóa..." : "Xóa tài liệu"}
        onCancel={() => {
          if (!manageBusy) setDeleteTarget(null);
        }}
        onConfirm={confirmDeleteDocument}
      />
      {fileViewing && (
        <FileViewer
          file={fileViewing}
          onClose={() => setFileViewing(null)}
          fullScreen
        />
      )}
    </div>
  );
};

const DetailField = ({ label, value, children }) => (
  <div className="min-w-0">
    <dt className="text-xs text-base-content/60">{label}</dt>
    <dd className="mt-1 break-words text-sm">{children || value || "—"}</dd>
  </div>
);

export default AdminProposalApprovalDetailPage;
