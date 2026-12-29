import { useAuth, useCurrentUser } from "../../auth/AuthContext";
import { Modal } from "../../components/Modal";
import { SignatureField } from "../../components/SignatureField";
import { useToast } from "../../components/Toast";
import { splitDoctorName } from "../../lib/format";

/** A radiologist's own signature / stamp. Saved immediately; used on every report they sign from now on. */
export function MySignatureModal({ onClose }: { onClose: () => void }) {
  const user = useCurrentUser();
  const { refreshUser, updateSignatureUrl } = useAuth();
  const toast = useToast();
  const { name, title } = splitDoctorName(user.fullName);
  const medicalTitle = user.medicalTitle?.trim() || title;

  return (
    <Modal
      title="My signature"
      onClose={onClose}
      widthClass="max-w-md"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          Done
        </button>
      }
    >
      <div className="space-y-4">
        <div className="rounded-md bg-slate-50 px-3 py-2 dark:bg-slate-950">
          <p className="text-sm font-semibold">{name}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {medicalTitle || "No medical title set. An administrator can add it under Users."}
          </p>
        </div>
        <div>
          <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Signature &amp; stamp</span>
          <SignatureField
            userId={user.id}
            signatureUrl={user.signatureUrl}
            onChanged={(r) => {
              updateSignatureUrl(r.signatureUrl);
              toast.success(r.signatureUrl ? "Signature saved" : "Signature removed");
              void refreshUser();
            }}
          />
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          The image is printed above your name on the A4 report and shown on the public QR verification page for the
          reports you finalize.
        </p>
      </div>
    </Modal>
  );
}
