import { useMemo } from "react";
import { FileText } from "lucide-react";
import ProposalTableFieldValue from "../../../../components/admin/ProposalTableFieldValue";
import ProposalPersonValue from "./ProposalPersonValue";
import { getFieldValue, getLegalDocFiles, getProposalFieldLabel, isProposalFieldForModel } from "../../../../utils/proposalGrading";
import { PROPOSAL_PROCESS_FIELD_KEYS } from "../../../../utils/proposalProgress";

const hasValue = (value) => {
  if (value === null || value === undefined || value === "") return false;
  return !Array.isArray(value) || value.length > 0;
};

const FieldValue = ({ record, field, onViewFile, userDetailAccess }) => {
  const value = getFieldValue(record, field.key);
  if (field.type === "user" || field.key === "user_id") {
    return <ProposalPersonValue value={value} fallbackLabel={field.key === "user_id" ? record.user_name : undefined} access={userDetailAccess} />;
  }
  if (field.type === "file") {
    const files = getLegalDocFiles(record, field.key);
    if (files.length === 0) return <span className="text-base-content/50">—</span>;
    return (
      <div className="flex flex-col gap-1">
        {files.map((file, index) => (
          <button
            key={`${file.id || file.name}-${index}`}
            type="button"
            className="link link-primary inline-flex items-center gap-1 text-left"
            onClick={() => onViewFile(file)}
          >
            <FileText size={14} /> {file.name || `Tệp #${file.id}`}
          </button>
        ))}
      </div>
    );
  }
  if (field.type === "table") {
    return <ProposalTableFieldValue record={record} field={field} />;
  }
  let output;
  if (value === null || value === undefined || value === "") output = "—";
  else if (typeof value === "boolean") output = value ? "Có" : "Không";
  else if (typeof value === "object") output = value.label || value.name || value.full_name || value.value || JSON.stringify(value, null, 2);
  else output = String(value);
  return typeof value === "object" && value !== null ? (
    <pre className="whitespace-pre-wrap break-words text-sm">{output}</pre>
  ) : (
    <span className="whitespace-pre-wrap break-words">{output}</span>
  );
};

const ProposalEnteredFields = ({ record, fieldDefinitions, onViewFile, userDetailAccess }) => {
  const fields = useMemo(
    () => (fieldDefinitions || [])
      .filter(field => field.status !== "inactive" && hasValue(getFieldValue(record, field.key))
        && !PROPOSAL_PROCESS_FIELD_KEYS.includes(field.key)
        && isProposalFieldForModel(field.key, record))
      .sort((a, b) => (a.order_index || 0) - (b.order_index || 0)),
    [fieldDefinitions, record],
  );

  return (
    <section className="card border border-base-300 bg-base-100">
      <div className="card-body p-4">
        <h2 className="card-title text-base">Thông tin đã nhập khi tạo đề xuất</h2>
        {fields.length === 0 ? (
          <p className="text-sm text-base-content/60">Không có dữ liệu đầu vào để hiển thị.</p>
        ) : (
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {fields.map(field => (
              <div key={field.key} className="min-w-0 border-b border-base-200 pb-3">
                <p className="text-xs font-semibold text-base-content/60 mb-1">{getProposalFieldLabel(field)}</p>
                <FieldValue record={record} field={field} onViewFile={onViewFile} userDetailAccess={userDetailAccess} />
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};

export default ProposalEnteredFields;
