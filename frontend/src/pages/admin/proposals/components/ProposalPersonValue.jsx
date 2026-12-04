import UserChip from "../../../../components/dynamic/UserChip";

const ProposalPersonValue = ({ value, access, fallbackLabel }) => {
  let parsed = value;
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      parsed = JSON.parse(value);
    } catch {
      return <span>—</span>;
    }
  }
  const rawId = parsed && typeof parsed === "object"
    ? (parsed.id ?? parsed.user_id ?? parsed.value) : parsed;
  const id = Number(rawId);
  const label = parsed && typeof parsed === "object"
    ? parsed.label || parsed.full_name || parsed.name || fallbackLabel
    : fallbackLabel;
  if (!Number.isSafeInteger(id) || id <= 0) {
    const text = label || (typeof parsed === "string" ? parsed : "");
    return <span>{typeof text === "string" && text.trim() ? text : "—"}</span>;
  }
  return <UserChip value={{ id, label: label || `User #${id}` }} allowView={access?.[id] === true} />;
};

export default ProposalPersonValue;
