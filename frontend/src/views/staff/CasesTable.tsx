import { Pencil, Printer, Receipt, Trash2 } from "lucide-react";
import { AttachmentBadge, PaymentBadge, SourceBadge, StatusBadge, UrgencyBadge } from "../../components/Badges";
import { rowCls, rowKeyHandler, SortTh, tbodyCls, tdCls, Th, type SortState } from "../../components/DataTable";
import { TableSkeleton } from "../../components/Loading";
import { formatIqd } from "../../components/PricingFields";
import { ReceivedStamp } from "../../components/ReceivedStamp";
import type { UploadJob } from "../../hooks/useUploadQueue";
import type { CaseSortBy } from "../../lib/api";
import { accessionOf, formatAgeGender } from "../../lib/format";
import type { CaseSummary } from "../../types/case";
import { UploadProgress, UploadStatusBadge } from "./UploadProgress";

interface CasesTableProps {
  cases: CaseSummary[];
  /** In-flight uploads. Always shown first, regardless of the date filter. */
  uploads: UploadJob[];
  loading: boolean;
  liveSearch: boolean;
  error: string | null;
  /** True when filters are narrowing the result set. */
  filtered: boolean;
  sort: SortState<CaseSortBy>;
  onSort: (key: CaseSortBy) => void;
  onPrint: (c: CaseSummary) => void;
  onEdit: (c: CaseSummary) => void;
  onReceipt: (c: CaseSummary) => void;
  /** Delete a PENDING case (the parent asks for confirmation). */
  onDelete: (c: CaseSummary) => void;
  /** Radiologist display names by user id, for the Radiologist column. */
  doctorNames: Record<string, string>;
  onRetryUpload: (id: string) => void;
  onDismissUpload: (id: string) => void;
}

const actionBtn =
  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100";

function paymentTitle(c: CaseSummary): string {
  return `Paid ${formatIqd(c.paidAmount)} of ${formatIqd(c.finalPrice)}`;
}

