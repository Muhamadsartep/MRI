import { ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { deleteSignature, getErrorMessage, MAX_SIGNATURE_BYTES, uploadSignature, type SignatureResult } from "../lib/api";
import { useConfirm } from "./ConfirmDialog";
import { ButtonSpinner } from "./Loading";

interface SignatureFieldProps {
  userId: string;
  /** Current image URL (cache-busted by the server), or null. */
  signatureUrl: string | null;
  /** Called with the server's answer after a successful upload or removal. */
  onChanged: (result: SignatureResult) => void;
}

const ACCEPT = "image/png,image/jpeg";

/**
 * Signature / stamp uploader (PNG or JPG, max 2 MB). Changes are saved immediately, independent of any form around
 * it. The preview sits on white because the image is printed on white paper.
 */
export function SignatureField({ userId, signatureUrl, onChanged }: SignatureFieldProps) {
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.type !== "image/png" && file.type !== "image/jpeg") {
      setError("Choose a PNG or JPG image.");
      return;
    }
    if (file.size > MAX_SIGNATURE_BYTES) {
      setError(`The image is ${(file.size / 1048576).toFixed(1)} MB; the limit is 2 MB.`);
      return;
    }
    setBusy(true);
    try {
      onChanged(await uploadSignature(userId, file));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    const ok = await confirm({
      title: "Remove signature?",
      message: "Reports will fall back to the typed name until a new signature or stamp is uploaded.",
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      onChanged(await deleteSignature(userId));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex items-stretch gap-3">
        <div className="flex h-20 w-40 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-300 bg-white p-1.5 dark:border-slate-700">
          {signatureUrl ? (
            <img src={signatureUrl} alt="Current signature or stamp" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="px-2 text-center text-[11px] text-slate-400">No signature uploaded</span>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
          <input
            ref={input}
            type="file"
            accept={ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-label="Signature or stamp image"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            {busy ? <ButtonSpinner /> : <ImagePlus size={14} />}
            {signatureUrl ? "Replace image" : "Upload image"}
          </button>
          {signatureUrl && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void remove()}
              className="inline-flex items-center justify-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-500/10"
            >
              <Trash2 size={14} />
              Remove
            </button>
          )}
        </div>
      </div>
      <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
        PNG or JPG, up to 2 MB. A transparent PNG scanned at about 600 px wide prints best.
      </p>
      {error && (
        <p role="alert" className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
