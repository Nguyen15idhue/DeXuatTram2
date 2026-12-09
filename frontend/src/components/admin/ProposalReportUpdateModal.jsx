import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../../features/identity/AuthContext";
import { dataListService, proposalReportService } from "../../services/api";
import FileUpload from "../dynamic/FileUpload";
import { Plus, Trash2, Upload, X } from "lucide-react";
import {
  getReportFiles,
  RE_CREATING_STATUS,
  UPDATING_STATUS,
} from "../../utils/proposalReport";
import { getLegalDocFiles, getProposalLegalName } from "../../utils/proposalGrading";
import { ensureDocumentResponse } from '../../utils/proposalDocuments';

const FILE_ACCEPT =
  "application/pdf,.pdf,application/msword,.doc,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx";
const REPORT_FILE_TYPES = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const TRU_LIST_ID = 18;
const MODEL_OPTIONS = [
  { value: "TDT", label: "Tự đầu tư (TDT)" },
  { value: "LK", label: "Liên kết (LK)" },
  { value: "NQ", label: "Nhượng quyền (NQ)" },
];

const emptyRow = () => ({
  mo_hinh: "",
  so_luong: "",
  loai_tru: "",
  gia_chot: "",
  ghi_chu: "",
});

const isAllowedReportFile = (file) => {
  const extension = `.${String(file?.name || "")
    .split(".")
    .pop()}`.toLowerCase();
  return (
    REPORT_FILE_TYPES[extension] === String(file?.type || "").toLowerCase()
  );
};

const toUploadValue = (row) =>
  (getLegalDocFiles(row, 'file_bc_dx_sources').length ? getLegalDocFiles(row, 'file_bc_dx_sources') : getReportFiles(row))
    .filter((file) => file.id)
    .map((file) => ({
      id: file.id,
      original_name: file.name || `File #${file.id}`,
      mime_type: file.mime_type || null,
    }));

const parseRows = (value) => {
  let parsed = value;
  for (
    let attempt = 0;
    attempt < 2 && typeof parsed === "string";
    attempt += 1
  ) {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return [];
  const rows = parsed.rows ?? parsed.data ?? parsed.items ?? parsed.value;
  return rows === parsed ? [] : parseRows(rows);
};

const getCustomData = (record) => {
  if (record?.custom_data && typeof record.custom_data === "object")
    return record.custom_data;
  if (typeof record?.custom_data === "string") {
    try {
      return JSON.parse(record.custom_data);
    } catch {
      return {};
    }
  }
  return {};
};

const normalizeModel = (value) => {
  const candidates =
    value && typeof value === "object"
      ? [value.value, value.code, value.label, value.name, value.id]
      : [value];
  for (const candidate of candidates) {
    const normalized = String(candidate || "")
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/\s+/g, " ");
    if (
      normalized === "nq_lk" ||
      normalized.includes("nq_lk") ||
      (normalized.includes("nhuong quyen") && normalized.includes("lien ket"))
    ) {
      return "NQ_LK";
    }
    if (normalized === "tdt" || normalized.includes("tu dau tu")) return "TDT";
    if (normalized === "nq" || normalized.includes("nhuong quyen")) return "NQ";
    if (normalized === "lk" || normalized.includes("lien ket")) return "LK";
  }
  return "";
};

const getTableCellValue = (value) => {
  if (value && typeof value === "object") {
    return value.value ?? value.code ?? value.label ?? value.name ?? "";
  }
  return value ?? "";
};

