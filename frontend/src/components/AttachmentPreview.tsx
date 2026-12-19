import { ExternalLink, Maximize, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/api";
import { fetchAttachmentFile, type CaseAttachment } from "../lib/attachments";
import { BlockSkeleton } from "./Loading";

const buttonClass =
  "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800";

type PreviewState = { status: "loading" } | { status: "ready"; url: string } | { status: "error"; message: string };

export function AttachmentPreview({ attachment, onClose }: { attachment: CaseAttachment; onClose: () => void }) {
  const [preview, setPreview] = useState<PreviewState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [enlarged, setEnlarged] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void fetchAttachmentFile(attachment, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPreview({ status: "ready", url });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setPreview({ status: "error", message: getErrorMessage(error) });
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attachment, attempt]);

  const pdf = attachment.mimeType === "application/pdf";
  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-slate-200 dark:border-slate-800">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-2 py-1.5 dark:border-slate-800">
        <p className="min-w-0 flex-1 truncate text-sm font-medium" title={attachment.originalName}>
          {attachment.originalName}
        </p>
        {preview.status === "ready" && (pdf ? (
          <a href={preview.url} target="_blank" rel="noopener noreferrer" className={buttonClass}>
            <ExternalLink size={14} /> Open PDF
          </a>
        ) : (
          <button type="button" className={buttonClass} onClick={() => setEnlarged(true)}>
            <Maximize size={14} /> Enlarge
          </button>
        ))}
        <button type="button" aria-label="Close attachment preview" className={buttonClass} onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      {preview.status === "loading" && <BlockSkeleton label="Loading preview…" className="p-3" />}
      {preview.status === "error" && (
        <div className="space-y-2 p-3">
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">Could not preview file. {preview.message}</p>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              setPreview({ status: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Retry preview
          </button>
        </div>
      )}
      {preview.status === "ready" && (pdf ? (
        <iframe
          src={preview.url}
          title={`PDF preview: ${attachment.originalName}`}
          className="block h-[min(60dvh,38rem)] min-h-56 w-full border-0"
        />
      ) : (
        <div className="flex justify-center bg-slate-100 dark:bg-slate-950">
          <img
            src={preview.url}
            alt={attachment.originalName}
            className="max-h-[min(60dvh,38rem)] max-w-full object-contain"
            onError={() => {
              URL.revokeObjectURL(preview.url);
              setEnlarged(false);
              setPreview({ status: "error", message: "The image could not be decoded." });
            }}
          />
          {enlarged && (
            <ImageLightbox src={preview.url} name={attachment.originalName} onClose={() => setEnlarged(false)} />
          )}
        </div>
      ))}
    </div>
  );
}

function ImageLightbox({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(100);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-label={`Image preview: ${name}`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        // Keep Escape (and workspace keyboard shortcuts) out of the parent study dialog/workspace.
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      className="m-auto h-[90dvh] w-[96vw] max-w-6xl overflow-hidden rounded-lg border border-slate-700 bg-slate-950 text-slate-200 backdrop:bg-black/80"
    >
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 p-2 dark">
          <p className="min-w-0 flex-1 truncate text-sm" title={name}>{name}</p>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={zoom === 100}
            className={buttonClass}
            onClick={() => setZoom((n) => Math.max(n - 50, 100))}
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            title="Reset zoom"
            aria-label={`Reset zoom, currently ${zoom}%`}
            className={buttonClass}
            onClick={() => setZoom(100)}
          >
            {zoom}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={zoom === 300}
            className={buttonClass}
            onClick={() => setZoom((n) => Math.min(n + 50, 300))}
          >
            <ZoomIn size={15} />
          </button>
          <button type="button" autoFocus aria-label="Close enlarged image" className={buttonClass} onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-black">
          <img src={src} alt={name} style={{ width: `${zoom}%`, height: `${zoom}%` }} className="block max-w-none object-contain" />
        </div>
      </div>
    </dialog>
  );
}
