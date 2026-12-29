import { RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "../../components/ConfirmDialog";
import { TableSkeleton } from "../../components/Loading";
import { useCaseDetail } from "../../hooks/useCaseDetail";
import { useCases } from "../../hooks/useCases";
import { useTemplates } from "../../hooks/useTemplates";
import { useWorklistPageSize, useWorklistSort } from "../../hooks/useWorklistPreferences";
import type { DateFilter } from "../../lib/dateFilter";
import type { CaseRecord, CaseSummary } from "../../types/case";
import { WorklistDateFilters } from "../../components/WorklistDateFilters";
import { Worklist, type WorklistScope, type WorklistTab } from "./Worklist";
import { Workspace } from "./Workspace";

const POLL_MS = 10_000;

export function DoctorView() {
  const confirm = useConfirm();
  const { templates, reload: reloadTemplates } = useTemplates();

  const [tab, setTab] = useState<WorklistTab>("PENDING");
  // Opens on today's studies; "All dates" is one click away. Filtering, paging and the tab's status filter
  // all happen on the server.
  const [dateFilter, setDateFilter] = useState<DateFilter>({ kind: "today" });
  const [scope, setScope] = useState<WorklistScope>("all");
  const { pageSize, setPageSize } = useWorklistPageSize("doctor");
  const { sort, toggleSort } = useWorklistSort({ key: "priority", dir: "desc" });
  const { cases, statusCounts, total, page, totalPages, setPage, loading, error, refresh, upsert } = useCases({
    pollMs: POLL_MS,
    dateFilter,
    scope,
    status: tab === "PENDING" ? ["PENDING"] : ["REPORTED", "PRINTED"],
    pageSize,
    sortBy: sort.key,
    sortDir: sort.dir,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const navigatingRef = useRef(false);
  const filterActive = dateFilter.kind !== "all";

  const { record: selected, error: detailError, reload: reloadDetail, replace: updateDetail } = useCaseDetail(selectedId, POLL_MS);

  async function confirmLeaveDirty(): Promise<boolean> {
    if (!workspaceDirty || !selected || selected.lockedAt !== null) return true;
    return confirm({
      title: "Discard unsaved report?",
      message: "Your draft report has not been finalized and will be lost.",
      confirmLabel: "Discard",
      tone: "danger",
    });
  }

  async function requestBack() {
    if (navigatingRef.current) return;
    navigatingRef.current = true;
    try {
      if (!(await confirmLeaveDirty())) return;
      setWorkspaceDirty(false);
      setSelectedId(null);
      setDrawerOpen(false);
    } finally {
      navigatingRef.current = false;
    }
  }

  async function open(c: CaseSummary) {
    if (c.id === selectedIdRef.current) {
      setDrawerOpen(false);
      return;
    }
    if (navigatingRef.current) return;
    navigatingRef.current = true;
    try {
      if (!(await confirmLeaveDirty())) return;
      setWorkspaceDirty(false);
      setSelectedId(c.id);
      setDrawerOpen(false);
    } finally {
      navigatingRef.current = false;
    }
  }

  function handleCaseUpdated(c: CaseRecord) {
    upsert(c);
    updateDetail(c);
    void refresh(true);
  }

  async function handleSigned(signed: CaseRecord) {
    setWorkspaceDirty(false);
    upsert(signed);
    updateDetail(signed);
    const pageData = await refresh(true);
    // Do not hijack navigation if the doctor already backed out or switched cases while refreshing.
    if (selectedIdRef.current !== signed.id) return;
    const pool = pageData?.items ?? [];
    const next = tab === "PENDING" ? (pool.find((c) => c.status === "PENDING" && c.id !== signed.id) ?? null) : null;
    if (next) {
      setSelectedId(next.id);
      setDrawerOpen(false);
    } else {
      setSelectedId(null);
      setTab("PENDING");
    }
  }

  const renderWorklist = (variant: "full" | "compact") => (
    <Worklist
      variant={variant}
      cases={cases}
      counts={{ pending: statusCounts.PENDING, finalized: statusCounts.REPORTED + statusCounts.PRINTED }}
      tab={tab}
      onTabChange={setTab}
      scope={scope}
      onScopeChange={setScope}
      page={page}
      pageSize={pageSize}
      totalPages={totalPages}
      total={total}
      onPage={setPage}
      onPageSize={setPageSize}
      sort={sort}
      onSort={toggleSort}
      selectedId={selectedId}
      onSelect={(c) => void open(c)}
      loading={loading}
      error={error}
      filtered={filterActive}
    />
  );

  return (
    <div className="relative h-full bg-slate-950 text-slate-300">
      {selected ? (
        <Workspace
          key={selected.id}
          caseRecord={selected}
          templates={templates}
          onBack={() => void requestBack()}
          onOpenWorklist={() => setDrawerOpen(true)}
          onSigned={(c) => void handleSigned(c)}
          onCaseUpdated={handleCaseUpdated}
          onTemplatesChanged={reloadTemplates}
          onDirtyChange={setWorkspaceDirty}
        />
      ) : selectedId ? (
        <div className="space-y-3 p-4">
          <button
            type="button"
            className="text-sm underline"
            onClick={() => {
              setWorkspaceDirty(false);
              setSelectedId(null);
            }}
          >
            Back to worklist
          </button>
          {detailError ? (
            <p role="alert" className="text-sm text-red-300">
              {detailError} <button type="button" className="underline" onClick={() => void reloadDetail()}>Retry</button>
            </p>
          ) : (
            <table className="w-full"><tbody><TableSkeleton columns={1} label="Loading study…" /></tbody></table>
          )}
        </div>
      ) : (
        <div className="mx-auto flex h-full max-w-[96rem] flex-col p-3 sm:p-4">
          <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3">
            <h1 className="text-base font-semibold">Worklist</h1>
            <div className="flex flex-wrap items-center gap-1.5">
              <WorklistDateFilters value={dateFilter} onChange={setDateFilter} popoverAlign="right" />
              <button
                type="button"
                onClick={() => void refresh()}
                aria-label="Refresh"
                title="Refresh"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
              >
                <RefreshCw size={16} aria-hidden="true" className={loading ? "animate-spin" : ""} />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1">{renderWorklist("full")}</div>
        </div>
      )}

      {/* Quick-switch drawer while reporting (full width on phones) */}
      {selected && drawerOpen && (
        <div className="absolute inset-0 z-20 flex" onMouseDown={() => setDrawerOpen(false)}>
          <div
            className="flex h-full w-full max-w-md flex-col border-e border-slate-800 bg-slate-950 p-3 sm:w-[26rem]"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Worklist</h2>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close worklist"
                className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800"
              >
                <X size={16} />
              </button>
            </div>
            <div className="mb-2.5 shrink-0">
              <WorklistDateFilters value={dateFilter} onChange={setDateFilter} popoverAlign="left" />
            </div>
            <div className="min-h-0 flex-1">{renderWorklist("compact")}</div>
          </div>
          <div className="hidden flex-1 bg-slate-950/50 sm:block" />
        </div>
      )}
    </div>
  );
}