export function CasesTable({
  cases,
  uploads,
  loading,
  liveSearch,
  error,
  filtered,
  sort,
  onSort,
  onPrint,
  onEdit,
  onReceipt,
  onDelete,
  doctorNames,
  onRetryUpload,
  onDismissUpload,
}: CasesTableProps) {
  const empty = cases.length === 0
    ? (error ?? (loading ? null : filtered ? "No studies match these filters." : "No studies."))
    : null;
  const stop = (e: React.MouseEvent) => e.stopPropagation();

  return (
    <div className="overflow-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
      <table aria-busy={loading} className="w-full min-w-[64rem] text-[13px]">
        <thead>
          <tr>
            <Th>Accession / ID</Th>
            <SortTh label="Patient" sortKey="patientName" sort={sort} onSort={onSort} />
            <Th>Study</Th>
            <Th>Radiologist</Th>
            <SortTh label="Priority" sortKey="priority" sort={sort} onSort={onSort} />
            <SortTh label="Report" sortKey="reportStatus" sort={sort} onSort={onSort} />
            <SortTh label="Billing" sortKey="billingStatus" sort={sort} onSort={onSort} />
            <SortTh label="Received" sortKey="receivedAt" sort={sort} onSort={onSort} />
            <Th align="right">Actions</Th>
          </tr>
        </thead>
        <tbody className={tbodyCls}>
          {uploads.map((j) => (
            <tr key={j.id} className="bg-sky-50/50 dark:bg-sky-500/5">
              <td className={`${tdCls} num text-slate-400`}>—</td>
              <td className={tdCls}>
                <div className="font-medium">{j.input.patientName}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">{formatAgeGender({ patientAge: j.input.patientAge ?? null, patientGender: j.input.patientGender ?? null })}</div>
              </td>
              <td className={`${tdCls} whitespace-nowrap`}>
                <span className="font-medium">{j.input.modality}</span>
                <span className="text-slate-500 dark:text-slate-400"> · {j.input.bodyPart}</span>
              </td>
              <td className={`${tdCls} text-xs text-slate-500`}>
                {j.input.assignedDoctorId ? (doctorNames[j.input.assignedDoctorId] ?? "—") : "Unassigned"}
              </td>
              <td className={tdCls}>
                <UrgencyBadge urgency={j.input.urgency} pulse={j.input.urgency === "STAT" && j.state !== "error"} />
              </td>
              <td className={tdCls}>
                <UploadStatusBadge job={j} />
              </td>
              <td className={tdCls} colSpan={2}>
                <UploadProgress job={j} onRetry={onRetryUpload} onDismiss={onDismissUpload} />
              </td>
              <td className={`${tdCls} text-end text-slate-400`}>—</td>
            </tr>
          ))}

          {cases.map((c) => {
            const stat = c.urgency === "STAT" && c.status === "PENDING";
            return (
              <tr
                key={c.id}
                data-row
                tabIndex={0}
                aria-label={`${c.patientName}, ${c.modality} ${c.bodyPart}`}
                onKeyDown={rowKeyHandler(() => onEdit(c))}
                onDoubleClick={() => onEdit(c)}
                className={`${rowCls} ${stat ? "bg-red-50/50 dark:bg-red-500/5" : ""}`}
              >
                <td className={`${tdCls} num whitespace-nowrap text-xs text-slate-600 dark:text-slate-400`}>{accessionOf(c)}</td>
                <td className={tdCls}>
                  <div className="font-medium">{c.patientName}</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">{formatAgeGender(c)}</div>
                </td>
                <td className={`${tdCls} whitespace-nowrap`}>
                  <span className="font-medium">{c.modality}</span>
                  <span className="text-slate-500 dark:text-slate-400"> · {c.bodyPart}</span>
                  <span className="ms-1.5 align-middle">
                    <SourceBadge source={c.source} />
                  </span>
                  <AttachmentBadge count={c.attachmentCount} />
                </td>
                <td className={`${tdCls} whitespace-nowrap text-xs`}>
                  {c.assignedDoctorId ? (
                    <span className="text-slate-700 dark:text-slate-300">{doctorNames[c.assignedDoctorId] ?? "—"}</span>
                  ) : (
                    <span className="text-slate-400">Unassigned</span>
                  )}
                </td>
                <td className={tdCls}>
                  <UrgencyBadge urgency={c.urgency} />
                </td>
                <td className={tdCls}>
                  <StatusBadge status={c.status} />
                </td>
                <td className={`${tdCls} whitespace-nowrap`}>
                  <div className="flex items-center gap-2">
                    <span className="num text-xs">{formatIqd(c.finalPrice)}</span>
                    <PaymentBadge status={c.paymentStatus} title={paymentTitle(c)} />
                  </div>
                  {c.paymentStatus === "PARTIAL" && (
                    <div className="num text-xs text-amber-700 dark:text-amber-400">{formatIqd(c.finalPrice - c.paidAmount)} due</div>
                  )}
                </td>
                <td className={`${tdCls} num whitespace-nowrap text-xs text-slate-600 dark:text-slate-400`}>
                  <ReceivedStamp iso={c.createdAt} />
                </td>
                <td className={`${tdCls} text-end`} onClick={stop}>
                  <div className="flex items-center justify-end gap-0.5">
                    <button type="button" onClick={() => onEdit(c)} className={actionBtn}>
                      <Pencil size={12} />
                      Details
                    </button>
                    <button type="button" onClick={() => onReceipt(c)} className={actionBtn}>
                      <Receipt size={12} />
                      Receipt
                    </button>
                    {c.status === "PENDING" && c.lockedAt === null ? (
                      <button
                        type="button"
                        onClick={() => onDelete(c)}
                        title="Delete study"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium whitespace-nowrap text-red-600 transition-colors hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10"
                      >
                        <Trash2 size={12} />
                        Delete
                      </button>
                    ) : (
                      <button type="button" onClick={() => onPrint(c)} className={actionBtn}>
                        <Printer size={12} />
                        Report
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}

          {loading && !liveSearch && cases.length === 0 && <TableSkeleton columns={9} label="Loading worklist…" />}
          {empty && (
            <tr>
              <td colSpan={9} className={`px-3 py-6 text-center text-sm ${error ? "text-red-600 dark:text-red-400" : "text-slate-500 dark:text-slate-400"}`}>
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
