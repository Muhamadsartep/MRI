import { RotateCcw, X } from "lucide-react";
import { StatusDot } from "../../components/Badges";
import { ButtonSpinner } from "../../components/Loading";
import type { UploadJob } from "../../hooks/useUploadQueue";

const label = "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap";

/** Status for an in-flight upload row. */
export function UploadStatusBadge({ job }: { job: UploadJob }) {
  if (job.state === "error") {
    return (
      <span className={`${label} text-red-600 dark:text-red-400`}>
        <StatusDot tone="red" />
        Failed
      </span>
    );
  }
  return (
    <span className={`${label} text-sky-700 dark:text-sky-400`}>
      <StatusDot tone="sky" />
      Uploading
    </span>
  );
}

/** Shown for cases that are fully stored and indexed. */
export function ReadyBadge() {
  return (
    <span className={`${label} text-slate-600 dark:text-slate-400`}>
      <StatusDot tone="emerald" />
      Stored
    </span>
  );
}

interface UploadProgressProps {
  job: UploadJob;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}

/** Compact live progress for one queued / uploading / indexing / failed upload. */
export function UploadProgress({ job, onRetry, onDismiss }: UploadProgressProps) {
  if (job.state === "queued") {
    return <span className={`${label} text-slate-500 dark:text-slate-400`}>Queued</span>;
  }

  if (job.state === "attaching") {
    return <span role="status" className={`${label} text-sky-700 dark:text-sky-400`}>Study saved · attaching files</span>;
  }

  if (job.state === "error") {
    return (
      <div className="flex min-w-0 items-center gap-2" role="alert">
        <span className="max-w-[16rem] truncate text-xs text-red-600 dark:text-red-400" title={job.error ?? undefined}>
          {job.error ?? "Upload failed"}
        </span>
        <button
          type="button"
          onClick={() => onRetry(job.id)}
          className="inline-flex items-center gap-1 rounded border border-slate-300 px-1.5 py-0.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          <RotateCcw size={11} />
          Retry
        </button>
        <button
          type="button"
          onClick={() => onDismiss(job.id)}
          aria-label="Dismiss"
          className="rounded p-0.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <X size={13} />
        </button>
      </div>
    );
  }

  if (job.state === "indexing" || job.progress === null) {
    return (
      <span role="status" aria-live="polite" className={`${label} text-slate-500 dark:text-slate-400`}>
        <ButtonSpinner />
        {job.state === "indexing" ? "Indexing…" : "Uploading…"}
      </span>
    );
  }

  return (
    <div className="flex min-w-[8.5rem] items-center gap-2">
      <div
        className="h-1 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
        role="progressbar"
        aria-label="DICOM upload"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={job.progress}
      >
        <div
          className="h-full origin-left bg-primary motion-safe:transition-transform motion-safe:duration-200"
          style={{ transform: `scaleX(${job.progress / 100})` }}
        />
      </div>
      <span className="num w-16 text-right text-xs text-slate-600 dark:text-slate-400">
        {job.progress}%
      </span>
    </div>
  );
}
