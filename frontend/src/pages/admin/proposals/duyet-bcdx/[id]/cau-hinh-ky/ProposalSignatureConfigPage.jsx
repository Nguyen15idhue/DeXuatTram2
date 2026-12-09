import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Check, Crosshair, FileText, Plus, Send, Trash2 } from "lucide-react";
import PageHeader from "../../../../../../components/ui/PageHeader";
import ProposalActivityButton from "../../../components/ProposalActivityButton";
import ProposalDocumentPages from "../../../../../../components/admin/ProposalDocumentPages";
import { useAuth } from "../../../../../../features/identity/AuthContext";
import {
  proposalApprovalService,
  proposalReportService,
} from "../../../../../../services/api";
import {
  documentFile,
  ensureDocumentResponse,
  fileName,
  getDocumentSigners,
  isDocumentAwaitingConversion,
  isUnsupportedSigningFile,
  reportDocumentName,
} from "../../../../../../utils/proposalDocuments";
import ProposalDocumentConversionList from "../../../../../../components/admin/ProposalDocumentConversionList";
import {
  DEFAULT_SIGNER_BOX,
  getReportFiles,
} from "../../../../../../utils/proposalApproval";
import {
  buildSignersFromAnchors,
  anchorDetectionMessage,
  getSignerBoxMinHeightRatio,
  normalizeSignerBox,
} from "../../../../../../utils/proposalSignature";
import signerTextLayout from "../../../../../../utils/signatureTextLayout.json";
import SignerDetailsText from "../../../../../../components/admin/SignerDetailsText";
import ProposalLocationMapButton from "../../../../../../components/admin/ProposalLocationMapButton";
import ProposalGoogleMapLink from "../../../../../../components/admin/ProposalGoogleMapLink";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const getPageOverlayAtPoint = (clientX, clientY) => {
  const target = document.elementFromPoint(clientX, clientY);
  if (!target) return null;
  const directOverlay = target.closest?.("[data-proposal-overlay-page]");
  if (directOverlay) return directOverlay;
  const docxSection = target.closest?.("[data-docx-section]");
  if (docxSection) {
    return (
      [...docxSection.querySelectorAll("[data-proposal-overlay-page]")].find(
        (overlay) => {
          const rect = overlay.getBoundingClientRect();
          return (
            clientX >= rect.left &&
            clientX <= rect.right &&
            clientY >= rect.top &&
            clientY <= rect.bottom
          );
        },
      ) || null
    );
  }
  const pdfPage = target.closest?.("[data-proposal-page]");
  return pdfPage?.querySelector?.("[data-proposal-overlay-page]") || null;
};

const ProposalSignatureConfigPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { token } = useAuth();
  const docPagesRef = useRef(null);
  const [proposal, setProposal] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [signers, setSigners] = useState([]);
  const [fileId, setFileId] = useState(null);
  const [activePage, setActivePage] = useState(1);
  const [drag, setDrag] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [backOfficeNote, setBackOfficeNote] = useState("");
  const [signatureConfigWarning, setSignatureConfigWarning] = useState("");
  const [documents, setDocuments] = useState([]);
  const [documentId, setDocumentId] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [canWithdraw, setCanWithdraw] = useState(false);
  const [anchorData, setAnchorData] = useState(null);
  const [anchorResults, setAnchorResults] = useState({});
  const [detecting, setDetecting] = useState(false);
  const [detectNote, setDetectNote] = useState("");
  const [detectError, setDetectError] = useState("");

  const legacyFiles = useMemo(() => getReportFiles(proposal), [proposal]);
  const reportFiles = documents.length
    ? documents.map(documentFile).filter(Boolean)
    : legacyFiles;
  const selectedFile = reportFiles.find(
    (file) => Number(file.id) === Number(fileId),
  );
  const selectedDocument = documents.find(
    (document) => String(document.id) === String(documentId),
  );
  const initialSigners = Array.isArray(selectedDocument?.initial_signers)
    ? selectedDocument.initial_signers
    : [];
  const minBoxHeightRatio = getSignerBoxMinHeightRatio(selectedFile);
  const readOnly =
    documents.some((document) => document.has_signed) ||
    isUnsupportedSigningFile(selectedFile) ||
    isDocumentAwaitingConversion(
      documents.find((document) => String(document.id) === String(documentId)),
    );

  const loadPage = useCallback(async () => {
    if (!token || !id) return;
    setLoading(true);
    setError("");
    setAnchorData(null);
    setDetectNote("");
    setDetectError("");
    try {
      const [proposalResponse, candidateResponse, configResponse] =
        await Promise.all([
          proposalApprovalService.getProposal(id, token),
          proposalApprovalService.getSignerCandidates(id, token),
          proposalApprovalService.getSignatureConfig(id, token),
        ]);
      const loadedProposal = proposalResponse?.data || null;
      ensureDocumentResponse(proposalResponse);
      ensureDocumentResponse(candidateResponse);
      ensureDocumentResponse(configResponse);
      const nextDocuments = configResponse?.data?.documents || [];
      setDocuments(nextDocuments);
      setCanWithdraw(!!configResponse?.data?.can_withdraw);
      if (nextDocuments.length) {
        const anchorResults = await Promise.all(nextDocuments.map(async (document) => {
          if (document.has_config || document.has_signed) return null;
          try {
            return ensureDocumentResponse(await proposalApprovalService.getSignatureAnchors(id, token, document.id)).data;
          } catch (failure) {
            return { error: failure.message || "Không dò được ô ký" };
          }
        }));
        const nextDrafts = Object.fromEntries(
          nextDocuments.map((document, index) => {
            const existing = getDocumentSigners(
              document,
              configResponse.data.signers,
            ).map((signer) =>
              normalizeSignerBox(
                signer,
                getSignerBoxMinHeightRatio(documentFile(document)),
              ),
            );
            setAnchorResults(Object.fromEntries(nextDocuments.map((document, index) => [document.id, anchorResults[index]])));
            return [
              document.id,
              existing.length || document.has_signature_draft ? existing : buildSignersFromAnchors(anchorResults[index], existing),
            ];
          }),
        );
        setProposal(loadedProposal);
        setCandidates(candidateResponse?.data?.candidates || []);
        setDrafts(nextDrafts);
        setDocumentId(nextDocuments[0].id);
        setSigners(nextDrafts[nextDocuments[0].id]);
        setAnchorData(anchorResults[0]);
        setDetectError(anchorResults[0]?.error || "");
        setDetectNote(anchorDetectionMessage(anchorResults[0]));
        setFileId(documentFile(nextDocuments[0])?.id || null);
        setActivePage(nextDrafts[nextDocuments[0].id][0]?.page || 1);
        setSignatureConfigWarning("");
        return;
      }
      const availableReportFiles = getReportFiles(loadedProposal);
      const availableFileIds = new Set(
        availableReportFiles.map((file) => Number(file.id)),
      );
      const configuredSigners = configResponse?.data?.signers || [];
      const configuredFileIds = [
        ...new Set(
          configuredSigners
            .map((signer) => Number(signer.file_id))
            .filter((fileId) => Number.isInteger(fileId) && fileId > 0),
        ),
      ];
      const selectedConfiguredFileId = configuredFileIds.find((configuredId) =>
        availableFileIds.has(configuredId),
      );
      const loadedFileId =
        selectedConfiguredFileId || availableReportFiles[0]?.id || null;
      const signerCounts = new Map();
      configuredSigners.forEach((signer) => {
        const userId = Number(signer.user_id);
        signerCounts.set(userId, (signerCounts.get(userId) || 0) + 1);
      });
      const hasDuplicateSigners = [...signerCounts.values()].some(
        (count) => count > 1,
      );
      const hasStaleOrMixedConfig =
        configuredFileIds.length > 1 ||
        configuredFileIds.some(
          (configuredId) => !availableFileIds.has(configuredId),
        ) ||
        hasDuplicateSigners;
      setSignatureConfigWarning(
        hasStaleOrMixedConfig
          ? "Cấu hình ký cũ đang có nhiều file hoặc người ký bị lặp. Hãy chọn đúng file BCĐX duy nhất; lưu cấu hình sẽ hủy các ô ký cũ và yêu cầu toàn bộ người ký ký lại."
          : "",
      );
      const loadedFile = availableReportFiles.find(
        (file) => Number(file.id) === Number(loadedFileId),
      );
      const loadedMinBoxHeightRatio = getSignerBoxMinHeightRatio(loadedFile);
      const signerByUser = new Map();
      configuredSigners.forEach((signer) => {
        const userId = Number(signer.user_id);
        const previous = signerByUser.get(userId);
        if (!previous || Number(signer.file_id) === Number(loadedFileId)) {
          signerByUser.set(userId, signer);
        }
      });
      const loadedSigners = [...signerByUser.values()].map((signer) =>
        normalizeSignerBox(
          {
            user_id: signer.user_id,
            full_name: signer.full_name,
            signer_title: signer.signer_title,
            page: signer.page || 1,
            pos_x: signer.pos_x,
            pos_y: signer.pos_y,
            box_width: signer.box_width,
            box_height: signer.box_height ?? DEFAULT_SIGNER_BOX.box_height,
            anchor_token: signer.anchor_token || null,
          },
          loadedMinBoxHeightRatio,
        ),
      );
      setProposal(loadedProposal);
      setCandidates(candidateResponse?.data?.candidates || []);
      setSigners(loadedSigners);
      setFileId(loadedFileId);
      setActivePage(loadedSigners[0]?.page || 1);
    } catch (loadError) {
      setError(loadError?.message || "Không tải được dữ liệu cấu hình ký");
    } finally {
      setLoading(false);
    }
  }, [id, token]);

  useEffect(() => {
    loadPage();
  }, [loadPage]);

  useEffect(() => {
    if (!drag) return undefined;
    const onMove = (event) => {
      const targetOverlay =
        drag.mode === "move"
          ? getPageOverlayAtPoint(event.clientX, event.clientY)
          : null;
      const overlayElement = targetOverlay || drag.overlayElement;
      const rect = overlayElement?.getBoundingClientRect();
      const pageWidth = rect?.width || drag.pageWidth || 1;
      const pageHeight = rect?.height || drag.pageHeight || 1;
      const dx = (event.clientX - drag.startX) / (drag.pageWidth || 1);
      const dy = (event.clientY - drag.startY) / (drag.pageHeight || 1);
      setSigners((current) =>
        current.map((signer) => {
          if (Number(signer.user_id) !== Number(drag.userId)) return signer;
          const currentBox = normalizeSignerBox(signer, minBoxHeightRatio);
          if (drag.mode === "resize") {
            return {
              ...currentBox,
              box_width: clamp(drag.origWidth + dx, 0, 1 - currentBox.pos_x),
              box_height: clamp(
                drag.origHeight + dy,
                minBoxHeightRatio,
                Math.max(minBoxHeightRatio, 1 - currentBox.pos_y),
              ),
            };
          }
          const page =
            Number(overlayElement?.dataset?.proposalOverlayPage) || signer.page;
          return {
            ...currentBox,
            page,
            pos_x: clamp(
              (event.clientX - (rect?.left || 0)) / pageWidth -
                drag.grabOffsetX * currentBox.box_width,
              0,
              1 - currentBox.box_width,
            ),
            pos_y: clamp(
              (event.clientY - (rect?.top || 0)) / pageHeight -
                drag.grabOffsetY * currentBox.box_height,
              0,
              1 - currentBox.box_height,
            ),
          };
        }),
      );
    };
    const onUp = () => setDrag(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, minBoxHeightRatio]);

  const candidateGroups = useMemo(() => {
    const groups = new Map();
    candidates.forEach((candidate) => {
      const category = candidate.category || "Người liên quan";
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(candidate);
    });
    return [...groups.entries()];
  }, [candidates]);

  const startDrag = (event, signer, mode) => {
    if (readOnly || saving) return;
    event.preventDefault();
    event.stopPropagation();
    const pageEl =
      event.currentTarget.closest?.(
        "[data-docx-section], [data-proposal-page]",
      ) || null;
    const overlayEl =
      event.currentTarget.closest?.("[data-proposal-overlay-page]") ||
      pageEl?.querySelector?.("[data-proposal-overlay-page]") ||
      pageEl;
    const rect = overlayEl?.getBoundingClientRect();
    const overlay =
      event.currentTarget.closest?.("[data-signer-overlay]") || null;
    const overlayRect = overlay?.getBoundingClientRect();
    setDrag({
      userId: signer.user_id,
      page: signer.page,
      pageElement: pageEl,
      overlayElement: overlayEl,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      pageWidth: rect?.width || 1,
      pageHeight: rect?.height || 1,
      grabOffsetX: overlayRect?.width
        ? clamp((event.clientX - overlayRect.left) / overlayRect.width, 0, 1)
        : 0.5,
      grabOffsetY: overlayRect?.height
        ? clamp((event.clientY - overlayRect.top) / overlayRect.height, 0, 1)
        : 0.5,
      origPosX: signer.pos_x,
      origPosY: signer.pos_y,
      origWidth: signer.box_width,
      origHeight: signer.box_height,
    });
  };

  const addSigner = (candidateId) => {
    if (
      documents.some((document) => document.has_signed) ||
      isUnsupportedSigningFile(selectedFile)
    )
      return;
    const candidate = candidates.find(
      (item) => String(item.id) === String(candidateId),
    );
    if (!candidate) return;
    if (
      signers.some((signer) => Number(signer.user_id) === Number(candidate.id))
    ) {
      setError("Người này đã được thêm vào danh sách ký");
      return;
    }
    setError("");
    setSigners((current) => [
      ...current,
      {
        user_id: Number(candidate.id),
        full_name: candidate.full_name,
        signer_title: candidate.chuc_vu || candidate.department || null,
        signer_department: candidate.department || null,
        ...DEFAULT_SIGNER_BOX,
        page: activePage,
      },
    ]);
  };

  const runDetectAndApply = async () => {
    setDetecting(true);
    setDetectError("");
    setDetectNote("");
    try {
      const response = ensureDocumentResponse(
        await proposalApprovalService.getSignatureAnchors(id, token, documentId),
      );
      const nextAnchorData = response?.data || null;
      setAnchorData(nextAnchorData);
      setAnchorResults((current) => ({ ...current, [documentId]: nextAnchorData }));
      if (!nextAnchorData?.anchors?.length) {
        setDetectNote(anchorDetectionMessage(nextAnchorData) || "Mẫu BCĐX chưa có token ô ký ({sign_...}).");
        return;
      }
      const applied = nextAnchorData.anchors.filter(
        (anchor) => anchor.found && anchor.user_id,
      ).length;
      setSigners((current) => buildSignersFromAnchors(nextAnchorData, current));
      setActivePage(
        nextAnchorData.anchors.find((anchor) => anchor.found && anchor.page)?.page ||
          activePage,
      );
      setDetectNote([applied ? `Đã dò ${applied} ô ký.` : "", anchorDetectionMessage(nextAnchorData)].filter(Boolean).join(" "));
    } catch (detectFailure) {
      setDetectError(detectFailure?.message || "Không dò được vị trí ô ký");
    } finally {
      setDetecting(false);
    }
  };

  const submit = async () => {
    setError("");
    const allDrafts = { ...drafts, [documentId]: signers };
    if (
      documents.some(
        (document) =>
          !allDrafts[document.id]?.length ||
          isUnsupportedSigningFile(documentFile(document)) ||
          isDocumentAwaitingConversion(document),
      )
    ) {
      setError(
        "Mỗi tài liệu cần chuẩn bị PDF và có ít nhất một người ký. Định dạng .doc không hỗ trợ ký; hãy yêu cầu tải lại PDF hoặc DOCX.",
      );
      return;
    }
    if (!fileId) {
      setError("Đề xuất chưa có file tờ trình BCĐX");
      return;
    }
    if (signers.length === 0) {
      setError("Vui lòng chọn ít nhất một người ký");
      return;
    }
    setSaving(true);
    try {
      const response = await proposalApprovalService.configureSignature(
        proposal.id,
        documents.length
          ? {
              back_office_note: backOfficeNote.trim(),
              documents: documents.map((document) => ({
                document_id: document.id,
                file_id: documentFile(document)?.id,
                signers: allDrafts[document.id].map((signer) =>
                  normalizeSignerBox(
                    signer,
                    getSignerBoxMinHeightRatio(documentFile(document)),
                  ),
                ),
              })),
            }
          : {
              back_office_note: backOfficeNote.trim(),
              file_id: fileId,
              signers: signers.map((signer) => {
                const normalized = normalizeSignerBox(
                  signer,
                  minBoxHeightRatio,
                );
                return {
                  user_id: signer.user_id,
                  signer_title: signer.signer_title,
                  anchor_token: signer.anchor_token || null,
                  page: signer.page,
                  pos_x: normalized.pos_x,
                  pos_y: normalized.pos_y,
                  box_width: normalized.box_width,
                  box_height: normalized.box_height,
                };
              }),
            },
        token,
      );
      ensureDocumentResponse(response);
      navigate(`/admin/proposals/duyet-bcdx/${proposal.id}`);
    } catch (submitError) {
      setError(`${submitError?.message || "Không cấu hình được trình ký"}. Vui lòng tải lại đề xuất để kiểm tra trạng thái trước khi thử lại.`);
    } finally {
      setSaving(false);
    }
  };

  const switchFile = (nextFileId) => {
    const nextDocument = documents.find(
      (document) => Number(documentFile(document)?.id) === Number(nextFileId),
    );
    if (nextDocument) {
      setDrafts((current) => ({ ...current, [documentId]: signers }));
      setDocumentId(nextDocument.id);
      const result = anchorResults[nextDocument.id];
      setAnchorData(result || null);
      setDetectError(result?.error || "");
      setDetectNote(anchorDetectionMessage(result));
      setSigners(drafts[nextDocument.id] || []);
      setActivePage(drafts[nextDocument.id]?.[0]?.page || 1);
    } else {
      setSigners([]);
      setActivePage(1);
    }
    setFileId(nextFileId ? Number(nextFileId) : null);
    setDrag(null);
  };

  const retryConversion = async (targetId) => {
    setSaving(true);
    setError("");
    try {
      const response = ensureDocumentResponse(
        await proposalReportService.convertDocument(id, targetId, token),
      );
      const nextDocuments = response?.data?.documents || [];
      setDocuments((current) =>
        current.map(
          (document) =>
            nextDocuments.find(
              (item) => String(item.id) === String(document.id),
            ) || document,
        ),
      );
      const active = nextDocuments.find(
        (document) => String(document.id) === String(documentId),
      );
      if (active) setFileId(documentFile(active)?.id || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const withdraw = async () => {
    setSaving(true);
    setError("");
    try {
      ensureDocumentResponse(
        await proposalApprovalService.withdrawSignature(id, token),
      );
      navigate(`/admin/proposals/duyet-bcdx/${id}`);
    } catch (err) {
      setError(err.message);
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

  if (error && !proposal) {
    return (
      <div className="space-y-4">
        <div className="alert alert-error">{error}</div>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => navigate(-1)}
        >
          <ArrowLeft size={16} /> Đóng
        </button>
      </div>
    );
  }

  if (!proposal) return null;

  return (
    <div className="space-y-4">
      <PageHeader
        title={`Cấu hình ký BCĐX — ${proposal.ma_de_xuat || `#${proposal.id}`}`}
        actions={
          <div className="flex items-center gap-3">
            <ProposalActivityButton proposalId={proposal.id} context="signature-config" />
            <ProposalGoogleMapLink proposal={proposal} />
            <ProposalLocationMapButton proposal={proposal} />
          </div>
        }
      />

      {signatureConfigWarning && (
        <div className="alert alert-warning text-sm">
          {signatureConfigWarning}
        </div>
      )}
      {documents.length > 0 && (
        <section className="space-y-2 border rounded p-3">
          <h2 className="font-semibold">Tài liệu và chuyển đổi PDF</h2>
          <p className="text-sm">
            Cấu hình người ký riêng cho từng tài liệu; thay đổi được giữ khi
            chuyển file. Một người có thể ký nhiều tài liệu.
          </p>
          <ProposalDocumentConversionList
            documents={documents}
            onRetry={retryConversion}
            busy={saving}
          />
          {documents.find(
            (document) => String(document.id) === String(documentId),
          )?.conversion_status === "FAILED" && (
            <p className="text-warning text-sm">
              Chuyển PDF thất bại. Quay lại bước Duyệt BCĐX và chọn Chuyển sang
              PDF trước khi cấu hình ký.
            </p>
          )}
        </section>
      )}

      <fieldset disabled={saving}>
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(300px,0.8fr)_minmax(500px,1.4fr)]">
          <section className="space-y-3 rounded-lg border bg-base-100 p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-semibold">Danh sách người ký</h2>
                <p className="mt-1 text-xs text-base-content/60">
                  Chọn Tổng giám đốc thuộc Ban Tổng giám đốc, Phòng Tài chính,
                  Back Office, người đề xuất, người phụ trách hoặc cấp trên của
                  người phụ trách là CTV. Mỗi người chỉ xuất hiện trong nhóm ưu
                  tiên đầu tiên. Người ký mới sẽ được gắn vào trang đang chỉnh.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-primary btn-xs gap-1 shrink-0"
                disabled={detecting || saving || readOnly}
                onClick={runDetectAndApply}
                title="Dò vị trí các ô ký {sign_...} trong file PDF BCĐX và điền vào danh sách"
              >
                <Crosshair size={13} />
                {detecting ? "Đang cập nhật..." : "Cập nhật lại ô ký"}
              </button>
            </div>
            {anchorData?.missing?.length > 0 && (
              <div className="alert alert-warning py-2 text-xs">
                Chưa thấy ô ký trong file PDF: {anchorData.missing.join(", ")}
              </div>
            )}
            {anchorData?.anchors?.some(
              (anchor) => anchor.found && anchor.user_id,
            ) && (
              <div className="alert alert-success py-2 text-xs">
                Hệ thống đã gợi ý ô ký từ các token {"{sign_...}"}. Vui lòng kiểm tra vị trí trước khi xác nhận trình ký.
              </div>
            )}
            {detectError && (
              <div className="alert alert-error py-2 text-xs">{detectError}</div>
            )}
            {!detectError && detectNote && (
              <div className="alert alert-info py-2 text-xs">{detectNote}</div>
            )}

            {candidateGroups.length === 0 ? (
              <div className="alert">Không tìm thấy người ký phù hợp.</div>
            ) : (
              candidateGroups.map(([category, groupCandidates]) => (
                <div key={category} className="space-y-1">
                  <h3 className="text-xs font-semibold uppercase text-base-content/60">
                    {category}
                  </h3>
                  {groupCandidates.map((candidate) => {
                    const isAdded = signers.some(
                      (signer) =>
                        Number(signer.user_id) === Number(candidate.id),
                    );
                    return (
                      <div
                        key={candidate.id}
                        className="flex items-center gap-2 rounded border px-2 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {candidate.full_name}
                          </p>
                          <p className="truncate text-xs text-base-content/60">
                            {candidate.chuc_vu ||
                              candidate.department ||
                              candidate.role}
                          </p>
                        </div>
                        <button
                          type="button"
                          className={`btn btn-xs gap-1 ${isAdded ? "btn-success" : "btn-outline"}`}
                          disabled={isAdded || readOnly}
                          onClick={() => addSigner(candidate.id)}
                        >
                          {isAdded ? <Check size={13} /> : <Plus size={13} />}
                          {isAdded ? "Đã thêm" : "Thêm ô ký"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))
            )}

            <div className="border-t pt-3">
              <h3 className="mb-2 text-sm font-semibold">
                Đã chọn ({signers.length})
              </h3>
              {signers.length === 0 ? (
                <p className="text-sm text-base-content/60">
                  Chưa có người ký.
                </p>
              ) : (
                <ul className="space-y-2">
                  {signers.map((signer) => (
                    <li
                      key={signer.user_id}
                      className="flex items-center gap-2 rounded border p-2"
                    >
                      <button
                        type="button"
                        className={`min-w-0 flex-1 truncate text-left text-sm ${Number(signer.page) === activePage ? "font-semibold text-primary" : ""}`}
                        onClick={() =>
                          docPagesRef.current?.scrollToOverlay?.(
                            Number(signer.page) || 1,
                            signer.user_id,
                          )
                        }
                      >
                        {signer.full_name}
                        {signer.anchor_token && (
                          <span className="badge badge-ghost badge-xs ml-1">mẫu</span>
                        )}
                        <span className="ml-1 text-xs text-base-content/60">
                          — trang {signer.page}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs text-error"
                        title="Xóa người ký"
                        disabled={readOnly}
                        onClick={() =>
                          setSigners((current) =>
                            current.filter(
                              (item) =>
                                Number(item.user_id) !== Number(signer.user_id),
                            ),
                          )
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="space-y-3 rounded-lg border bg-base-100 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText size={18} />
                <h2 className="font-semibold">Bản xem trước và vị trí ký</h2>
              </div>
              <label className="flex items-center gap-2 text-sm">
                File BCĐX
                <select
                  className="select select-bordered select-sm w-auto pr-10"
                  value={fileId || ""}
                  aria-label="Tài liệu cấu hình ký"
                  onChange={(event) => switchFile(event.target.value)}
                >
                  <option value="">-- Chọn file --</option>
                  {reportFiles.map((file) => {
                    const document = documents.find((item) => Number(documentFile(item)?.id) === Number(file.id));
                    return <option key={file.id} value={file.id}>{document ? reportDocumentName(document) : fileName(file)}</option>;
                  })}
                </select>
              </label>
            </div>

            <span className="text-sm text-base-content/70">
              Đang xem trang {activePage}
            </span>

            {!selectedFile ? (
              <div className="flex min-h-80 items-center justify-center rounded border border-dashed text-sm text-base-content/60">
                Đề xuất chưa có file tờ trình BCĐX để xem trước.
              </div>
            ) : (
              <>
                <p className="text-xs text-base-content/60">
                  Kéo khung để đổi vị trí hoặc đưa sang trang khác; kéo nút ở
                  góc dưới bên phải để đổi kích thước. Ô ký sẽ tự theo dõi trang
                  đang xem. Ô viền tím nét đứt là vị trí ký nháy đã cấu hình,
                  chỉ hiển thị để đối chiếu.
                </p>
                <ProposalDocumentPages
                  ref={docPagesRef}
                  file={{
                    id: selectedFile.id,
                    original_name: fileName(selectedFile),
                    mime_type: selectedFile.mime_type,
                  }}
                  showPageLabel
                  activePage={activePage}
                  onActivePageChange={setActivePage}
                  renderPageOverlay={(pageNumber) => {
                    return (
                      <>
                        {initialSigners.flatMap((group) =>
                          (group.boxes || [])
                            .filter((box) => Number(box.page) === pageNumber)
                            .map((box) => (
                              <div
                                key={`initial-${group.user_id}-${box.id}`}
                                className="pointer-events-none absolute z-20 flex flex-col border-2 border-dashed border-secondary bg-secondary/10 p-1"
                                style={{
                                  left: `${Number(box.pos_x) * 100}%`,
                                  top: `${Number(box.pos_y) * 100}%`,
                                  width: `${Number(box.box_width) * 100}%`,
                                  height: `${Number(box.box_height) * 100}%`,
                                  boxSizing: "border-box",
                                }}
                              >
                                <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-secondary px-1 text-[10px] text-secondary-content">
                                  Ký nháy · {group.full_name}
                                </span>
                                <span className="text-[9px] text-secondary">
                                  Ảnh ký nháy
                                </span>
                              </div>
                            )),
                        )}
                        {signers
                          .filter((signer) => Number(signer.page) === pageNumber)
                          .map((sourceSigner) => {
                            const signer = normalizeSignerBox(
                              sourceSigner,
                              minBoxHeightRatio,
                            );
                            return (
                              <div
                                key={signer.user_id}
                                data-signer-overlay=""
                                data-signer-overlay-id={signer.user_id}
                                className="pointer-events-auto absolute z-30 flex cursor-move flex-col items-start justify-start overflow-visible border-2 border-primary bg-white/90 px-1 py-0.5 text-left leading-tight"
                                style={{
                                  left: `${signer.pos_x * 100}%`,
                                  top: `${signer.pos_y * 100}%`,
                                  width: `${signer.box_width * 100}%`,
                                  height: `${signer.box_height * 100}%`,
                                  boxSizing: "border-box",
                                  touchAction: "none",
                                }}
                                onPointerDown={(event) =>
                                  startDrag(event, signer, "move")
                                }
                              >
                                <span className="absolute -top-5 left-0 whitespace-nowrap rounded bg-primary px-1 text-[10px] text-primary-content">
                                  {signer.full_name}
                                </span>
                                <div className="w-full min-h-0 flex-1 overflow-hidden pb-1 text-left text-[10px] text-base-content/50">
                                  Ảnh chữ ký
                                </div>
                                <div className="w-full flex-none overflow-hidden text-left">
                                  <SignerDetailsText
                                    signer={signer}
                                    timeText="Thời gian ký"
                                  />
                                </div>
                                <span
                                  className="absolute bottom-0 right-0 z-10 h-3 w-3 cursor-nwse-resize border border-white bg-primary"
                                  onPointerDown={(event) =>
                                    startDrag(event, signer, "resize")
                                  }
                                />
                              </div>
                            );
                          })}
                      </>
                    );
                  }}
                />
              </>
            )}
          </section>
        </div>
      </fieldset>
      <label className="flex w-full min-w-0 flex-col gap-2">
        <span className="label-text font-semibold">Ghi chú của phòng Back Office (không bắt buộc)</span>
        <textarea className="textarea textarea-bordered w-full min-w-0 resize-y" rows={4} value={backOfficeNote} maxLength={4000}
          onChange={(event) => setBackOfficeNote(event.target.value)} />
      </label>
      {error && <div className="alert alert-error py-2">{error}</div>}
      <div className="flex justify-end gap-2 border-t pt-4">
        {canWithdraw && (
          <button
            type="button"
            className="btn btn-warning btn-outline"
            disabled={saving}
            onClick={withdraw}
          >
            Thu hồi cấu hình ký
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => navigate(`/admin/proposals/duyet-bcdx/${proposal.id}`)}
          disabled={saving}
        >
          <ArrowLeft size={16} /> Đóng
        </button>
        <button
          type="button"
          className="btn btn-success gap-2"
          onClick={submit}
          disabled={
            saving ||
            documents.some(
              (document) =>
                document.has_signed ||
                isUnsupportedSigningFile(documentFile(document)) ||
                isDocumentAwaitingConversion(document),
            ) ||
            !selectedFile ||
            signers.length === 0 ||
            proposal.status !== "PROPOSAL_REPORT_REVIEWING"
          }
        >
          {saving ? (
            <span className="loading loading-spinner loading-sm" />
          ) : (
            <Send size={16} />
          )}
          Xác nhận trình ký
        </button>
      </div>
    </div>
  );
};

export default ProposalSignatureConfigPage;
