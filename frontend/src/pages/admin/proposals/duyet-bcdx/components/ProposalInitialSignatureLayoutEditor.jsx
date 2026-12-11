import { useCallback, useState } from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import ProposalPreviewSignatureEditor from "../../../../../components/admin/ProposalPreviewSignatureEditor";

const makePosition = () => ({
  id: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
  page: 1,
  pos_x: 0.78,
  pos_y: 0.9,
  box_width: 0.12,
  box_height: 0.045,
});

const ProposalInitialSignatureLayoutEditor = ({
  file,
  layout,
  editable,
  saving,
  error,
  success,
  onChange,
  onSave,
}) => {
  const [pageCount, setPageCount] = useState(0);
  const [selectedUser, setSelectedUser] = useState("");
  const groups = layout?.signers || [];
  const candidates = layout?.candidates || [];
  const totalBoxes = groups.reduce((count, group) => count + group.boxes.length, 0);
  const hasIneligibleSigner = groups.some((group) =>
    !candidates.some((candidate) => Number(candidate.id) === Number(group.user_id)),
  );
  const handlePageCount = useCallback((count) => setPageCount(count), []);
  const updateGroups = useCallback((update) => {
    onChange(update);
  }, [onChange]);

  const addSigner = () => {
    const candidate = candidates.find((item) => String(item.id) === selectedUser);
    if (!candidate || groups.some((group) => Number(group.user_id) === Number(candidate.id))) return;
    updateGroups((current) => [
      ...current,
      {
        user_id: Number(candidate.id),
        full_name: candidate.full_name,
        signer_title: candidate.chuc_vu || candidate.department || null,
        boxes: [makePosition()],
      },
    ]);
    setSelectedUser("");
  };

  const reassignSigner = (currentUserId, nextUserId) => {
    const candidate = candidates.find((item) => Number(item.id) === Number(nextUserId));
    if (!candidate) return;
    updateGroups((current) => current.map((group) =>
      Number(group.user_id) !== Number(currentUserId)
        ? group
        : {
            ...group,
            user_id: Number(candidate.id),
            full_name: candidate.full_name,
            signer_title: candidate.chuc_vu || candidate.department || null,
          },
    ));
  };

  const addPosition = (userId) => {
    if (totalBoxes >= 50) return;
    updateGroups((current) => current.map((group) =>
      Number(group.user_id) !== Number(userId)
        ? group
        : { ...group, boxes: [...group.boxes, makePosition()] },
    ));
  };

  const updatePosition = (userId, positionId, values) => {
    updateGroups((current) => current.map((group) =>
      Number(group.user_id) !== Number(userId)
        ? group
        : {
            ...group,
            boxes: group.boxes.map((box) =>
              box.id === positionId ? { ...box, ...values } : box,
            ),
          },
    ));
  };

  return (
    <div className="space-y-3">
      {editable && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-secondary/30 p-3">
          <label className="flex-1">
            <span className="sr-only">Chọn người ký nháy</span>
            <select
              aria-label="Chọn người ký nháy"
              className="select select-bordered select-sm w-full"
              value={selectedUser}
              onChange={(event) => setSelectedUser(event.target.value)}
              disabled={saving || !pageCount}
            >
              <option value="">-- Chọn người ký nháy --</option>
              {candidates
                .filter((candidate) => !groups.some(
                  (group) => Number(group.user_id) === Number(candidate.id),
                ))
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.full_name}
                    {candidate.chuc_vu ? ` (${candidate.chuc_vu})` : ""}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm gap-1"
            disabled={saving || !selectedUser || !pageCount || groups.length >= 50 || totalBoxes >= 50}
            onClick={addSigner}
          >
            <Plus size={14} /> Thêm người ký nháy
          </button>
        </div>
      )}

      {groups.map((group) => {
        const eligible = candidates.some(
          (candidate) => Number(candidate.id) === Number(group.user_id),
        );
        return (
          <section key={group.user_id} className="space-y-2 rounded border p-3">
            <div className="flex flex-wrap items-center gap-2">
              {editable ? (
                <select
                  aria-label={`Người ký nháy ${group.full_name}`}
                  className="select select-bordered select-sm min-w-56 flex-1"
                  value={group.user_id}
                  disabled={saving}
                  onChange={(event) => reassignSigner(group.user_id, event.target.value)}
                >
                  {!eligible && (
                    <option value={group.user_id} disabled>
                      {group.full_name} (không còn đủ điều kiện)
                    </option>
                  )}
                  {candidates
                    .filter((candidate) => Number(candidate.id) === Number(group.user_id)
                      || !groups.some((other) => Number(other.user_id) === Number(candidate.id)))
                    .map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.full_name}
                        {candidate.chuc_vu ? ` (${candidate.chuc_vu})` : ""}
                      </option>
                    ))}
                </select>
              ) : (
                <span className="flex-1 font-medium">
                  {group.full_name}
                  {!eligible && " · Người ký không còn đủ điều kiện"}
                </span>
              )}
              {editable && (
                <>
                  <span className="text-sm text-base-content/70">{group.boxes.length} vị trí</span>
                  <button
                    type="button"
                    className="btn btn-outline btn-xs"
                    disabled={saving || totalBoxes >= 50}
                    onClick={() => addPosition(group.user_id)}
                  >
                    Thêm vị trí
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs gap-1 text-error"
                    disabled={saving}
                    onClick={() => updateGroups((current) =>
                      current.filter((item) => Number(item.user_id) !== Number(group.user_id)),
                    )}
                  >
                    <Trash2 size={13} /> Xóa người
                  </button>
                </>
              )}
            </div>
            {group.boxes.map((box, index) => (
              <div key={box.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="flex-1">Vị trí {index + 1}</span>
                <label className="flex items-center gap-1">
                  Trang
                  <input
                    aria-label={`Trang ký nháy ${index + 1} của ${group.full_name}`}
                    type="number"
                    min="1"
                    max={pageCount || 1}
                    className="input input-bordered input-xs w-16"
                    value={box.page}
                    disabled={!editable || saving || !pageCount}
                    onChange={(event) => {
                      const page = Math.min(
                        pageCount,
                        Math.max(1, Number.parseInt(event.target.value, 10) || 1),
                      );
                      updatePosition(group.user_id, box.id, { page });
                    }}
                  />
                </label>
                {editable && group.boxes.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs text-error"
                    disabled={saving}
                    aria-label={`Xóa vị trí ký nháy ${index + 1} của ${group.full_name}`}
                    onClick={() => updateGroups((current) => current.map((item) =>
                      Number(item.user_id) !== Number(group.user_id)
                        ? item
                        : { ...item, boxes: item.boxes.filter((position) => position.id !== box.id) },
                    ))}
                  >
                    Xóa vị trí
                  </button>
                )}
              </div>
            ))}
          </section>
        );
      })}

      {!groups.length && (
        <p className="text-sm text-base-content/70">
          Chưa có người hoặc vị trí ký nháy cho tài liệu này.
        </p>
      )}
      {editable && hasIneligibleSigner && (
        <p className="text-sm text-warning">
          Hãy đổi hoặc xóa người ký không còn đủ điều kiện trước khi lưu.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      {success && <p role="status" className="text-sm text-success">{success}</p>}

      <ProposalPreviewSignatureEditor
        url={file.previewUrl}
        signers={[]}
        onChange={() => {}}
        initialSigners={groups}
        onInitialChange={updateGroups}
        onPageCount={handlePageCount}
        disabled={!editable || saving}
      />

      {editable && (
        <div className="flex justify-end">
          <button
            type="button"
            className="btn btn-primary btn-sm gap-1"
            disabled={saving || !layout?.dirty || hasIneligibleSigner}
            onClick={onSave}
          >
            <Save size={14} />
            {saving ? "Đang lưu..." : "Lưu cấu hình ký nháy"}
          </button>
        </div>
      )}
    </div>
  );
};

export default ProposalInitialSignatureLayoutEditor;
