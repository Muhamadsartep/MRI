import { ChevronDown, ChevronUp, ExternalLink, FileText, History } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "../../components/Badges";
import { ReportBody } from "../../components/ReportBody";
import { formatDateTime, splitDoctorName } from "../../lib/format";
import type { CaseRecord } from "../../types/case";

interface PriorStudiesPanelProps {
  priors: CaseRecord[];
  error?: string | null;
  onRetry?: () => void;
}

/**
 * "Prior Studies" for the open patient: previous scans with a quick report preview and a link that opens the
 * prior study in OHIF in its own tab, so the current viewer and the draft report are left untouched.
 */
export function PriorStudiesPanel({ priors, error, onRetry }: PriorStudiesPanelProps) {
  const [open, setOpen] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  if (error && priors.length === 0) {
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-xs text-amber-400">
        <span>Could not check prior studies ({error}).</span>
        {onRetry && (
          <button type="button" onClick={onRetry} className="underline hover:text-amber-300">
            Retry
          </button>
        )}
      </p>
    );
  }
  if (priors.length === 0) return null;

  const reported = priors.filter((p) => p.reportText).length;
  const label = `${priors.length} Prior ${priors.length === 1 ? "Study" : "Studies"}`;

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="Previous studies of this patient"
        className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/25"
      >
        <History size={13} />
        {label}
        <span className="font-normal text-amber-300/70">· {reported} reported</span>
        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>

      {open && (
        <ul className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-0.5" aria-label="Prior studies">
          {priors.map((p) => {
            const previewing = previewId === p.id;
            return (
              <li key={p.id} className="rounded-lg border border-slate-800 bg-slate-900">
                <div className="flex items-start justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-300">
                      {p.modality}
                      <span className="font-normal text-slate-400"> · {p.bodyPart}</span>
                    </p>
                    <p className="truncate text-xs text-slate-400">{p.studyDescription ?? "No study description"}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {formatDateTime(p.createdAt)}
                      {p.doctorName && ` · ${splitDoctorName(p.doctorName).name}`}
                    </p>
                  </div>
                  <StatusBadge status={p.status} />
                </div>

                {previewing && (
                  <div className="min-w-0 border-t border-slate-800 px-3 py-2">
                    {p.reportText ? (
                      <ReportBody text={p.reportText} tone="dark" className="max-h-48 overflow-y-auto text-sm leading-relaxed" />
                    ) : (
                      <p className="text-sm text-slate-500 italic">No report.</p>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2 border-t border-slate-800 px-3 py-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewId(previewing ? null : p.id)}
                    aria-expanded={previewing}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800"
                  >
                    <FileText size={13} />
                    {previewing ? "Hide report" : "Preview report"}
                  </button>
                  {p.ohifUrl ? (
                    <a
                      href={p.ohifUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2 py-1 text-xs font-medium text-slate-300 hover:bg-slate-800"
                    >
                      <ExternalLink size={13} />
                      Open in OHIF
                    </a>
                  ) : (
                    <span className="ml-auto text-xs text-slate-600">No images linked</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
