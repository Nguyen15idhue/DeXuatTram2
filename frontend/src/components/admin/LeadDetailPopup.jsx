import { useState, useEffect, useMemo, useRef } from "react";
import { leadService, dynamicService, formService } from "../../services/api";
import { useAuth } from "../../features/identity/AuthContext";
import { useNavigate, useLocation } from "react-router-dom";
import FieldRenderer from "../dynamic/FieldRenderer";
import DynamicForm from "../dynamic/DynamicForm";
import LeadJourneyPopup from "./LeadJourneyPopup";
import LeadAssignDialog from "./LeadAssignDialog";
import LeadReportTab from "./LeadReportTab";
import Toast from "../Toast";
import ConfirmDialog from "../ConfirmDialog";
import {
  X,
  Pencil,
  Save,
  MapPinned,
  MapPin,
  Link2,
  FilePlus2,
  FileBarChart,
  FileText,
  Route,
  Split,
} from "lucide-react";
import useDataListMap from "../../hooks/useDataListMap";
import useDefaultViewId from "../../hooks/useDefaultViewId";
import useFieldOptions from "../../hooks/useFieldOptions";
import { collectTableDatalistIds } from "../../utils/tableColumnSource";
import { getLeadClassificationKind } from "../../utils/leadAccess";
import {
  parseGoogleMapsLink,
  resolveGoogleMapsShortUrl,
} from "../../utils/mapHelpers";
import {
  getLeadSectionKind,
  LEAD_TVBH_KEYS,
  leadFocusSectionForRole,
  leadSectionNotice,
  canViewLeadSection,
  canEditLeadSection,
} from "../../utils/leadSectionPerms";
import {
  canEditLead,
  canConsultLead,
  canAssignLead,
  canWriteLeadGeneral,
  canManageAllLeads,
  isLeadPortal,
  LEAD_CONSULTATION_OPTIONS,
} from "../../utils/leadAccess";

const parseJson = (v, fallback) => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === "object") return v;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};

const getFieldValue = (rec, field) => {
  if (!rec) return "";
  const key = field.field_key || field.key;
  if (rec[key] !== undefined && rec[key] !== null && rec[key] !== "")
    return rec[key];
  const cd =
    rec.custom_data && typeof rec.custom_data === "object"
      ? rec.custom_data
      : null;
  if (cd && cd[key] !== undefined) return cd[key];
  return rec[key];
};

const buildCrmExtraNote = (extra) => {
  const entries =
    extra && typeof extra === "object" && !Array.isArray(extra)
      ? Object.entries(extra)
      : [];
  const lines = [];
  for (const [key, value] of entries) {
    const fieldKey = String(key ?? "").trim();
    if (!fieldKey) continue;
    const text = value === null || value === undefined ? "" : String(value);
    const clean = text.replace(/\r\n/g, " ").trim();
    if (!clean) continue;
    lines.push(`${fieldKey}: ${clean}`);
  }
  return lines.join("\n");
};

const proposalPrefill = (record, draft = {}) => {
  const source = { ...record, ...draft };
  const sameProvince = source.province === record.province;
  return {
    owner_name: source.full_name || "", owner_phone: source.phone || "",
    address: source.address || "", province: source.province || "",
    xa_phuong: source.ward || "",
    ma_tinh: sameProvince ? record.province_code || "" : "",
    vung_mien: sameProvince ? record.region || "" : "",
  };
};