const getProposedPoleRows = (record) => {
  const customData = getCustomData(record);
  const model = normalizeModel(
    record?.mo_hinh_dau_tu ?? customData.mo_hinh_dau_tu,
  );
  const allSourceTables = [
    { model: "TDT", key: "tdt_tru" },
    { model: "NQ", key: "loai_tru_nq" },
    { model: "LK", key: "loai_tru_lk" },
  ];
  const sourceTables =
    model === "NQ_LK"
      ? allSourceTables.filter((source) => ["NQ", "LK"].includes(source.model))
      : model
        ? allSourceTables.filter((source) => source.model === model)
        : allSourceTables;
  const rows = sourceTables.flatMap((source) => {
    const proposedRows = parseRows(
      record?.[source.key] ?? customData[source.key],
    );
    return proposedRows
      .map((row) => {
        const quantity = getTableCellValue(row?.so_luong);
        return {
          mo_hinh: source.model,
          so_luong: quantity,
          loai_tru: String(
            getTableCellValue(row?.loai_tru ?? row?.khoan_muc) || "",
          ),
          gia_niem_yet: getTableCellValue(row?.gia_niem_yet),
          gia_uu_dai: getTableCellValue(row?.gia_uu_dai),
          ghi_chu: "",
        };
      })
      .filter((row) => Number(row.so_luong) > 0);
  });
  if (rows.length > 0) return rows;

  const legacyPoleType = String(
    getTableCellValue(record?.loai_tru ?? customData.loai_tru) || "",
  ).trim();
  if (!legacyPoleType) return [emptyRow()];
  const legacyQuantity = getTableCellValue(
    record?.so_luong_tru ?? customData.so_luong_tru,
  );
  return [
    {
      mo_hinh: model,
      so_luong: Number(legacyQuantity) > 0 ? legacyQuantity : 1,
      loai_tru: legacyPoleType,
    },
  ];
};

const formatMoney = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? `${number.toLocaleString("vi-VN")} ₫` : "—";
};

const formatExpectedOnDate = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(
    String(value || "").slice(0, 10),
  );
  return match ? `${match[3]}-${match[2]}-${match[1]}` : "";
};

