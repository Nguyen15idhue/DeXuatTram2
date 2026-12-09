import { forwardRef, useState } from 'react';
import { useAuth } from '../../features/identity/AuthContext';
import {
  formatSignedTime,
  getSignerBoxMinHeightRatio,
  normalizeSignerBox
} from '../../utils/proposalSignature';
import { PenSquare } from 'lucide-react';
import ProposalDocumentPages from './ProposalDocumentPages';
import signerTextLayout from '../../utils/signatureTextLayout.json';
import SignerDetailsText from './SignerDetailsText';
import AuthenticatedImage from '../common/AuthenticatedImage';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';
const IMAGE_TEXT_GAP_PT = 11;
const FOOTER_PX = signerTextLayout.lineHeightPt * 2 * 4 / 3;
const IMAGE_BOTTOM_PX = FOOTER_PX + IMAGE_TEXT_GAP_PT * 4 / 3;

const SignedImage = ({ src, name }) => {
  const [failedSource, setFailedSource] = useState(null);
  if (failedSource === src) {
    return <span role="alert" className="text-center text-[10px] text-error">Không tải được ảnh chữ ký đã ký</span>;
  }
  return <AuthenticatedImage src={src} alt={`Chữ ký ${name}`} className="max-h-full max-w-[88%] object-contain"
    onError={() => setFailedSource(src)} />;
};

const SignatureOverlay = ({
  signer: sourceSigner,
  minBoxHeightRatio,
  proposalId,
  token,
  canSign,
  onSign,
  signing
}) => {
  const signer = normalizeSignerBox(sourceSigner, minBoxHeightRatio);
  return (
    <div
      data-signer-overlay=""
      data-signer-overlay-id={signer.id}
      className={`absolute z-10 overflow-hidden border-2 bg-white/90 text-left ${signer.status === 'SIGNED' ? 'border-success' : 'border-dashed border-primary'}`}
      style={{
        left: `${Number(signer.pos_x) * 100}%`,
        top: `${signer.pos_y * 100}%`,
        width: `${Number(signer.box_width) * 100}%`,
        height: `${signer.box_height * 100}%`,
        pointerEvents: 'none',
        boxSizing: 'border-box'
      }}
    >
      <div
        className="absolute inset-x-0 flex items-center justify-center overflow-hidden"
        style={{
          top: 0,
          bottom: `${IMAGE_BOTTOM_PX}px`,
          paddingLeft: `${signerTextLayout.leftPaddingPx}px`,
          paddingRight: `${signerTextLayout.rightPaddingPx}px`
        }}
      >
        {signer.status === 'SIGNED' && signer.signature_id ? (
          <SignedImage
            src={`${API_URL}/admin/proposal-signatures/${proposalId}/signature-image/${signer.id}`}
            name={signer.full_name}
          />
        ) : (
          <div className="w-full text-center text-[10px] text-base-content/50">
            {signer.status === 'SIGNED' ? 'SUPER_ADMIN đã xác nhận hoàn tất ký' : 'Chờ chữ ký'}
          </div>
        )}
      </div>
      <div
        className="absolute inset-x-0 bottom-0 overflow-hidden"
        style={{
          height: `${signerTextLayout.lineHeightPt * 2 * 4 / 3}px`,
          padding: `0 ${signerTextLayout.rightPaddingPx}px 0 ${signerTextLayout.leftPaddingPx}px`
        }}
      >
        {signer.status === 'SIGNED' && !signer.signature_id ? (
          <div className="text-[10px] text-base-content/70">{signer.full_name} · Xác nhận thay, không chèn chữ ký</div>
        ) : <SignerDetailsText
          signer={signer}
          timeText={signer.status === 'SIGNED' ? formatSignedTime(signer.signed_at) : 'Chờ ký'}
        />}
      </div>
      {canSign && (
        <button
          type="button"
          className="btn btn-sm btn-success pointer-events-auto absolute right-1 top-1 z-20 gap-1"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onSign(signer);
          }}
          disabled={signing}
        >
          <PenSquare size={12} />
          Ký ngay
        </button>
      )}
    </div>
  );
};

const InitialSignatureOverlay = ({ initial, box, proposalId, token, canSign, onSign, signing }) => (
  <div
    data-signer-overlay=""
    data-signer-overlay-id={`initial-${initial.id}-${box.id}`}
    className={`absolute z-10 flex items-center justify-center overflow-hidden border-2 bg-white/90 ${initial.status === 'SIGNED' ? 'border-success' : 'border-dashed border-secondary'}`}
    style={{
      left: `${Number(box.pos_x) * 100}%`,
      top: `${Number(box.pos_y) * 100}%`,
      width: `${Number(box.box_width) * 100}%`,
      height: `${Number(box.box_height) * 100}%`,
      pointerEvents: 'none',
      boxSizing: 'border-box'
    }}
  >
    {initial.status === 'SIGNED' ? (
      <AuthenticatedImage
        src={`${API_URL}/admin/proposal-signatures/${proposalId}/initial-signature-image/${initial.id}`}
        alt="Ảnh chữ ký nháy"
        className="max-h-full max-w-full object-contain"
      />
    ) : (
      <span className="text-center text-[9px] text-base-content/60">Chờ ký nháy · {initial.full_name}</span>
    )}
    {canSign && (
      <button
        type="button"
        className="btn btn-xs btn-secondary pointer-events-auto absolute right-0 top-0 z-20"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onSign(initial);
        }}
        disabled={signing}
      >
        Ký nháy
      </button>
    )}
  </div>
);

const ProposalSigningDocument = forwardRef(({
  file,
  proposalId,
  myConfig,
  signers,
  initialSignatures = [],
  myInitialConfig,
  canSign,
  canSignInitial,
  onSign,
  onSignInitials,
  signing
}, ref) => {
  const { token } = useAuth();
  const minBoxHeightRatio = getSignerBoxMinHeightRatio(file);

  const renderPageOverlay = (pageNumber) => <>
    {signers
      .filter((signer) => Number(signer.page) === pageNumber)
      .map((signer) => (
      <SignatureOverlay
        key={signer.id}
        signer={signer}
        minBoxHeightRatio={minBoxHeightRatio}
        proposalId={proposalId}
        token={token}
        canSign={canSign && Number(signer.user_id) === Number(myConfig?.user_id) && signer.status === 'PENDING'}
        onSign={onSign}
        signing={signing}
      />
      ))}
    {initialSignatures.flatMap((initial) => initial.positions
      .filter((box) => Number(box.page) === pageNumber)
      .map((box) => (
        <InitialSignatureOverlay
          key={`initial-${initial.id}-${box.id}`}
          initial={initial}
          box={box}
          proposalId={proposalId}
          token={token}
          canSign={canSignInitial && Number(initial.user_id) === Number(myInitialConfig?.user_id)
            && initial.status === 'PENDING'}
          onSign={onSignInitials}
          signing={signing}
        />
      )))}
  </>;

  return (
    <ProposalDocumentPages
      ref={ref}
      file={file}
      renderPageOverlay={renderPageOverlay}
    />
  );
});

ProposalSigningDocument.displayName = 'ProposalSigningDocument';

export default ProposalSigningDocument;