const LeadDetailPopup = ({
  recordId,
  mode: modeProp = "view",
  onClose,
  onSaved,
  onSwitchMode,
}) => {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const role = (user && user.role) || "";
  const focusFromNav =
    (location && location.state && location.state.focusSection) || null;
  const focusFromQuery = useMemo(() => {
    try {
      const q = new URLSearchParams((location && location.search) || "");
      return q.get("focusSection");
    } catch {
      return null;
    }
  }, [location && location.search]);
  const focusSection =
    focusFromNav || focusFromQuery || (canManageAllLeads(user) ? null : leadFocusSectionForRole(role));
  const sectionNotice = canManageAllLeads(user) ? "" : leadSectionNotice(role);
  const leadsViewId = useDefaultViewId("leads", null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState({ message: "", type: "success" });
  const [record, setRecord] = useState(null);
  const [requestedMode, setMode] = useState(modeProp);
  const mode = canEditLead(user, record) ? requestedMode : "view";
  const [draftFields, setDraftFields] = useState({});
  const { getSelectOptions } = useFieldOptions("leads", ["customer_classification"]);
  const classification = (mode === "edit" ? draftFields.customer_classification : undefined)
    ?? record?.customer_classification;
  const classificationOptions = getSelectOptions("customer_classification");
  const classificationKind = getLeadClassificationKind(classification)
    || getLeadClassificationKind(classificationOptions.find((option) => option.value === classification)?.label);
  const editClassificationLabel = mode === "edit" && (
    classificationKind === "interested" ? "ƯT1_Quan tâm"
      : classificationKind === "potential" ? "ƯT2_Tiềm năng" : null
  );
  const [viewFields, setViewFields] = useState([]);
  const [allFields, setAllFields] = useState([]);
  const [formConfig, setFormConfig] = useState(null);
  const readOnlyKeys = useMemo(() => {
    if (canWriteLeadGeneral(user, record)) return [];
    if (!canConsultLead(user, record)) return "*";
    return [
      ...new Set(
        [...viewFields, ...allFields, ...(formConfig?.fields || [])].map(
          (f) => f.field_key || f.key,
        ),
      ),
    ].filter((key) => !LEAD_TVBH_KEYS.includes(key));
  }, [user, record, viewFields, allFields, formConfig]);
  const [saving, setSaving] = useState(false);
  const [showCreateProposal, setShowCreateProposal] = useState(false);
  const [proposalOpened, setProposalOpened] = useState(false);
  const [pendingLead, setPendingLead] = useState(null);
  const [proposalSeed, setProposalSeed] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const proposalRequest = useRef(null);
  const saveIntent = useRef(null);
  const [creatingProposal, setCreatingProposal] = useState(false);
  const [addingCrmExtra, setAddingCrmExtra] = useState(false);
  const [showJourney, setShowJourney] = useState(false);
  const [showAssign, setShowAssign] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [quickFormId, setQuickFormId] = useState(null);
  const [mapLink, setMapLink] = useState("");
  const [mapCoords, setMapCoords] = useState({ latitude: "", longitude: "" });
  const [linkError, setLinkError] = useState("");
  const [resolvingLink, setResolvingLink] = useState(false);

  useEffect(() => {
    setMode(modeProp);
  }, [modeProp]);

  useEffect(() => {
    if (mode !== "edit") setDraftFields({});
  }, [mode]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    formService
      .getQuickCreate("station_proposals", token)
      .then((res) => {
        if (!cancelled && res && res.success)
          setQuickFormId(res.data ? res.data.id : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token]);

  const openCreateProposal = () => {
    if (!proposalOpened) {
      setProposalSeed(proposalPrefill(record, pendingLead || {}));
    }
    setProposalOpened(true);
    setShowCreateProposal(true);
  };

  const handleGoogleMapLink = async () => {
    const url = mapLink.trim();
    if (!url) return;
    setLinkError("");
    setResolvingLink(true);
    try {
      let coords = parseGoogleMapsLink(url);
      if (coords && coords.needResolve) {
        coords = await resolveGoogleMapsShortUrl(coords.url);
      }
      if (coords && coords.lat != null && coords.lng != null) {
        setMapCoords({
          latitude: Number(coords.lat).toFixed(6),
          longitude: Number(coords.lng).toFixed(6),
        });
        setMapLink("");
      } else {
        setLinkError("Không đọc được tọa độ từ link Google Maps");
      }
    } catch {
      setLinkError("Không đọc được tọa độ từ link Google Maps");
    } finally {
      setResolvingLink(false);
    }
  };

  const dataListIds = useMemo(() => {
    const ids = new Set(
      [...viewFields, ...allFields].map((f) => f.data_list_id).filter(Boolean),
    );
    [...viewFields, ...allFields].forEach((f) => {
      if (f.type !== "table") return;
      const tc = parseJson(f.source_config, {});
      (tc.columns || []).forEach((col) => {
        for (const id of collectTableDatalistIds([col], allFields)) ids.add(id);
      });
    });
    return [...ids];
  }, [viewFields, allFields]);
  const dataListOptions = useDataListMap(dataListIds);

  useEffect(() => {
    if (!recordId || !token) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const res = await leadService.getById(recordId, token);
        if (cancelled) return;
        if (!res.success) {
          setError(res.message || "Không tìm thấy Lead");
          return;
        }
        setRecord(res.data);
      } catch {
        if (!cancelled) setError("Lỗi tải Lead");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [recordId, token]);

  useEffect(() => {
    if (!leadsViewId || !token) return;
    let cancelled = false;
    dynamicService
      .getViewConfig("leads", leadsViewId)
      .then((res) => {
        if (cancelled || !res || !res.success) return;
        setViewFields(res.data.fields || []);
        setAllFields(res.data.allFields || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [leadsViewId, token]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    formService
      .getByEntityAndPurpose("leads", "view")
      .then(async (formRes) => {
        if (cancelled || !formRes.success || !formRes.data) return;
        const lc = parseJson(formRes.data.layout_config, null);
        const full = await formService
          .getById(formRes.data.id)
          .catch(() => null);
        if (cancelled) return;
        setFormConfig({
          ...formRes.data,
          layout_config: lc,
          fields: full && full.success ? full.data.fields : [],
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token]);

  const fieldsByKey = useMemo(() => {
    const map = {};
    [...viewFields, ...allFields].forEach((f) => {
      map[f.field_key || f.key] = f;
    });
    return map;
  }, [viewFields, allFields]);

  const layout = useMemo(() => {
    if (!formConfig?.layout_config?.sections) return null;
    const rawSections = formConfig.layout_config.sections || [];
    const sectionMap = {};
    rawSections.forEach((s) => {
      if (s && s.id) sectionMap[s.id] = s;
    });
    const cellMap = {};
    (formConfig.fields || []).forEach((f) => {
      const cfg = parseJson(f.config, null);
      if (cfg && cfg.rowId != null && cfg.colIndex != null) {
        cellMap[`${cfg.rowId}-${cfg.colIndex}`] =
          fieldsByKey[f.key || f.field_key] || null;
      }
    });
    return { sections: rawSections, sectionMap, cellMap };
  }, [formConfig, fieldsByKey]);

  const fieldSectionMap = useMemo(() => {
    const map = {};
    const secs = (layout && layout.sections) || [];
    (formConfig?.fields || []).forEach((f) => {
      const cfg = parseJson(f.config, null);
      const key = f.key || f.field_key;
      if (!key || !cfg || cfg.rowId == null) return;
      const sec = secs.find(
        (s) => s && (s.rows || []).some((r) => r && r.id === cfg.rowId),
      );
      if (sec) map[key] = sec;
    });
    return map;
  }, [formConfig, layout]);

  const handleDraftChange = ({ customer_classification, sales_outcome, ...other }) => {
    saveIntent.current = null;
    if (customer_classification !== undefined || sales_outcome !== undefined ||
        Object.keys(other).some((key) => key !== "latitude" && key !== "longitude")) setDirty(true);
    if (customer_classification === undefined && sales_outcome === undefined) return;
    setDraftFields((previous) => ({
      ...previous,
      ...(customer_classification !== undefined && { customer_classification }),
      ...(sales_outcome !== undefined && { sales_outcome }),
    }));
  };

  const mayCreateProposal = (lead) => !isLeadPortal(user) && canConsultLead(user, lead);
  const canCreateProposalFrom = (lead) =>
    !!lead && lead.consultation_status === "SUCCESS" && lead.sales_outcome === "SUCCESS" && mayCreateProposal(lead);
  const isSuperAdmin = user?.role === "SUPER_ADMIN";
  const isSuccessTransition = !!record && !record.has_proposal
    && record.sales_outcome !== "SUCCESS"
    && (draftFields.sales_outcome ?? record.sales_outcome) === "SUCCESS";
  const saveAndCreate = !loading && !error && !!record && mayCreateProposal(record)
    && isSuccessTransition && !isSuperAdmin;
  const showSaveChoice = !loading && !error && !!record && mayCreateProposal(record)
    && isSuccessTransition && isSuperAdmin;

  const requestClose = () => {
    if (mode === "edit" && dirty) setConfirmClose(true);
    else onClose();
  };

  const handleSave = async (formData) => {
    const intent = saveIntent.current || "plain";
    saveIntent.current = null;
    if (!canEditLead(user, record))
      throw new Error("Không có quyền cập nhật khách hàng");
    setSaving(true);
    try {
      const payload = { ...(formData || {}) };
      Object.keys(payload).forEach((k) => {
        if (!canWriteLeadGeneral(user, record) && !LEAD_TVBH_KEYS.includes(k)) {
          delete payload[k];
          return;
        }
        if ((readOnlyKeys || []).includes(k)) {
          delete payload[k];
          return;
        }
        const sec = fieldSectionMap[k];
        if (
          sec &&
          !canEditLeadSection(sec, user) &&
          !(canConsultLead(user, record) && LEAD_TVBH_KEYS.includes(k))
        )
          delete payload[k];
      });
      if (pendingLead && proposalRequest.current &&
          JSON.stringify(payload) !== JSON.stringify(pendingLead)) {
        throw new Error("Yêu cầu trước chưa xác nhận kết quả. Hãy gửi lại đúng dữ liệu để kiểm tra trước khi thay đổi.");
      }
      const nextOutcome = payload.sales_outcome ?? record.sales_outcome;
      const shouldOpenProposal = nextOutcome === "SUCCESS"
        && record.sales_outcome !== "SUCCESS" && !record.has_proposal
        && (!isSuperAdmin || intent === "create");
      if (shouldOpenProposal) {
        if (!mayCreateProposal(record)) throw new Error("Cần người có quyền tư vấn tạo đề xuất trước khi lưu khách hàng.");
        setPendingLead(payload);
        if (!proposalOpened) {
          setProposalSeed(proposalPrefill(record, payload));
        }
        setProposalOpened(true);
        setShowCreateProposal(true);
        return;
      }
      const res = await leadService.update(recordId, payload, token);
      if (res.success) {
        setRecord(res.data);
        setDirty(false);
        setPendingLead(null);
        setProposalOpened(false);
        setProposalSeed(null);
        setMapCoords({ latitude: "", longitude: "" });
        setMapLink("");
        proposalRequest.current = null;
        setToast({ message: "Cập nhật Lead thành công", type: "success" });
        if (onSaved) onSaved();
        setMode("view");
        if (onSwitchMode) onSwitchMode("view");
      } else {
        throw new Error(res.message || "Cập nhật thất bại");
      }
    } catch (err) {
      setToast({ message: err.message || "Lỗi cập nhật", type: "error" });
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const proposalInitialData = useMemo(() =>
    mapCoords.latitude && mapCoords.longitude ? mapCoords : proposalSeed || {},
  [mapCoords, proposalSeed]);

  const handleCreateProposal = async (formData) => {
    if (!pendingLead && !canCreateProposalFrom(record))
      throw new Error("Chưa đủ điều kiện tạo đề xuất");
    setCreatingProposal(true);
    try {
      const data = pendingLead ? { lead: pendingLead, proposal: formData, edit_version: record.edit_version } : formData;
      const serialized = JSON.stringify(data);
      if (proposalRequest.current && proposalRequest.current.serialized !== serialized) {
        throw new Error("Yêu cầu trước chưa xác nhận kết quả. Hãy gửi lại đúng dữ liệu để kiểm tra trước khi thay đổi.");
      }
      if (!proposalRequest.current) {
        const key = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        proposalRequest.current = { serialized, key };
      }
      const res = pendingLead
        ? await leadService.saveAndCreateProposal(recordId, data, token, proposalRequest.current.key)
        : await leadService.createProposal(recordId, data, token, proposalRequest.current.key);
      if (res.success) {
        const pid = res.data && res.data.id;
        setDirty(false);
        if (onSaved) onSaved();
        setToast({
          message: res.message || "Tạo đề xuất thành công",
          type: "success",
        });
        setShowCreateProposal(false);
        if (pid) navigate(`/admin/proposals/chi-tiet/${pid}`);
      } else {
        if (pendingLead && res.httpStatus >= 400 && res.httpStatus < 500) proposalRequest.current = null;
        throw new Error(res.message || "Tạo đề xuất thất bại");
      }
    } catch (err) {
      setToast({ message: err.message || "Lỗi tạo đề xuất", type: "error" });
      throw err;
    } finally {
      setCreatingProposal(false);
    }
  };

  const handleAddCrmExtraToCskh = async () => {
    if (!record || !canWriteLeadGeneral(user, record)) return;
    const extra =
      record.custom_data && typeof record.custom_data === "object"
        ? record.custom_data.extra
        : null;
    const noteText = buildCrmExtraNote(extra);
    if (!noteText) {
      setToast({
        message: "Lead chưa có nội dung extra từ CRM để thêm vào ghi chú CSKH",
        type: "error",
      });
      return;
    }
    const existing = Array.isArray(record.custom_data?.cskh_history)
      ? record.custom_data.cskh_history
      : [];
    const lastNote = existing.length
      ? String(existing[existing.length - 1]?.note || "")
      : "";
    const cskhHistory =
      lastNote === noteText
        ? existing
        : [...existing, { note: noteText, at: new Date().toISOString() }];
    setAddingCrmExtra(true);
    try {
      const res = await leadService.update(
        record.id,
        { cskh_history: cskhHistory },
        token,
      );
      if (res && res.success) {
        setToast({
          message: "Đã thêm nội dung CRM vào ghi chú CSKH",
          type: "success",
        });
        const fresh = await leadService.getById(record.id, token);
        if (fresh && fresh.success) setRecord(fresh.data);
        if (onSaved) onSaved();
      } else {
        throw new Error(
          (res && res.message) || "Thêm nội dung CRM vào ghi chú CSKH thất bại",
        );
      }
    } catch (err) {
      setToast({
        message:
          (err && err.message) || "Lỗi thêm nội dung CRM vào ghi chú CSKH",
        type: "error",
      });
    } finally {
      setAddingCrmExtra(false);
    }
  };

  const renderFieldInput = (field) => {
    const key = field.field_key || field.key;
    const value = getFieldValue(record, field);
    if (key === "consultation_status")
      return (
        LEAD_CONSULTATION_OPTIONS.find((option) => option.value === value)
          ?.label ||
        value ||
        "—"
      );
    return (
      <FieldRenderer
        field={field}
        value={value}
        entity="leads"
        entityId={record.id}
        dataListOptions={dataListOptions}
        expandTable
        showFullText
      />
    );
  };

  const renderRows = (sec) =>
    (sec.rows || []).map((row) => {
      const cols = parseInt((row.columns || "1:1").split(":")[1]);
      return (
        <div
          key={row.id}
          className="form-row"
          style={{ display: "flex", gap: 12, marginBottom: 12 }}
        >
          {Array.from({ length: cols }).map((_, ci) => {
            const field = layout ? layout.cellMap[`${row.id}-${ci}`] : null;
            if (!field) return <div key={ci} style={{ flex: 1 }} />;
            const label = field.field_label || field.label;
            const isFullRow = field.type === "table";
            return (
              <div
                key={ci}
                style={{
                  flex: isFullRow ? "1 1 100%" : 1,
                  minWidth: 0,
                  maxWidth: isFullRow ? "100%" : undefined,
                }}
              >
                <label
                  style={{
                    fontWeight: 500,
                    fontSize: 13,
                    color: "#374151",
                    marginBottom: 4,
                    display: "block",
                  }}
                >
                  {label}
                </label>
                <div
                  style={{
                    border: "1px solid #e2e8f0",
                    borderRadius: 8,
                    padding: "8px 12px",
                    background: "#f8fafc",
                    minHeight: 38,
                  }}
                >
                  {renderFieldInput(field)}
                </div>
              </div>
            );
          })}
        </div>
      );
    });

  const canCreateProposal = canCreateProposalFrom(record);
  const crmExtraNoteText = record
    ? buildCrmExtraNote(
        record.custom_data && typeof record.custom_data === "object"
          ? record.custom_data.extra
          : null,
      )
    : "";
  const canEditCskhSection = useMemo(() => {
    try {
      return (
        canWriteLeadGeneral(user, record) &&
        canEditLeadSection(
          { id: "cskh_manual", title: "Chăm sóc khách hàng (CSKH)" },
          user,
        )
      );
    } catch {
      return false;
    }
  }, [user, record]);

  return (
    <div
      className="modal-overlay"
      onClick={mode === "edit" || saving ? undefined : onClose}
    >
      <Toast
        message={toast.message}
        type={toast.type}
        onClose={() => setToast({ message: "", type: "success" })}
      />
      <div
        className="legacy-modal legacy-modal-lg popup-detail"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="popup-header">
          <div className="flex flex-wrap items-center gap-2">
            <h2>
              Lead #{record ? record.id : ""} {mode === "edit" && "(chỉnh sửa)"}
            </h2>
            {!loading && record && (
              <span className="badge badge-ghost" aria-label="Phân loại khách hàng">
                {editClassificationLabel || (classification ? (
                  <FieldRenderer
                    field={{ type: "select", options: classificationOptions }}
                    value={classification}
                    entity="leads"
                  />
                ) : "Chưa phân loại")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn btn-sm btn-outline gap-1"
              onClick={() => setShowJourney(true)}
              title="Xem hành trình Lead"
            >
              <Route size={14} />{" "}
              <span className="hidden sm:inline">Hành trình</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline btn-accent gap-1"
              onClick={() => setShowReport(true)}
              title="Báo cáo 360 của Lead"
            >
              <FileBarChart size={14} />{" "}
              <span className="hidden sm:inline">Báo cáo 360</span>
            </button>
            {record && canAssignLead(user, record) && (
              <button
                type="button"
                className="btn btn-sm btn-outline btn-primary gap-1"
                onClick={() => setShowAssign(true)}
                title="Phân chia Lead cho Giám đốc Khu vực"
              >
                <Split size={14} />{" "}
                <span className="hidden sm:inline">Phân chia Lead</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-circle"
              onClick={requestClose}
              disabled={saving || creatingProposal}
              aria-label="Đóng"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div
          className="popup-body"
          style={{ maxHeight: "70vh", overflowY: "auto", padding: 16 }}
        >
          {loading && <div className="text-center py-6">Đang tải...</div>}
          {!loading && error && (
            <div className="alert alert-error">{error}</div>
          )}
          {!loading &&
            !error &&
            record &&
            mode === "view" &&
            (layout ? (
              layout.sections
                .filter((sec) => canViewLeadSection(sec, user))
                .map((sec, secIdx) => (
                  <fieldset
                    key={sec.id}
                    className={`form-section form-section-block${secIdx === 0 ? " form-section-block-first" : ""}`}
                    data-lead-section={
                      getLeadSectionKind(sec.title) || undefined
                    }
                  >
                    {sec.title && (
                      <legend
                        className="form-section-title"
                        style={{ fontWeight: 600, padding: "0 6px" }}
                      >
                        {sec.title}
                      </legend>
                    )}
                    {renderRows(sec)}
                  </fieldset>
                ))
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {viewFields.map((f) => (
                  <div key={f.key}>
                    <label
                      style={{
                        fontWeight: 500,
                        fontSize: 13,
                        color: "#374151",
                        marginBottom: 4,
                        display: "block",
                      }}
                    >
                      {f.label}
                    </label>
                    <div
                      style={{
                        border: "1px solid #e2e8f0",
                        borderRadius: 8,
                        padding: "8px 12px",
                        background: "#f8fafc",
                        minHeight: 38,
                      }}
                    >
                      {renderFieldInput(f)}
                    </div>
                  </div>
                ))}
              </div>
            ))}
          {!loading && !error && record && mode === "edit" && (
            <>
              {sectionNotice && (
                <div className="alert alert-info text-sm py-2 mb-3">
                  {sectionNotice}
                </div>
              )}
              <DynamicForm
                entity="leads"
                purpose="view"
                initialData={record}
                onSubmit={handleSave}
                onValuesChange={handleDraftChange}
                hideActions
                htmlId="lead-edit-form"
                readOnlyKeys={readOnlyKeys}
                skipValidationKeys={
                  Array.isArray(readOnlyKeys) ? readOnlyKeys : []
                }
                focusSection={focusSection}
              />
            </>
          )}
        </div>

        <div
          className="popup-footer"
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            justifyContent: "flex-end",
            padding: 12,
            borderTop: "1px solid #e2e8f0",
          }}
        >
          {mode === "view" && (
            <>
              {canCreateProposal && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline btn-primary gap-1"
                  onClick={openCreateProposal}
                >
                  <FilePlus2 size={14} /> Tạo đề xuất
                </button>
              )}
              {canEditLead(user, record) && (
                <button
                  type="button"
                  className="btn btn-sm btn-warning gap-1"
                  onClick={() => {
                    setMode("edit");
                    if (onSwitchMode) onSwitchMode("edit");
                  }}
                >
                  <Pencil size={14} /> Sửa
                </button>
              )}
            </>
          )}
          {mode === "edit" && (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setMode("view");
                  setDirty(false);
                  setPendingLead(null);
                  setProposalOpened(false);
                  setProposalSeed(null);
                  proposalRequest.current = null;
                  saveIntent.current = null;
                  if (onSwitchMode) onSwitchMode("view");
                }}
                disabled={saving}
              >
                Hủy
              </button>
              <button
                type="submit"
                form="lead-edit-form"
                className="btn btn-primary btn-sm gap-1"
                onClick={() => { saveIntent.current = saveAndCreate ? "create" : "plain"; }}
                disabled={saving || loading || !!error}
              >
                <Save size={14} /> {saving ? "Đang lưu..." : saveAndCreate ? "Lưu và tạo đề xuất" : "Lưu"}
              </button>
              {showSaveChoice && (
                <button
                  type="submit"
                  form="lead-edit-form"
                  className="btn btn-outline btn-primary btn-sm gap-1"
                  onClick={() => { saveIntent.current = "create"; }}
                  disabled={saving || loading || !!error}
                >
                  <FilePlus2 size={14} /> Lưu và tạo đề xuất
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={requestClose}
            disabled={saving || creatingProposal}
          >
            Đóng
          </button>
        </div>
      </div>

      {showJourney && record && (
        <LeadJourneyPopup
          leadId={record.id}
          onClose={() => setShowJourney(false)}
        />
      )}

      {showReport && record && (
        <LeadReportTab
          leadId={record.id}
          onClose={() => setShowReport(false)}
        />
      )}

      <LeadAssignDialog
        open={showAssign && !!record}
        leads={record ? [record] : []}
        onClose={() => setShowAssign(false)}
        onDone={(res) => {
          setToast({
            message: (res && res.message) || "Phân chia Lead thành công",
            type: "success",
          });
          if (record) {
            leadService
              .getById(record.id, token)
              .then((r) => {
                if (r && r.success) setRecord(r.data);
              })
              .catch(() => {});
          }
          if (onSaved) onSaved();
        }}
      />

      {proposalOpened && (
        <dialog
          className="modal modal-open"
          style={{ display: showCreateProposal ? undefined : "none" }}
          onCancel={(e) => e.preventDefault()}
        >
          <div
            className="modal-box max-w-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-lg">
                Tạo nhanh đề xuất từ Lead #{record.id}
              </h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-circle"
                onClick={() => setShowCreateProposal(false)}
                disabled={creatingProposal}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="border border-base-300 rounded-lg p-3 mb-4">
              <label className="text-sm font-medium block mb-2">
                Lấy tọa độ từ link Google Maps
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Dán link Google Maps vào đây..."
                  className="input input-bordered input-sm flex-1"
                  value={mapLink}
                  onChange={(e) => {
                    setMapLink(e.target.value);
                    if (linkError) setLinkError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleGoogleMapLink();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm gap-1"
                  onClick={handleGoogleMapLink}
                  disabled={resolvingLink || !mapLink.trim()}
                >
                  <Link2 size={14} />
                  {resolvingLink ? "..." : "Lấy tọa độ"}
                </button>
              </div>
              {linkError && (
                <div className="alert alert-error text-sm mt-2">
                  {linkError}
                </div>
              )}
              {mapCoords.latitude && mapCoords.longitude && (
                <div className="flex items-center gap-1.5 mt-2 px-3 py-2 bg-blue-50 rounded-md text-sm text-base-content/80">
                  <MapPin size={14} />
                  Vĩ độ: {mapCoords.latitude} | Kinh độ: {mapCoords.longitude}
                </div>
              )}
              {!mapCoords.latitude && (
                <div className="flex items-center gap-2 mt-2 text-xs text-base-content/60">
                  <MapPinned size={12} /> Tọa độ (Vĩ độ/Kinh độ) là bắt buộc —
                  dán link ở trên hoặc nhập trực tiếp trong form.
                </div>
              )}
            </div>
            <DynamicForm
              key={`lead-proposal-${record.id}-${quickFormId || "full"}`}
              entity="station_proposals"
              purpose="create"
              formId={quickFormId || undefined}
              initialData={proposalInitialData}
              onSubmit={handleCreateProposal}
            >
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowCreateProposal(false)}
                disabled={creatingProposal}
              >
                Hủy
              </button>
            </DynamicForm>
          </div>
          <div className="modal-backdrop" />
        </dialog>
      )}
      <ConfirmDialog
        isOpen={confirmClose}
        title="Bỏ dữ liệu chưa lưu?"
        message="Dữ liệu đang nhập sẽ bị mất nếu đóng cửa sổ."
        confirmText="Bỏ nháp"
        cancelText="Tiếp tục chỉnh sửa"
        onCancel={() => setConfirmClose(false)}
        onConfirm={onClose}
      />
    </div>
  );
};

export default LeadDetailPopup;
