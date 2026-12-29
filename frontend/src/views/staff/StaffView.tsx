import { AlertTriangle, CloudUpload, RefreshCw, Search, Wallet, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "../../components/ConfirmDialog";
import { Pager } from "../../components/Pager";
import { useToast } from "../../components/Toast";
import { WorklistDateFilters } from "../../components/WorklistDateFilters";
import { useCases } from "../../hooks/useCases";
import { useDoctors } from "../../hooks/useDoctors";
import { useShowShiftSummary } from "../../hooks/useShowShiftSummary";
import { useUploadQueue } from "../../hooks/useUploadQueue";
import { useWorklistPageSize, useWorklistSort } from "../../hooks/useWorklistPreferences";
import { deleteCase, getErrorMessage } from "../../lib/api";
import type { UploadCaseWithAttachmentsInput } from "../../lib/attachments";
import { ALL_DATES, type DateFilter } from "../../lib/dateFilter";
import { accessionOf, formatDateTime } from "../../lib/format";
import type { CaseSummary } from "../../types/case";
import { CaseDetailsModal } from "./CaseDetailsModal";
import { CasesTable } from "./CasesTable";
import { PrintPreviewModal } from "./PrintPreviewModal";
import { ReceiptModal } from "./ReceiptModal";
import { ShiftSummaryModal } from "./ShiftSummaryModal";
import { UploadModal } from "./UploadModal";

const POLL_MS = 15_000;

export function StaffView() {
  const toast = useToast();
  const confirm = useConfirm();
  // The worklist opens on today's studies; "All dates" is one click away.
  const [dateFilter, setDateFilter] = useState<DateFilter>({ kind: "today" });
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const { pageSize, setPageSize } = useWorklistPageSize("staff");
  const { sort, toggleSort } = useWorklistSort({ key: "receivedAt", dir: "desc" });

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const { cases, total, page, totalPages, setPage, loading, liveSearch, error, refresh, upsert, remove } = useCases({
    pollMs: POLL_MS,
    dateFilter,
    search,
    pageSize,
    sortBy: sort.key,
    sortDir: sort.dir,
  });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [printing, setPrinting] = useState<CaseSummary | null>(null);
  const [editing, setEditing] = useState<CaseSummary | null>(null);
  const [receipt, setReceipt] = useState<CaseSummary | null>(null);
  const [shiftOpen, setShiftOpen] = useState(false);
  const deletingIds = useRef(new Set<string>());
  const [duplicateAlert, setDuplicateAlert] = useState<{
    patientName: string;
    accessionNumber: string;
    createdAt: string;
    skippedAttachments: number;
  } | null>(null);
  const showShiftSummary = useShowShiftSummary();
  useEffect(() => {
    if (!showShiftSummary) setShiftOpen(false);
  }, [showShiftSummary]);

  // The queue lives here (not in the modal) so closing the modal never cancels an upload.
  const queue = useUploadQueue({
    onCompleted: (created, meta) => {
      upsert(created);
      const isDuplicate = Boolean(created.deduplicated || created.merged);
      if (isDuplicate) {
        const existingName = created.existingCase?.patientName ?? created.patientName;
        const accessionNumber = created.existingCase?.accessionNumber ?? accessionOf(created);
        const createdAt = created.existingCase?.createdAt ?? created.createdAt;
        const skippedAttachments = meta.skippedAttachmentCount;
        const attachmentNote = skippedAttachments > 0
          ? ` Queued ${skippedAttachments === 1 ? "attachment was" : `${skippedAttachments} attachments were`} not uploaded.`
          : "";
        const message = `Sorry, this study is already uploaded under: ${existingName}.${attachmentNote}`;
        setDuplicateAlert({ patientName: existingName, accessionNumber, createdAt, skippedAttachments });
        toast.warning(message, { sticky: true });
      } else {
        toast.success(`${created.patientName}: study stored`);
      }
      void refresh(true);
    },
    onFailed: (job, message) => {
      const short = message.length > 110 ? `${message.slice(0, 110)}…` : message;
      toast.error(`${job.input.patientName}: upload failed. ${short}`);
    },
  });

  function handleSubmit(input: UploadCaseWithAttachmentsInput) {
    queue.enqueue(input);
    setUploadOpen(false);
  }

  const filterActive = dateFilter.kind !== "all" || search !== "";
  const doctors = useDoctors();
  const doctorNames = useMemo(() => Object.fromEntries(doctors.map((d) => [d.id, d.fullName])), [doctors]);

  async function handleDelete(c: CaseSummary) {
    if (deletingIds.current.has(c.id)) return;
    deletingIds.current.add(c.id);
    try {
      const ok = await confirm({
        title: "Delete study?",
        message: `${c.patientName} · ${c.modality} ${c.bodyPart}. The record, images and attachments are removed. This cannot be undone.`,
        confirmLabel: "Delete",
        tone: "danger",
      });
      if (!ok) return;
      await deleteCase(c.id);
      remove(c.id);
      toast.success(`${c.patientName}: deleted`);
      void refresh(true);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      deletingIds.current.delete(c.id);
    }
  }

  const uploadingCount = queue.jobs.filter((j) => j.state !== "error").length;
  const failedCount = queue.jobs.length - uploadingCount;

  return (
    <div className="mx-auto w-full max-w-[96rem] space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-3">
          <h1 className="text-base font-semibold">Worklist</h1>
          <p className="num text-xs text-slate-500 dark:text-slate-400">
            {total} {total === 1 ? "study" : "studies"}
            {uploadingCount > 0 && ` · ${uploadingCount} uploading`}
            {failedCount > 0 && ` · ${failedCount} failed`}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refresh()}
            aria-label="Refresh"
            title="Refresh"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <RefreshCw size={16} aria-hidden="true" className={loading ? "animate-spin" : ""} />
          </button>
          {showShiftSummary && (
            <button
              type="button"
              onClick={() => setShiftOpen(true)}
              aria-label="Shift summary"
              title="Shift summary"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <Wallet size={16} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="ms-1 inline-flex h-9 items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-sky-700"
          >
            <CloudUpload size={15} />
            New study
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200/90 bg-white px-3 transition-colors focus-within:border-sky-500 focus-within:ring-2 focus-within:ring-sky-500/15 sm:max-w-xs dark:border-slate-800 dark:bg-slate-950">
          <Search size={15} aria-hidden="true" className="shrink-0 text-slate-400 dark:text-slate-500" />
          <input
            type="text"
            aria-label="Search patients and studies"
            placeholder="Search name, ID, phone…"
            maxLength={200}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100 dark:placeholder:text-slate-500"
          />
          {searchInput && (
            <button type="button" aria-label="Clear search" onClick={() => { setSearchInput(""); setSearch(""); }} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <WorklistDateFilters value={dateFilter} onChange={setDateFilter} popoverAlign="right" />
      </div>

      {duplicateAlert && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/60 dark:text-amber-100"
        >
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-semibold">
              Sorry, this study is already uploaded under: {duplicateAlert.patientName}.
            </p>
            {duplicateAlert.skippedAttachments > 0 && (
              <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                Queued attachments ({duplicateAlert.skippedAttachments}) were not uploaded to the existing study.
              </p>
            )}
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-800 dark:text-amber-200/90">
              <span>
                Accession <span className="num font-medium">{duplicateAlert.accessionNumber}</span> · Registered{" "}
                <span className="num">{formatDateTime(duplicateAlert.createdAt)}</span>
              </span>
              {dateFilter.kind !== "all" && (
                <button
                  type="button"
                  onClick={() => setDateFilter(ALL_DATES)}
                  className="font-semibold underline hover:text-amber-950 dark:hover:text-white"
                >
                  Show all dates
                </button>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDuplicateAlert(null)}
            aria-label="Dismiss duplicate study warning"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-amber-700 transition-colors hover:bg-amber-200/60 hover:text-amber-950 dark:text-amber-300 dark:hover:bg-amber-900/60 dark:hover:text-white"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {error && cases.length > 0 && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          Refresh failed: {error}
        </p>
      )}

      <CasesTable
        cases={cases}
        uploads={queue.jobs}
        loading={loading}
        liveSearch={liveSearch}
        error={error}
        filtered={filterActive}
        sort={sort}
        onSort={toggleSort}
        onPrint={setPrinting}
        onEdit={setEditing}
        onReceipt={setReceipt}
        onDelete={(c) => void handleDelete(c)}
        doctorNames={doctorNames}
        onRetryUpload={queue.retry}
        onDismissUpload={queue.dismiss}
      />
      <Pager
        page={page} pageSize={pageSize} totalPages={totalPages} total={total} shown={cases.length}
        onPage={setPage} onPageSize={setPageSize} loading={loading} quiet={liveSearch}
      />

      {uploadOpen && <UploadModal onClose={() => setUploadOpen(false)} onSubmit={handleSubmit} />}
      {editing && (
        <CaseDetailsModal
          key={editing.id}
          caseRecord={cases.find((x) => x.id === editing.id) ?? editing}
          onClose={() => setEditing(null)}
          onAttachmentsChanged={(attachmentCount) => {
            const current = cases.find((x) => x.id === editing.id) ?? editing;
            const updated = { ...current, attachmentCount };
            setEditing(updated);
            upsert(updated);
          }}
          onSaved={(updated) => {
            upsert(updated);
            void refresh(true);
          }}
        />
      )}
      {receipt && (
        <ReceiptModal caseRecord={cases.find((x) => x.id === receipt.id) ?? receipt} onClose={() => setReceipt(null)} />
      )}
      {showShiftSummary && shiftOpen && <ShiftSummaryModal onClose={() => setShiftOpen(false)} />}
      {printing && (
        <PrintPreviewModal caseId={printing.id} onClose={() => setPrinting(null)} onPrinted={() => void refresh(true)} />
      )}
    </div>
  );
}