const parseExpectedOnDate = (value) => {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(value || "").trim());
  if (!match) return null;
  const [, dayText, monthText, yearText] = match;
  const day = Number(dayText);
  const month = Number(monthText);
  const year = Number(yearText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1000 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${yearText}-${monthText}-${dayText}`;
};

const ProposalReportUpdateModal = ({
  open,
  record,
  onClose,
  onSaved,
  onUpload,
  onSelectPoles,
  initialChotRows,
  splitByModel = false,
}) => {
  const { token } = useAuth();
  const [files, setFiles] = useState([]);
  const [existingFileIds, setExistingFileIds] = useState([]);
  const [chotRows, setChotRows] = useState([emptyRow()]);
  const [expectedOnDate, setExpectedOnDate] = useState("");
  const [truTypes, setTruTypes] = useState([]);
  const [loadingTypes, setLoadingTypes] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);

  const code = record?.ma_de_xuat || (record?.id ? `#${record.id}` : "");
  const legalName = useMemo(
    () => (record ? getProposalLegalName(record) : ""),
    [record],
  );
  const pricesByName = useMemo(
    () => new Map(truTypes.map((item) => [String(item.ten), { gia: Number(item.gia), gia_uu_dai: Number(item.gia_uu_dai) }])),
    [truTypes],
  );
  const totalValue = useMemo(
    () =>
      chotRows.reduce((sum, row) => {
        const quantity = Number(row.so_luong);
        const price = Number(row.gia_chot);
        return Number.isFinite(quantity) && Number.isFinite(price)
          ? sum + quantity * price
          : sum;
      }, 0),
    [chotRows],
  );
  const hasCompleteRows =
    chotRows.length > 0 &&
    chotRows.every(
      (row) =>
        MODEL_OPTIONS.some(option => option.value === row.mo_hinh) &&
        Number.isInteger(Number(row.so_luong)) &&
        Number(row.so_luong) > 0 &&
        row.loai_tru &&
        Number.isFinite(pricesByName.get(String(row.loai_tru))?.gia),
    );

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const previousFiles = toUploadValue(record);
    setFiles(previousFiles);
    setExistingFileIds(
      previousFiles.map((file) => Number(file.id)).filter(Number.isFinite),
    );
    setExpectedOnDate(formatExpectedOnDate(record?.ngay_du_kien_on));
    setChotRows(
      Array.isArray(initialChotRows) && initialChotRows.length > 0
        ? initialChotRows.map((row) => ({ ...row }))
        : parseRows(record?.chot_so_luong_tru).length > 0
        ? parseRows(record?.chot_so_luong_tru).map((row) => ({
            mo_hinh: row.mo_hinh || "",
            so_luong: row.so_luong ?? "",
            loai_tru: row.loai_tru || "",
            gia_chot: row.gia_chot ?? "",
            ghi_chu: row.ghi_chu || "",
            gia_niem_yet: row.gia_niem_yet ?? "",
            gia_uu_dai: row.gia_uu_dai ?? "",
          }))
        : getProposedPoleRows(record).map((row) => ({ ...row, gia_chot: "" })),
    );
    setError("");
    setUploading(false);
    setSaving(false);
    setLoadingTypes(true);
    dataListService
      .getById(TRU_LIST_ID)
      .then((res) => {
        if (cancelled) return;
        const cols = res?.data?.columns_config || [];
        const rows = (res?.data?.rows || []).map((item) => item.data || {});
        const nameKey = cols.find((col) => col.key === "ten")?.key || "ten";
        const priceKey = cols.find((col) => col.key === "gia")?.key || "gia";
        const uuDaiKey = cols.find((col) => col.key === "gia_uu_dai")?.key || "gia_uu_dai";
        const nextTypes = rows
          .filter(
            (item) => item[nameKey] && Number.isFinite(Number(item[priceKey])),
          )
          .map((item) => ({
            ten: String(item[nameKey]),
            gia: Number(item[priceKey]),
            gia_uu_dai: Number.isFinite(Number(item[uuDaiKey]))
              ? Number(item[uuDaiKey])
              : Number(item[priceKey]),
          }));
        setTruTypes(nextTypes);
        setChotRows((current) =>
          current.map((row) => {
            if (!row.loai_tru || !nextTypes.some((item) => item.ten === row.loai_tru)) return row;
            const type = nextTypes.find((item) => item.ten === row.loai_tru);
            const price = row.mo_hinh === "NQ" ? type.gia_uu_dai : type.gia;
            return { ...row, gia_chot: price, gia_niem_yet: type.gia };
          }),
        );
      })
      .catch((err) => {
        if (!cancelled)
          setError(err?.message || "Không tải được danh mục giá trụ");
      })
      .finally(() => {
        if (!cancelled) setLoadingTypes(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, record?.id, token]);

  if (!open || !record) return null;

  const groupedRows = splitByModel
    ? [
      { model: 'NQ', label: 'Trụ chốt Nhượng quyền (NQ)' },
      { model: 'LK', label: 'Trụ chốt Liên kết (LK)' },
      ...(chotRows.some(row => !['NQ', 'LK'].includes(row.mo_hinh))
        ? [{ model: 'invalid', label: 'Dữ liệu cũ cần phân loại' }] : [])
    ]
    : [{ model: null, label: '' }];

  const updateRow = (index, patch) => {
    setChotRows((current) =>
      current.map((row, rowIndex) => {
        if (rowIndex !== index) return row;
        const next = { ...row, ...patch };
        const typeChanged = Object.prototype.hasOwnProperty.call(patch, "loai_tru");
        const modelChanged = Object.prototype.hasOwnProperty.call(patch, "mo_hinh");
        if (typeChanged || modelChanged) {
          const loaiTru = typeChanged ? patch.loai_tru : row.loai_tru;
          const moHinh = modelChanged ? patch.mo_hinh : row.mo_hinh;
          const info = pricesByName.get(String(loaiTru));
          if (info) {
            next.gia_chot = moHinh === "NQ" ? info.gia_uu_dai : info.gia;
            next.gia_niem_yet = info.gia;
          } else if (typeChanged) {
            next.gia_chot = pricesByName.get(String(patch.loai_tru)) ?? "";
            next.gia_niem_yet = "";
          }
        }
        return next;
      }),
    );
  };

  const validate = () => {
    if (uploading) return "Vui lòng đợi tải file gốc lên hoàn tất";
    if (files.length > 10) return "Chỉ được chọn tối đa 10 tài liệu BCĐX";
    if (!onSelectPoles && (!files || files.length === 0))
      return "Vui lòng tải lên file tờ trình BCĐX";
    if (
      onUpload &&
      expectedOnDate.trim() &&
      !parseExpectedOnDate(expectedOnDate)
    ) {
      return "Ngày dự kiến ON phải đúng định dạng dd-mm-yyyy và là ngày hợp lệ";
    }
    if (
      !onSelectPoles && [RE_CREATING_STATUS, UPDATING_STATUS].includes(record.status) &&
      !files.some(
        (file) => file.id && !existingFileIds.includes(Number(file.id)),
      )
    ) {
      return "Vui lòng tải lên file BCĐX mới theo yêu cầu cập nhật";
    }
    if (chotRows.length === 0)
      return "Vui lòng nhập ít nhất một dòng số lượng trụ chốt";
    for (let index = 0; index < chotRows.length; index += 1) {
      const row = chotRows[index];
      if (row.mo_hinh === "NQ_LK")
        return `Dòng ${index + 1}: vui lòng sửa hoặc tách NQ_LK thành các dòng LK/NQ`;
      if (!row.mo_hinh)
        return `Dòng ${index + 1}: vui lòng chọn mô hình liên kết`;
      if (!MODEL_OPTIONS.some(option => option.value === row.mo_hinh))
        return `Dòng ${index + 1}: mô hình không hợp lệ, chỉ chọn TDT, LK hoặc NQ`;
      if (
        !Number.isInteger(Number(row.so_luong)) ||
        Number(row.so_luong) <= 0
      ) {
        return `Dòng ${index + 1}: số lượng phải là số nguyên lớn hơn 0`;
      }
      if (!row.loai_tru) return `Dòng ${index + 1}: vui lòng chọn loại trụ`;
      if (!Number.isFinite(pricesByName.get(String(row.loai_tru))?.gia)) {
        return `Dòng ${index + 1}: loại trụ chưa có giá hiện tại`;
      }
    }
    return "";
  };

  const submit = async () => {
    const validationMessage = validate();
    setError(validationMessage);
    if (validationMessage) return;

    if (onSelectPoles) {
      onSelectPoles(chotRows.map((row) => ({
        mo_hinh: row.mo_hinh,
        so_luong: Number(row.so_luong),
        loai_tru: row.loai_tru,
        ghi_chu: String(row.ghi_chu || "").trim(),
      })));
      return;
    }

    setSaving(true);
    try {
      const payload = {
        files,
        chot_so_luong_tru: chotRows.map((row) => ({
          mo_hinh: row.mo_hinh,
          so_luong: Number(row.so_luong),
          loai_tru: row.loai_tru,
          gia_chot: Number(row.gia_chot),
          ghi_chu: String(row.ghi_chu || "").trim(),
          gia_niem_yet: row.gia_niem_yet ?? "",
          gia_uu_dai: row.gia_uu_dai ?? "",
        })),
        ...(onUpload
          ? { ngay_du_kien_on: parseExpectedOnDate(expectedOnDate) }
          : {}),
      };
      const res = onUpload
        ? await onUpload(payload)
        : await proposalReportService.upload(record.id, payload, token);
      ensureDocumentResponse(res);
      onSaved && onSaved(res?.data);
    } catch (err) {
      setError(err?.message || "Không tải lên được tờ trình BCĐX");
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog className="modal modal-open" style={{ zIndex: 60 }}>
      <div className="modal-box max-w-5xl">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div>
            <h3 className="font-bold text-lg">{onSelectPoles ? "Nhập số lượng trụ chốt" : "Cập nhật tờ trình BCĐX"}</h3>
            <p className="text-sm text-base-content/70">Mã đề xuất: {code}</p>
            <p className="text-sm text-base-content/70">
              Pháp nhân: {legalName}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-circle"
            onClick={onClose}
            title="Đóng"
            disabled={saving || uploading}
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4">
          {!onSelectPoles && <section>
            <label className="label py-1">
              <span className="label-text font-semibold">
                File tờ trình BCĐX *
              </span>
            </label>
            <FileUpload
              value={files}
              onChange={(value) =>
                setFiles(Array.isArray(value) ? value : value ? [value] : [])
              }
              entityId={record.id}
              entityType="station_proposals"
              multiple
              accept={FILE_ACCEPT}
              validateFile={isAllowedReportFile}
              disabled={saving}
              onUploadingChange={setUploading}
              fileConfig={{ maxSize: 20 }}
            />
            <div className="mt-2 space-y-2">
              <p className="text-xs text-base-content/60">Tối đa 10 tài liệu PDF hoặc Word. Sau khi gửi duyệt, Word tự chuyển PDF trong nền; không cần chờ chuyển đổi. Nếu lỗi, có thể chuyển lại tại bước Duyệt BCĐX. Luôn giữ bản gốc.</p>
            </div>
          </section>}

          <section className="space-y-2">
            <div>
              <h4 className="font-semibold">Số lượng trụ chốt *</h4>
              <p className="text-xs text-base-content/60">
                Số lượng và loại trụ mặc định lấy từ đề xuất; có thể chỉnh sửa.
                Giá chốt lấy từ danh mục hiện tại.
                Giá niêm yết chỉ để hiển thị và gán vào BCĐX, không dùng tính thành tiền.
              </p>
            </div>

            {onUpload && (
              <div className="form-control max-w-sm">
                <label
                  className="label py-1"
                  htmlFor="proposal-expected-on-date"
                >
                  <span className="label-text font-semibold">
                    Ngày dự kiến ON
                  </span>
                </label>
                <input
                  id="proposal-expected-on-date"
                  type="text"
                  inputMode="numeric"
                  maxLength={10}
                  placeholder="dd-mm-yyyy"
                  className="input input-bordered input-sm"
                  value={expectedOnDate}
                  onChange={(event) => setExpectedOnDate(event.target.value)}
                  disabled={saving}
                />
                <span className="label py-1">
                  <span className="label-text-alt">
                    Không bắt buộc · định dạng dd-mm-yyyy
                  </span>
                </span>
              </div>
            )}

            {loadingTypes ? (
              <div className="flex justify-center py-4">
                <span className="loading loading-spinner loading-sm" />
              </div>
            ) : groupedRows.map((group) => {
              const rows = chotRows.map((row, index) => ({ row, index })).filter(({ row }) =>
                group.model === null || (group.model === 'invalid'
                  ? !['NQ', 'LK'].includes(row.mo_hinh) : row.mo_hinh === group.model));
              const groupTotal = rows.reduce((sum, { row }) => {
                const info = pricesByName.get(String(row.loai_tru));
                const price = info && (row.mo_hinh === 'NQ' ? info.gia_uu_dai : info.gia);
                return sum + (Number.isFinite(price) ? Number(row.so_luong) * price : 0);
              }, 0);
              const groupComplete = rows.length > 0 && rows.every(({ row }) =>
                ['NQ', 'LK', 'TDT'].includes(row.mo_hinh) && Number.isInteger(Number(row.so_luong))
                && Number(row.so_luong) > 0 && Number.isFinite(pricesByName.get(String(row.loai_tru))?.gia));
              const showModel = !splitByModel || group.model === 'invalid';
              return (
              <div key={group.model || 'all'} className="space-y-2">
                {splitByModel && <h5 className="font-semibold">{group.label}</h5>}
                <div className="overflow-x-auto border rounded-lg">
                <table className="table table-sm">
                  <thead>
                    <tr>
                      <th>STT</th>
                      {showModel && <th>Mô hình đầu tư *</th>}
                      <th>Số lượng *</th>
                      <th>Loại trụ *</th>
                      <th>Giá niêm yết</th>
                      <th>Giá chốt hiện tại</th>
                      <th>Thành tiền</th>
                      <th>Ghi chú</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ row, index }, groupIndex) => {
                      const info = pricesByName.get(String(row.loai_tru));
                      const price = info ? (row.mo_hinh === "NQ" ? info.gia_uu_dai : info.gia) : undefined;
                      const quantity = Number(row.so_luong);
                      const lineTotal =
                        Number.isInteger(quantity) &&
                        quantity > 0 &&
                        Number.isFinite(price)
                          ? quantity * price
                          : null;
                      return (
                        <tr key={index}>
                          <td>{groupIndex + 1}</td>
                          {showModel && <td>
                            <select
                              className="select select-bordered select-xs min-w-44"
                              value={row.mo_hinh}
                              onChange={(event) =>
                                updateRow(index, {
                                  mo_hinh: event.target.value,
                                })
                              }
                              disabled={saving}
                            >
                              <option value="">Chọn mô hình</option>
                              {row.mo_hinh && (!MODEL_OPTIONS.some(option => option.value === row.mo_hinh)
                                || (splitByModel && row.mo_hinh === 'TDT')) && (
                                <option value={row.mo_hinh} disabled>{row.mo_hinh} — dữ liệu cũ, cần sửa/tách thành LK/NQ</option>
                              )}
                              {MODEL_OPTIONS.filter(option => !splitByModel || option.value !== 'TDT').map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                            {row.mo_hinh === "NQ_LK" && (
                              <div className="text-warning text-xs mt-1">Cần sửa hoặc tách dòng thành LK/NQ trước khi gửi duyệt.</div>
                            )}
                          </td>}
                          <td>
                            <input
                              type="number"
                              min="1"
                              step="1"
                              className="input input-bordered input-xs w-24"
                              value={row.so_luong}
                              onChange={(event) =>
                                updateRow(index, {
                                  so_luong: event.target.value,
                                })
                              }
                              disabled={saving}
                            />
                          </td>
                          <td>
                            <select
                              className="select select-bordered select-xs min-w-44"
                              value={row.loai_tru}
                              onChange={(event) =>
                                updateRow(index, {
                                  loai_tru: event.target.value,
                                })
                              }
                              disabled={saving}
                            >
                              <option value="">Chọn loại trụ</option>
                              {truTypes.map((item) => (
                                <option key={item.ten} value={item.ten}>
                                  {item.ten}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="whitespace-nowrap">
                            {info === undefined ? "—" : formatMoney(info.gia)}
                          </td>
                          <td className="whitespace-nowrap">
                            {price === undefined ? "—" : formatMoney(price)}
                          </td>
                          <td className="whitespace-nowrap font-medium">
                            {lineTotal === null ? "—" : formatMoney(lineTotal)}
                          </td>
                          <td>
                            <input
                              type="text"
                              className="input input-bordered input-xs w-32"
                              value={row.ghi_chu || ""}
                              onChange={(event) =>
                                updateRow(index, { ghi_chu: event.target.value })
                              }
                              disabled={saving}
                              placeholder="Ghi chú"
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs text-error"
                              title="Xóa dòng"
                              onClick={() =>
                                setChotRows((current) =>
                                  current.filter(
                                    (_, rowIndex) => rowIndex !== index,
                                  ),
                                )
                              }
                              disabled={saving || (!splitByModel && chotRows.length <= 1)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th colSpan={showModel ? 7 : 6} className="text-right">
                        {splitByModel ? `Tổng ${group.model === 'invalid' ? 'chưa phân loại' : group.model}` : 'Tổng giá trị chốt'}
                      </th>
                      <th className="whitespace-nowrap">
                        {splitByModel ? (groupComplete ? formatMoney(groupTotal) : "—")
                          : (hasCompleteRows ? formatMoney(totalValue) : "—")}
                      </th>
                      <th></th>
                    </tr>
                  </tfoot>
                </table>
              </div>
            {(group.model !== 'invalid') && <div className="flex justify-end">
              <button
                type="button"
                className="btn btn-outline btn-primary btn-sm gap-1"
                onClick={() =>
                  setChotRows((current) => [...current, { ...emptyRow(), mo_hinh: group.model || '' }])
                }
                disabled={saving || chotRows.length >= 50}
              >
                <Plus size={15} />
                {splitByModel ? `Thêm dòng ${group.model}` : 'Thêm dòng'}
              </button>
            </div>}
              </div>
              );
            })}
          </section>

          {error ? (
            <div className="alert alert-error text-sm py-2">{error}</div>
          ) : null}
        </div>

        <div className="modal-action">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onClose}
            disabled={saving}
          >
            Hủy
          </button>
          <button
            type="button"
            className="btn btn-primary gap-1"
            onClick={submit}
            disabled={saving || uploading || loadingTypes || (!onSelectPoles && !files.length)}
          >
            {!onSelectPoles && <Upload size={16} />}
            {onSelectPoles ? "Áp dụng cho bản xem thử" : "Tải lên và gửi duyệt"}
          </button>
        </div>
      </div>
      <form
        method="dialog"
        className="modal-backdrop"
        onClick={saving || uploading ? undefined : onClose}
      >
        <button type="button">close</button>
      </form>
    </dialog>
  );
};

export default ProposalReportUpdateModal;
