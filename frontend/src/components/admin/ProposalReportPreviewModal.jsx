import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { useAuth } from "../../features/identity/AuthContext";
import { proposalReportService } from "../../services/api";
import { ensureDocumentResponse } from "../../utils/proposalDocuments";
import ProposalReportUpdateModal from "./ProposalReportUpdateModal";
import ConfirmDialog from "../ConfirmDialog";
import ProposalPreviewSignatureEditor from "./ProposalPreviewSignatureEditor";
import FileViewer from "../dynamic/FileViewer";
import {
  anchorDetectionMessage,
  buildSignersFromAnchors,
  normalizeSignerBox,
} from "../../utils/proposalSignature";
import { DEFAULT_SIGNER_BOX } from "../../utils/proposalApproval";
import {
  hydrateReportFields,
  invalidateReportPreview,
  shareReportField,
} from "../../utils/proposalReportSharedData";

const ProposalReportPreviewModal = ({ record, onClose, onSaved }) => {
  const { token } = useAuth();
  const mounted = useRef(false);
  const savedChanges = useRef(false);
  const [templates, setTemplates] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [values, setValues] = useState({});
  const [inputs, setInputs] = useState({});
  const [previewUrl, setPreviewUrl] = useState("");
  const [warnings, setWarnings] = useState([]);
  const [blocking, setBlocking] = useState([]);
  const [previewBlob, setPreviewBlob] = useState(null);
  const [docxBlob, setDocxBlob] = useState(null);
  const [proof, setProof] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState("");
  const [poleRows, setPoleRows] = useState(null);
  const [expectedOnDate, setExpectedOnDate] = useState("");
  const [draftRevision, setDraftRevision] = useState("");
  const [proposalRevision, setProposalRevision] = useState("");
  const [editingPoles, setEditingPoles] = useState(false);
  const [signers, setSigners] = useState([]);
  const [initialSigners, setInitialSigners] = useState([]);
  const [initialSignaturesEnabled, setInitialSignaturesEnabled] =
    useState(false);
  const [candidates, setCandidates] = useState([]);
  const [selectedUser, setSelectedUser] = useState("");
  const [selectedInitialUser, setSelectedInitialUser] = useState("");
  const [pageCount, setPageCount] = useState(0);
  const [signatureWarning, setSignatureWarning] = useState("");
  const [isPair, setIsPair] = useState(false);
  const [templatesByModel, setTemplatesByModel] = useState({});
  const [modelTab, setModelTab] = useState("NQ");
  const [pairStates, setPairStates] = useState({});
  const [documents, setDocuments] = useState([]);
  const [retainedDocumentId, setRetainedDocumentId] = useState("");
  const [viewingFile, setViewingFile] = useState(null);
  const [sharedValues, setSharedValues] = useState({});
  const [sharedInputs, setSharedInputs] = useState({});

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    proposalReportService
      .getGenerationOptions(record.id, token)
      .then((response) => {
        ensureDocumentResponse(response);
        if (active) {
          setTemplates(response.data?.templates || []);
          setIsPair(response.data?.model === "NQ_LK");
          setTemplatesByModel(response.data?.templates_by_model || {});
          setDocuments(response.data?.documents || []);
          const draft = response.data?.draft;
          setPoleRows(
            Array.isArray(draft?.chot_so_luong_tru) &&
              draft.chot_so_luong_tru.length
              ? draft.chot_so_luong_tru
              : null,
          );
          if (
            draft?.chot_so_luong_tru?.length &&
            !draft.chot_so_luong_tru.some((row) => row.mo_hinh === "NQ") &&
            draft.chot_so_luong_tru.some((row) => row.mo_hinh === "LK")
          )
            setModelTab("LK");
          setExpectedOnDate(draft?.ngay_du_kien_on || "");
          setDraftRevision(draft?.revision || "");
          setProposalRevision(draft?.proposal_revision || "");
        }
      })
      .catch((cause) => {
        if (active) setError(cause.message || "Không tải được mẫu BCĐX");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [record.id, token]);

  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  const availableTemplates = isPair
    ? templatesByModel[modelTab] || []
    : templates;
  const template = availableTemplates.find(
    (item) => String(item.id) === templateId,
  );
  const requiredModels = isPair
    ? ["NQ", "LK"].filter((model) =>
        poleRows?.some((row) => row.mo_hinh === model),
      )
    : [];
  const invalidPoleModels =
    isPair && poleRows?.some((row) => !["NQ", "LK"].includes(row.mo_hinh));
  const currentPairState = () => ({
    templateId,
    values,
    inputs,
    previewBlob,
    docxBlob,
    proof,
    warnings,
    blocking,
    signers,
    initialSigners,
    initialSignaturesEnabled,
    candidates,
    signatureWarning,
    pageCount,
    retainedDocumentId,
    ready: Boolean(previewUrl),
  });
  const allPairStates = { ...pairStates, [modelTab]: currentPairState() };
  const otherModel = modelTab === "NQ" ? "LK" : "NQ";
  const otherTemplate = (templatesByModel[otherModel] || []).find(
    (item) => String(item.id) === String(pairStates[otherModel]?.templateId),
  );
  const sharedFieldHint = (field, group) => {
    if (!isPair) return null;
    const fields =
      group === "values" ? otherTemplate?.fields : otherTemplate?.input_fields;
    const matching = fields?.find((target) => target.key === field.key);
    if (!matching) return null;
    return matching.type === field.type ? (
      <span className="ml-2 text-xs text-info">Dùng chung NQ/LK</span>
    ) : (
      <span className="ml-2 text-xs text-warning">
        Key trùng nhưng khác kiểu; không đồng bộ
      </span>
    );
  };
  const readyForPair =
    !invalidPoleModels &&
    requiredModels.length > 0 &&
    requiredModels.every((model) => {
      const item = allPairStates[model];
      return (
        item &&
        ((requiredModels.length === 2 && item.retainedDocumentId) ||
          (item.ready &&
            item.previewBlob &&
            item.proof &&
            !item.blocking?.length))
      );
    }) &&
    (requiredModels.length === 1 ||
      requiredModels.some(
        (model) => !allPairStates[model]?.retainedDocumentId,
      ));

  const clearCurrentPreview = () => {
    setPreviewUrl("");
    setProof("");
    setPreviewBlob(null);
    setDocxBlob(null);
    setWarnings([]);
    setBlocking([]);
  };

  const invalidatePairPreviews = () => {
    setPairStates((current) =>
      Object.fromEntries(
        Object.entries(current).map(([key, item]) => [
          key,
          invalidateReportPreview(item),
        ]),
      ),
    );
    clearCurrentPreview();
  };

  const switchModel = (nextModel) => {
    if (nextModel === modelTab) return;
    const next = pairStates[nextModel] || {};
    const nextTemplate = (templatesByModel[nextModel] || []).find(
      (item) => String(item.id) === String(next.templateId),
    );
    setPairStates((current) => ({
      ...current,
      [modelTab]: currentPairState(),
    }));
    setModelTab(nextModel);
    setTemplateId(next.templateId || "");
    setValues(
      hydrateReportFields(nextTemplate?.fields, sharedValues, next.values),
    );
    setInputs(
      hydrateReportFields(
        nextTemplate?.input_fields,
        sharedInputs,
        next.inputs,
      ),
    );
    setPreviewBlob(next.previewBlob || null);
    setDocxBlob(next.docxBlob || null);
    setPreviewUrl(
      next.ready && next.previewBlob
        ? URL.createObjectURL(next.previewBlob)
        : "",
    );
    setProof(next.proof || "");
    setWarnings(next.warnings || []);
    setBlocking(next.blocking || []);
    setSigners(next.signers || []);
    setInitialSigners(next.initialSigners || []);
    setInitialSignaturesEnabled(!!next.initialSignaturesEnabled);
    setCandidates(next.candidates || []);
    setSignatureWarning(next.signatureWarning || "");
    setPageCount(next.pageCount || 0);
    setRetainedDocumentId(next.retainedDocumentId || "");
    setSelectedUser("");
    setSelectedInitialUser("");
    setError("");
  };

  const changeField = (group, field, value) => {
    const currentData = group === "values" ? values : inputs;
    if (currentData[field.key] === value) return;
    const setData = group === "values" ? setValues : setInputs;
    setData((current) => ({ ...current, [field.key]: value }));
    clearCurrentPreview();
    if (isPair) {
      const setShared = group === "values" ? setSharedValues : setSharedInputs;
      setShared((current) => ({
        ...current,
        [field.key]: { ...current[field.key], [field.type]: value },
      }));
      setPairStates((current) =>
        shareReportField({
          states: current,
          templatesByModel,
          sourceModel: modelTab,
          group,
          field,
          value,
        }),
      );
    }
  };

  const chooseTemplate = (id) => {
    const next = availableTemplates.find((item) => String(item.id) === id);
    setTemplateId(id);
    setValues(hydrateReportFields(next?.fields, isPair ? sharedValues : {}));
    setInitialSigners([]);
    setInputs(
      hydrateReportFields(next?.input_fields, isPair ? sharedInputs : {}),
    );
    clearCurrentPreview();
    setError("");
  };

  const renderPreview = async () => {
    if (!poleRows?.length || !expectedOnDate || !draftRevision) {
      setError("Vui lòng nhập trụ chốt và ngày dự kiến ON trước khi xem thử.");
      return;
    }
    setRendering(true);
    setError("");
    setPreviewUrl("");
    setWarnings([]);
    let saved = false;
    try {
      if (invalidPoleModels || (isPair && !requiredModels.includes(modelTab))) {
        throw new Error("Bảng trụ phải có NQ hoặc LK và không được chứa TĐT.");
      }
      let revision = draftRevision;
      let savedProposalRevision = proposalRevision;
      let previewValues = values;
      {
        const entries = (isPair ? Object.values(allPairStates) : [currentPairState()])
          .filter(state => state.templateId && !state.retainedDocumentId)
          .map(state => ({
            template_id: Number(state.templateId),
            values: Object.hasOwn(state.values, "ngay_du_kien_on")
              ? { ...state.values, ngay_du_kien_on: expectedOnDate }
              : state.values,
          }));
        const draftResponse = await proposalReportService.saveGenerationDraft(
          record.id,
          {
            chot_so_luong_tru: poleRows,
            ngay_du_kien_on: expectedOnDate,
            revision: draftRevision,
            proposal_revision: proposalRevision,
            field_edits: entries,
          },
          token,
        );
        ensureDocumentResponse(draftResponse);
        saved = true;
        savedChanges.current ||= !!draftResponse.data.changed;
        if (!mounted.current) return;
        revision = draftResponse.data.revision;
        setDraftRevision(revision);
        setProposalRevision(draftResponse.data.proposal_revision);
        savedProposalRevision = draftResponse.data.proposal_revision;
        setPoleRows(draftResponse.data.chot_so_luong_tru);
        previewValues = Object.fromEntries(Object.entries(values).map(([key, value]) => [
          key, draftResponse.data.values?.[key] ?? value,
        ]));
        setValues(previewValues);
        const refreshTemplates = items => (items || []).map(item => ({
          ...item,
          fields: item.fields?.map(field => Object.hasOwn(draftResponse.data.values || {}, field.key)
            ? { ...field, value: draftResponse.data.values[field.key] } : field),
        }));
        setTemplates(refreshTemplates);
        setTemplatesByModel(current => Object.fromEntries(
          Object.entries(current).map(([model, items]) => [model, refreshTemplates(items)]),
        ));
        if (isPair && draftResponse.data.changed) invalidatePairPreviews();
      }
      const result = await proposalReportService.previewGeneration(
        record.id,
        {
          template_id: Number(templateId),
          values: Object.hasOwn(previewValues, "ngay_du_kien_on")
            ? { ...previewValues, ngay_du_kien_on: expectedOnDate }
            : previewValues,
          saved_draft_revision: revision,
          proposal_revision: savedProposalRevision,
          ...(isPair ? { report_model: modelTab } : {}),
          ...(template?.input_fields?.length ? { inputs } : {}),
        },
        token,
      );
      if (!mounted.current) return;
      setPreviewUrl(URL.createObjectURL(result.blob));
      setWarnings(result.warnings);
      setBlocking(result.blocking);
      setPreviewBlob(result.blob);
      setDocxBlob(result.docxBlob);
      setProof(result.proof || "");
      setSigners(
        buildSignersFromAnchors(result.signatureAnchors).map((signer) =>
          normalizeSignerBox(signer),
        ),
      );
      setInitialSigners([]);
      setCandidates(result.signatureAnchors?.candidates || []);
      setSelectedUser("");
      setSelectedInitialUser("");
      setSignatureWarning(anchorDetectionMessage(result.signatureAnchors));
    } catch (cause) {
      if (mounted.current)
        setError(
          `${saved ? "Đã lưu thông tin đề xuất, trụ chốt và ngày ON. " : ""}${cause.message || "Không tạo được bản xem thử"}`,
        );
    } finally {
      if (mounted.current) setRendering(false);
    }
  };

  const downloadWord = () => {
    if (!docxBlob) return;
    const url = URL.createObjectURL(docxBlob);
    const link = document.createElement("a");
    link.href = url;
    const code = record.ma_de_xuat || record.custom_data?.ma_de_xuat || record.id;
    link.download = `BCDX_${isPair ? `${modelTab}_` : ""}${code}.docx`.replace(/[\\/:*?"<>|]/g, "_");
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  };

  const candidateDetails = (candidate) => ({
    user_id: candidate.id,
    full_name: candidate.full_name,
    signer_title: candidate.chuc_vu || candidate.department || null,
    signer_department: candidate.department || null,
    anchor_token: null,
  });

  const addSigner = () => {
    const candidate = candidates.find(
      (item) => String(item.id) === selectedUser,
    );
    if (
      !candidate ||
      signers.some((signer) => Number(signer.user_id) === Number(candidate.id))
    )
      return;
    setSigners((current) => [
      ...current,
      { ...DEFAULT_SIGNER_BOX, ...candidateDetails(candidate) },
    ]);
    setSelectedUser("");
  };

  const replaceSigner = (userId, nextId) => {
    const candidate = candidates.find((item) => String(item.id) === nextId);
    if (
      !candidate ||
      signers.some((signer) => Number(signer.user_id) === Number(candidate.id))
    )
      return;
    setSigners((current) =>
      current.map((signer) =>
        Number(signer.user_id) === Number(userId)
          ? { ...signer, ...candidateDetails(candidate) }
          : signer,
      ),
    );
  };

  const addInitialSigner = () => {
    const candidate = candidates.find(
      (item) => String(item.id) === selectedInitialUser,
    );
    if (
      !candidate ||
      initialSigners.some(
        (item) => Number(item.user_id) === Number(candidate.id),
      )
    )
      return;
    setInitialSigners((current) => [
      ...current,
      {
        user_id: Number(candidate.id),
        full_name: candidate.full_name,
        boxes: [
          {
            id:
              window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
            page: 1,
            pos_x: 0.78,
            pos_y: 0.9,
            box_width: 0.12,
            box_height: 0.045,
          },
        ],
      },
    ]);
    setSelectedInitialUser("");
  };

  const addInitialPosition = (userId) => {
    setInitialSigners((current) =>
      current.map((group) =>
        Number(group.user_id) !== Number(userId)
          ? group
          : {
              ...group,
              boxes: [
                ...group.boxes,
                {
                  id:
                    window.crypto?.randomUUID?.() ||
                    `${Date.now()}-${Math.random()}`,
                  page: 1,
                  pos_x: 0.78,
                  pos_y: 0.9,
                  box_width: 0.12,
                  box_height: 0.045,
                },
              ],
            },
      ),
    );
  };

  const sendReport = async () => {
    setConfirming(false);
    setRendering(true);
    setError("");
    try {
      let result;
      if (isPair && requiredModels.length === 2) {
        const entries = requiredModels.map((model) => ({
          model,
          blob: allPairStates[model].previewBlob,
          proof: allPairStates[model].proof,
          signers: allPairStates[model].signers,
          initialSigners: allPairStates[model].initialSignaturesEnabled
            ? allPairStates[model].initialSigners
            : [],
          retainedDocumentId: allPairStates[model].retainedDocumentId,
        }));
        result = await proposalReportService.generatePair(
          record.id,
          entries,
          entries.some((entry) => entry.retainedDocumentId),
          token,
        );
      } else if (isPair) {
        const state = allPairStates[requiredModels[0]];
        result = await proposalReportService.generate(
          record.id,
          state.previewBlob,
          state.proof,
          token,
          state.signers,
          true,
          state.initialSignaturesEnabled ? state.initialSigners : [],
        );
      } else {
        result = await proposalReportService.generate(
          record.id,
          previewBlob,
          proof,
          token,
          signers,
          false,
          initialSignaturesEnabled ? initialSigners : [],
        );
      }
      ensureDocumentResponse(result);
      if (mounted.current) onSaved?.(result.data);
    } catch (cause) {
      if (mounted.current) {
        if (cause.message?.includes("SĐT GĐKV quản lý")) {
          if (isPair) invalidatePairPreviews();
          else {
            setPreviewUrl("");
            setProof("");
            setPreviewBlob(null);
          }
        }
        setError(cause.message || "Không gửi được BCĐX");
      }
    } finally {
      if (mounted.current) setRendering(false);
    }
  };

  return (
    <dialog
      className="modal modal-open"
      onCancel={(event) => event.preventDefault()}
    >
      <div className="modal-box max-w-6xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-lg">Xem thử BCĐX từ mẫu</h3>
            <p className="text-sm">
              Đề xuất: {record.ma_de_xuat || `#${record.id}`}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-circle"
            onClick={() => onClose(savedChanges.current)}
            disabled={rendering}
            aria-label="Đóng"
          >
            <X size={18} />
          </button>
        </div>
        <div className="alert alert-warning my-3 text-sm">
          Khi xem thử, hệ thống lưu thông tin đề xuất đã chỉnh sửa, trụ chốt và ngày ON trước. Vị
          trí ký chỉ lưu tạm khi cửa sổ này mở và được gửi cùng PDF khi xác
          nhận.
        </div>
        {error && <div className="alert alert-error mb-3 text-sm">{error}</div>}
        {loading ? (
          <span className="loading loading-spinner" />
        ) : (
          <div className="space-y-3">
            {isPair && (
              <>
                <div className="alert alert-info text-sm">
                  Mỗi BCĐX sử dụng trụ chốt của mô hình tương ứng. Ngày ON dùng
                  chung; khi gửi lại, cấu hình ký cũ của cả bộ sẽ bị hủy.
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={rendering}
                    onClick={() => setEditingPoles(true)}
                  >
                    Nhập số lượng trụ chốt
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {["NQ", "LK"].map((model) => {
                    const rows = (poleRows || []).filter(
                      (row) => row.mo_hinh === model,
                    );
                    return (
                      <section
                        key={model}
                        className="border rounded-lg p-2 text-sm"
                        aria-label={`Trụ chốt ${model}`}
                      >
                        <h4 className="font-semibold">
                          {model === "NQ"
                            ? "Trụ chốt Nhượng quyền (NQ)"
                            : "Trụ chốt Liên kết (LK)"}
                        </h4>
                        {rows.length ? (
                          rows.map((row, index) => (
                            <div key={index}>
                              {row.so_luong} × {row.loai_tru}
                            </div>
                          ))
                        ) : (
                          <div>Chưa nhập trụ chốt</div>
                        )}
                      </section>
                    );
                  })}
                </div>
                <label className="form-control max-w-sm">
                  <span className="label-text mb-1 mr-2">
                    Ngày dự kiến ON (bắt buộc)
                  </span>
                  <input
                    className="input input-bordered"
                    type="date"
                    value={expectedOnDate}
                    disabled={rendering}
                    onChange={(event) => {
                      setExpectedOnDate(event.target.value);
                      invalidatePairPreviews();
                    }}
                  />
                </label>
                {invalidPoleModels && (
                  <div className="alert alert-error text-sm">
                    Trụ chốt NQ_LK chỉ được gồm NQ và LK, không được lẫn TĐT.
                  </div>
                )}
                <div className="tabs tabs-boxed">
                  {["NQ", "LK"].map((model) => (
                    <button
                      type="button"
                      key={model}
                      className={`tab ${modelTab === model ? "tab-active" : ""}`}
                      onClick={() => switchModel(model)}
                      disabled={rendering}
                    >
                      {model === "NQ" ? "Nhượng quyền (NQ)" : "Liên kết (LK)"}
                    </button>
                  ))}
                </div>
                {documents.length > 0 && requiredModels.length === 2 && (
                  <div className="space-y-2">
                    <label className="form-control">
                      <span className="label-text mb-1">
                        Tài liệu {modelTab}
                      </span>
                      <select
                        className="select select-bordered"
                        value={retainedDocumentId}
                        disabled={rendering}
                        onChange={(event) => {
                          setRetainedDocumentId(event.target.value);
                          setPreviewUrl("");
                          setProof("");
                          setPreviewBlob(null);
                        }}
                      >
                        <option value="">Tạo PDF mới từ mẫu</option>
                        {documents
                          .filter(
                            (doc) =>
                              !doc.signed_file_id &&
                              (!doc.report_model ||
                                doc.report_model === modelTab) &&
                              String(
                                pairStates[modelTab === "NQ" ? "LK" : "NQ"]
                                  ?.retainedDocumentId || "",
                              ) !== String(doc.id),
                          )
                          .map((doc) => (
                            <option key={doc.id} value={doc.id}>
                              {doc.source_file?.name || `Tài liệu #${doc.id}`}
                              {!doc.report_model ? " (chưa phân loại)" : ""}
                            </option>
                          ))}
                      </select>
                    </label>
                    {retainedDocumentId && (
                      <div className="alert alert-warning text-sm">
                        <span>
                          File giữ lại có thể không khớp trụ hoặc thông tin mới.
                          Hãy xem và xác nhận đúng mô hình.
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setViewingFile(
                              documents.find(
                                (doc) => String(doc.id) === retainedDocumentId,
                              )?.signing_file,
                            )
                          }
                        >
                          Xem file
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
            {(!isPair || !retainedDocumentId) && (
              <>
                <label className="form-control">
                  <span className="label-text mb-1">Mẫu BCĐX</span>
                  <select
                    className="select select-bordered"
                    value={templateId}
                    onChange={(event) => chooseTemplate(event.target.value)}
                    disabled={rendering}
                  >
                    <option value="">Chọn mẫu</option>
                    {availableTemplates.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                {!availableTemplates.length && (
                  <p className="text-sm">
                    Chưa có mẫu hoạt động phù hợp với mô hình đề xuất.
                  </p>
                )}
                {template && (
                  <>
                    {!isPair && (
                      <>
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            disabled={rendering}
                            onClick={() => setEditingPoles(true)}
                          >
                            Nhập số lượng trụ chốt
                          </button>
                          <span className="text-sm">
                            {poleRows
                              ? `Đã nhập ${poleRows.length} dòng cho bản xem thử`
                              : "Chưa thay đổi bảng trụ chốt của đề xuất"}
                          </span>
                        </div>
                        <label className="form-control max-w-sm">
                          <span className="label-text mb-1">
                            Ngày dự kiến ON (bắt buộc)
                          </span>
                          <input
                            className="input input-bordered"
                            type="date"
                            value={expectedOnDate}
                            disabled={rendering}
                            onChange={(event) => {
                              setExpectedOnDate(event.target.value);
                              setPreviewUrl("");
                              setWarnings([]);
                            }}
                          />
                        </label>
                      </>
                    )}
                    <p className="text-sm text-base-content/70">
                      Thông tin từ đề xuất: có thể sửa tạm để xem thử, không ghi
                      ngược vào đề xuất.
                    </p>
                    <div className="grid gap-3 md:grid-cols-2 overflow-y-auto">
                      {template.fields
                        .filter((field) => field.key !== "ngay_du_kien_on")
                        .map((field) => (
                          <label className="form-control" key={field.key}>
                            <span className="label-text mb-1 mr-2">
                              {field.label}
                              {sharedFieldHint(field, "values")}
                            </span>
                            {field.type === "textarea" ? (
                              <textarea
                                className="textarea textarea-bordered"
                                value={values[field.key] || ""}
                                disabled={rendering}
                                onChange={(event) => {
                                  changeField(
                                    "values",
                                    field,
                                    event.target.value,
                                  );
                                }}
                              />
                            ) : (
                              <input
                                className="input input-bordered"
                                type={field.type === "date" ? "date" : "text"}
                                value={values[field.key] || ""}
                                disabled={rendering}
                                onChange={(event) => {
                                  changeField(
                                    "values",
                                    field,
                                    event.target.value,
                                  );
                                }}
                              />
                            )}
                          </label>
                        ))}
                    </div>
                    {!!template.input_fields?.length && (
                      <>
                        <h4 className="font-semibold text-sm">
                          Thông tin bổ sung BCĐX
                        </h4>
                        <p className="text-xs text-base-content/70">
                          Chỉ dùng cho bản xem thử. Trường bắt buộc còn trống
                          được đánh dấu và cảnh báo; đóng cửa sổ sẽ mất dữ liệu
                          nhập.
                          {isPair &&
                            " Key cùng kiểu được dùng chung giữa NQ/LK; sửa dữ liệu cần xem lại PDF bị ảnh hưởng. File cũ giữ lại không được cập nhật."}
                        </p>
                        <div className="grid gap-3 md:grid-cols-2 overflow-y-auto">
                          {template.input_fields.map((field) => {
                            const change = (event) => {
                              changeField("inputs", field, event.target.value);
                            };
                            return (
                              <label className="form-control" key={field.key}>
                                <span className="label-text mb-1 mr-2">
                                  {field.label}
                                  {field.required ? " (bắt buộc)" : ""}
                                  {sharedFieldHint(field, "inputs")}
                                </span>
                                {field.type === "textarea" ? (
                                  <textarea
                                    className="textarea textarea-bordered"
                                    value={inputs[field.key] ?? ""}
                                    disabled={rendering}
                                    maxLength={10000}
                                    onChange={change}
                                  />
                                ) : (
                                  <input
                                    className="input input-bordered"
                                    type={
                                      field.type === "date" ? "date" : "text"
                                    }
                                    inputMode={
                                      field.type === "number"
                                        ? "decimal"
                                        : undefined
                                    }
                                    value={inputs[field.key] ?? ""}
                                    disabled={rendering}
                                    maxLength={10000}
                                    onChange={change}
                                  />
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </>
                    )}
                    <p className="text-sm text-base-content/70">
                      Thông tin đề xuất chỉnh sửa tại đây sẽ được cập nhật khi lưu
                      và xem thử. Trường nhập bổ sung riêng của mẫu chỉ dùng để tạo tài liệu.
                    </p>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={renderPreview}
                      disabled={rendering}
                    >
                      {rendering
                        ? "Đang lưu và tạo bản xem thử..."
                        : "Lưu và xem thử"}
                    </button>
                    {previewUrl && docxBlob && (
                      <button type="button" className="btn btn-outline btn-sm ml-2"
                        disabled={rendering || blocking.length > 0} onClick={downloadWord}>
                        <Download size={15} /> Tải Word (.docx)
                      </button>
                    )}
                  </>
                )}
                {warnings.length > 0 && (
                  <div className="alert alert-warning text-sm">
                    <ul>
                      {warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {previewUrl && blocking.length > 0 && (
                  <div className="alert alert-error text-sm">
                    <div>
                      Không thể gửi duyệt:
                      <ul>
                        {blocking.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
                {previewUrl && signatureWarning && (
                  <div className="alert alert-warning text-sm">
                    {signatureWarning}
                  </div>
                )}
                {previewUrl && (
                  <section className="space-y-2" aria-label="Cấu hình ô ký">
                    <h4 className="font-semibold">Cấu hình ô ký</h4>
                    <p className="text-sm">
                      Chọn người ký, kéo hoặc đổi kích thước ô trên PDF. Tạo lại
                      PDF sẽ dò lại vị trí.
                    </p>
                    <div className="flex gap-2">
                      <select
                        aria-label="Chọn người ký"
                        className="select select-bordered select-sm flex-1"
                        value={selectedUser}
                        onChange={(event) =>
                          setSelectedUser(event.target.value)
                        }
                        disabled={rendering}
                      >
                        <option value="">-- Chọn người ký --</option>
                        {candidates
                          .filter(
                            (candidate) =>
                              !signers.some(
                                (signer) =>
                                  Number(signer.user_id) ===
                                  Number(candidate.id),
                              ),
                          )
                          .map((candidate) => (
                            <option key={candidate.id} value={candidate.id}>
                              {candidate.full_name}
                              {candidate.chuc_vu
                                ? ` (${candidate.chuc_vu})`
                                : ""}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={addSigner}
                        disabled={rendering || !selectedUser || !pageCount}
                      >
                        Thêm người ký
                      </button>
                    </div>
                    {signers.map((signer) => (
                      <div
                        key={signer.user_id}
                        className="flex flex-wrap items-center gap-2 rounded border p-2 text-sm"
                      >
                        <label className="flex-1">
                          <span className="sr-only">
                            Người ký {signer.full_name}
                          </span>
                          <select
                            aria-label={`Người ký ${signer.full_name}`}
                            className="select select-bordered select-sm w-full"
                            value={signer.user_id}
                            disabled={rendering}
                            onChange={(event) =>
                              replaceSigner(signer.user_id, event.target.value)
                            }
                          >
                            <option value={signer.user_id}>
                              {signer.full_name}
                            </option>
                            {candidates
                              .filter(
                                (candidate) =>
                                  !signers.some(
                                    (item) =>
                                      Number(item.user_id) ===
                                      Number(candidate.id),
                                  ),
                              )
                              .map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                  {candidate.full_name}
                                  {candidate.chuc_vu
                                    ? ` (${candidate.chuc_vu})`
                                    : ""}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          Trang{" "}
                          <input
                            aria-label={`Trang ký của ${signer.full_name}`}
                            type="number"
                            min="1"
                            max={pageCount || 1}
                            className="input input-bordered input-sm w-20"
                            value={signer.page}
                            disabled={rendering || !pageCount}
                            onChange={(event) => {
                              const page = Math.min(
                                pageCount,
                                Math.max(
                                  1,
                                  Number.parseInt(event.target.value, 10) || 1,
                                ),
                              );
                              setSigners((current) =>
                                current.map((item) =>
                                  item.user_id === signer.user_id
                                    ? { ...item, page }
                                    : item,
                                ),
                              );
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm text-error"
                          disabled={rendering}
                          onClick={() =>
                            setSigners((current) =>
                              current.filter(
                                (item) => item.user_id !== signer.user_id,
                              ),
                            )
                          }
                          aria-label={`Xóa người ký ${signer.full_name}`}
                        >
                          Xóa
                        </button>
                      </div>
                    ))}
                    <ProposalPreviewSignatureEditor
                      url={previewUrl}
                      signers={signers}
                      onChange={setSigners}
                      initialSigners={
                        initialSignaturesEnabled ? initialSigners : []
                      }
                      onInitialChange={setInitialSigners}
                      onPageCount={setPageCount}
                      disabled={rendering}
                    />
                    <section
                      className="space-y-2 rounded-lg border border-secondary/30 p-3"
                      aria-label="Cấu hình chữ ký nháy"
                    >
                      <label className="flex items-center gap-2 font-semibold">
                        <input
                          type="checkbox"
                          className="checkbox checkbox-secondary checkbox-sm"
                          checked={initialSignaturesEnabled}
                          disabled={rendering}
                          onChange={(event) =>
                            setInitialSignaturesEnabled(event.target.checked)
                          }
                        />
                        Cấu hình chữ ký nháy (không bắt buộc)
                      </label>
                      <p className="text-xs text-base-content/70">
                        Giao người ký và thêm một hoặc nhiều vị trí trên PDF.
                        Mỗi người xác nhận một lần để đóng ảnh chữ ký cá nhân
                        vào tất cả vị trí được giao; bản BCĐX không kèm tên hoặc
                        thời gian.
                      </p>
                      {initialSignaturesEnabled && (
                        <>
                          <div className="flex gap-2">
                            <select
                              aria-label="Chọn người ký nháy"
                              className="select select-bordered select-sm flex-1"
                              value={selectedInitialUser}
                              onChange={(event) =>
                                setSelectedInitialUser(event.target.value)
                              }
                              disabled={rendering}
                            >
                              <option value="">-- Chọn người ký nháy --</option>
                              {candidates
                                .filter(
                                  (candidate) =>
                                    !initialSigners.some(
                                      (group) =>
                                        Number(group.user_id) ===
                                        Number(candidate.id),
                                    ),
                                )
                                .map((candidate) => (
                                  <option
                                    key={candidate.id}
                                    value={candidate.id}
                                  >
                                    {candidate.full_name}
                                    {candidate.chuc_vu
                                      ? ` (${candidate.chuc_vu})`
                                      : ""}
                                  </option>
                                ))}
                            </select>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={addInitialSigner}
                              disabled={
                                rendering || !selectedInitialUser || !pageCount
                              }
                            >
                              Thêm người ký nháy
                            </button>
                          </div>
                          {initialSigners.map((group) => (
                            <div
                              key={group.user_id}
                              className="space-y-2 rounded border p-2 text-sm"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="flex-1">
                                  {group.full_name} · {group.boxes.length} vị
                                  trí
                                </span>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-xs"
                                  disabled={
                                    rendering || group.boxes.length >= 50
                                  }
                                  onClick={() =>
                                    addInitialPosition(group.user_id)
                                  }
                                >
                                  Thêm vị trí
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-xs text-error"
                                  disabled={rendering}
                                  onClick={() =>
                                    setInitialSigners((current) =>
                                      current.filter(
                                        (item) =>
                                          Number(item.user_id) !==
                                          Number(group.user_id),
                                      ),
                                    )
                                  }
                                >
                                  Xóa người
                                </button>
                              </div>
                              {group.boxes.map((box, index) => (
                                <div
                                  key={box.id}
                                  className="flex items-center gap-2 text-xs"
                                >
                                  <span className="flex-1">
                                    Vị trí {index + 1}
                                  </span>
                                  <label>
                                    Trang{" "}
                                    <input
                                      aria-label={`Trang ký nháy ${index + 1} của ${group.full_name}`}
                                      type="number"
                                      min="1"
                                      max={pageCount || 1}
                                      className="input input-bordered input-xs w-16"
                                      value={box.page}
                                      disabled={rendering || !pageCount}
                                      onChange={(event) => {
                                        const page = Math.min(
                                          pageCount,
                                          Math.max(
                                            1,
                                            Number.parseInt(
                                              event.target.value,
                                              10,
                                            ) || 1,
                                          ),
                                        );
                                        setInitialSigners((current) =>
                                          current.map((item) =>
                                            Number(item.user_id) !==
                                            Number(group.user_id)
                                              ? item
                                              : {
                                                  ...item,
                                                  boxes: item.boxes.map(
                                                    (position) =>
                                                      position.id === box.id
                                                        ? { ...position, page }
                                                        : position,
                                                  ),
                                                },
                                          ),
                                        );
                                      }}
                                    />
                                  </label>
                                  {group.boxes.length > 1 && (
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-xs text-error"
                                      disabled={rendering}
                                      aria-label={`Xóa vị trí ký nháy ${index + 1} của ${group.full_name}`}
                                      onClick={() =>
                                        setInitialSigners((current) =>
                                          current.map((item) =>
                                            Number(item.user_id) !==
                                            Number(group.user_id)
                                              ? item
                                              : {
                                                  ...item,
                                                  boxes: item.boxes.filter(
                                                    (position) =>
                                                      position.id !== box.id,
                                                  ),
                                                },
                                          ),
                                        )
                                      }
                                    >
                                      Xóa vị trí
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          ))}
                        </>
                      )}
                    </section>
                  </section>
                )}
              </>
            )}
            {(isPair || previewUrl) && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  rendering ||
                  (isPair ? !readyForPair : !proof || blocking.length > 0)
                }
                onClick={() => setConfirming(true)}
              >
                {rendering ? "Đang gửi duyệt..." : "Xác nhận gửi duyệt"}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="modal-backdrop" />
      <ConfirmDialog
        isOpen={confirming}
        type="warning"
        title="Gửi duyệt BCĐX"
        message={
          isPair
            ? `${requiredModels.length === 1 ? `Xác nhận đổi mô hình đề xuất thành ${requiredModels[0]} và gửi một BCĐX.` : "Gửi đồng thời hai BCĐX NQ và LK."} ${requiredModels.some((model) => allPairStates[model]?.retainedDocumentId) ? "File giữ lại có thể không khớp dữ liệu mới. " : ""}Cấu hình ký cũ của cả bộ sẽ bị hủy và phải cấu hình lại.`
            : "Gửi bản PDF đang xem sang bước duyệt BCĐX?"
        }
        confirmText="Gửi duyệt"
        onCancel={() => setConfirming(false)}
        onConfirm={sendReport}
      />
      {editingPoles && (
        <ProposalReportUpdateModal
          open
          record={{
            ...record,
            chot_so_luong_tru: poleRows || record.chot_so_luong_tru,
          }}
          initialChotRows={poleRows}
          splitByModel={isPair}
          onClose={() => setEditingPoles(false)}
          onSelectPoles={(rows) => {
            setPoleRows(rows);
            if (isPair) {
              if (!rows.some((row) => row.mo_hinh === modelTab)) {
                const next = ["NQ", "LK"].find((model) =>
                  rows.some((row) => row.mo_hinh === model),
                );
                if (next) switchModel(next);
              }
              if (
                ["NQ", "LK"].filter((model) =>
                  rows.some((row) => row.mo_hinh === model),
                ).length < 2
              ) {
                setRetainedDocumentId("");
                setPairStates((current) =>
                  Object.fromEntries(
                    Object.entries(current).map(([key, item]) => [
                      key,
                      { ...item, retainedDocumentId: "" },
                    ]),
                  ),
                );
              }
              invalidatePairPreviews();
            } else {
              setPreviewUrl("");
              setWarnings([]);
            }
            setEditingPoles(false);
          }}
        />
      )}
      {viewingFile && (
        <FileViewer
          file={viewingFile}
          fullScreen
          onClose={() => setViewingFile(null)}
        />
      )}
    </dialog>
  );
};

export default ProposalReportPreviewModal;
