import { useState } from "react";
import { History } from "lucide-react";
import ProposalActivityPopup from "./ProposalActivityPopup";

const ProposalActivityButton = ({ proposalId, context, requestId }) => {
  const [open, setOpen] = useState(false);

  if (!proposalId) return null;

  return (
    <>
      <button
        type="button"
        className="btn btn-outline btn-sm gap-1"
        onClick={() => setOpen(true)}
      >
        <History size={15} /> Xem log
      </button>
      {open && (
        <ProposalActivityPopup
          proposalId={proposalId}
          context={context}
          requestId={requestId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
};

export default ProposalActivityButton;
