import { Lock, Paperclip } from "lucide-react";
import type { CaseSource, CaseStatus, PaymentStatus, Urgency } from "../types/case";

type Tone = "red" | "amber" | "emerald" | "sky" | "slate" | "violet";

const DOT: Record<Tone, string> = {
  red: "bg-red-500",
  amber: "bg-amber-500",
  emerald: "bg-emerald-500",
  sky: "bg-sky-500",
  slate: "bg-slate-400 dark:bg-slate-500",
  violet: "bg-violet-500",
};

/** A small coloured status dot. Colour is never the only cue: it always sits next to its text label. */
export function StatusDot({ tone, pulse = false }: { tone: Tone; pulse?: boolean }) {
  return (
    <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
      {pulse && (
        <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 motion-reduce:animate-none ${DOT[tone]}`} />
      )}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${DOT[tone]}`} />
    </span>
  );
}

const label = "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap";

export function UrgencyBadge({ urgency, pulse = false }: { urgency: Urgency; pulse?: boolean }) {
  if (urgency === "STAT") {
    return (
      <span className={`${label} font-semibold text-red-600 dark:text-red-400`}>
        <StatusDot tone="red" pulse={pulse} />
        STAT
      </span>
    );
  }
  return (
    <span className={`${label} text-slate-500 dark:text-slate-400`}>
      <StatusDot tone="slate" />
      Routine
    </span>
  );
}

/**
 * Report state. Pending = waiting for the radiologist. Finalized = signed and locked (addenda only).
 * Printed = finalized and the paper copy has been issued.
 */
export function StatusBadge({ status }: { status: CaseStatus }) {
  if (status === "PENDING") {
    return (
      <span className={`${label} text-amber-700 dark:text-amber-400`}>
        <StatusDot tone="amber" />
        Pending
      </span>
    );
  }
  return (
    <span
      title={status === "PRINTED" ? "Finalized and printed" : "Signed and locked. Changes go in as an addendum."}
      className={`${label} text-emerald-700 dark:text-emerald-400`}
    >
      <StatusDot tone="emerald" />
      Finalized
      {status === "PRINTED" && <span className="font-normal text-slate-500 dark:text-slate-400">· printed</span>}
      <Lock size={11} className="text-slate-400 dark:text-slate-500" aria-hidden />
    </span>
  );
}

const PAYMENT: Record<PaymentStatus, { tone: Tone; text: string; cls: string }> = {
  PAID: { tone: "emerald", text: "Paid", cls: "text-slate-700 dark:text-slate-300" },
  PARTIAL: { tone: "amber", text: "Partial", cls: "text-amber-700 dark:text-amber-400" },
  UNPAID: { tone: "red", text: "Unpaid", cls: "text-red-600 dark:text-red-400" },
};

export function PaymentBadge({ status, title }: { status: PaymentStatus; title?: string }) {
  const p = PAYMENT[status];
  return (
    <span title={title} className={`${label} ${p.cls}`}>
      <StatusDot tone={p.tone} />
      {p.text}
    </span>
  );
}

/** Where the study came from: pushed by the scanner (DICOM PUSH) or uploaded by staff (ZIP). */
export function SourceBadge({ source }: { source: CaseSource }) {
  const push = source === "DICOM_PUSH";
  return (
    <span
      title={push ? "Received automatically from the scanner" : "Uploaded by staff as a ZIP archive"}
      className="num inline-block rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] leading-3.5 font-medium whitespace-nowrap text-slate-600 dark:bg-slate-800 dark:text-slate-400"
    >
      {push ? "DICOM PUSH" : "ZIP"}
    </span>
  );
}

export function AttachmentBadge({ count = 0 }: { count?: number }) {
  if (count < 1) return null;
  const title = `${count} ${count === 1 ? "attachment" : "attachments"}`;
  return (
    <span
      role="img"
      aria-label={title}
      title={title}
      className="ms-1.5 inline-flex items-center gap-0.5 align-middle text-slate-500 dark:text-slate-400"
    >
      <Paperclip size={13} aria-hidden="true" />
      <span className="num text-[11px]" aria-hidden="true">{count}</span>
    </span>
  );
}
