import { AttachmentBadge, SourceBadge, StatusBadge, UrgencyBadge } from "../../components/Badges";
import { Pager } from "../../components/Pager";
import { rowCls, rowKeyHandler, SortTh, tbodyCls, tdCls, Th, type SortState } from "../../components/DataTable";
import { TableSkeleton } from "../../components/Loading";
import { ReceivedStamp } from "../../components/ReceivedStamp";
import type { CaseSortBy } from "../../lib/api";
import { accessionOf, formatAgeGender } from "../../lib/format";
import type { CaseSummary } from "../../types/case";

export type WorklistTab = "PENDING" | "REPORTED";

export type WorklistScope = "mine" | "all";

interface WorklistProps {
  /** The current page of the active tab (filtered on the server). */
  cases: CaseSummary[];
  counts: { pending: number; finalized: number };
  tab: WorklistTab;
  onTabChange: (tab: WorklistTab) => void;
  scope: WorklistScope;
  onScopeChange: (scope: WorklistScope) => void;
  page: number;
  pageSize: number;
  totalPages: number;
  total: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  sort: SortState<CaseSortBy>;
  onSort: (key: CaseSortBy) => void;
  selectedId: string | null;
  onSelect: (c: CaseSummary) => void;
  loading: boolean;
  error: string | null;
  /** True when a date filter is hiding some cases (changes the empty-state text). */
  filtered?: boolean;
  /** "compact" is the narrow quick-switch drawer: fewer columns. */
  variant?: "full" | "compact";
}

export function Worklist({
  cases,
  counts,
  tab,
  onTabChange,
  scope,
  onScopeChange,
  page,
  pageSize,
  totalPages,
  total,
  onPage,
  onPageSize,
  sort,
  onSort,
  selectedId,
  onSelect,
  loading,
  error,
  filtered = false,
  variant = "full",
}: WorklistProps) {
  const compact = variant === "compact";

  const tabs: { id: WorklistTab; label: string; count: number }[] = [
    { id: "PENDING", label: "Pending", count: counts.pending },
    { id: "REPORTED", label: "Finalized", count: counts.finalized },
  ];

  let empty: string | null = null;
  if (error && cases.length === 0) empty = error;
  else if (loading && cases.length === 0) empty = null;
  else if (cases.length === 0) {
    const what = tab === "PENDING" ? "pending" : "finalized";
    empty = `No ${what} studies${scope === "mine" ? " assigned to you" : ""}${filtered ? " in this date range" : ""}.`;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-end justify-between gap-3 border-b border-slate-800">
        <div role="tablist" className="flex gap-4">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => onTabChange(t.id)}
              className={`-mb-px border-b-2 px-0.5 pb-1.5 text-sm font-medium ${
                tab === t.id
                  ? "border-sky-500 text-slate-200"
                  : "border-transparent text-slate-500 hover:text-slate-300"
              }`}
            >
              {t.label} <span className="num ms-1 text-xs text-slate-500">{t.count}</span>
            </button>
          ))}
        </div>
        <div role="group" aria-label="Case scope" className="mb-1.5 inline-flex items-center rounded-lg bg-slate-900 p-0.5 ring-1 ring-slate-800">
          {(
            [
              { id: "mine", label: "My Cases", title: "Assigned to me" },
              { id: "all", label: "All Available", title: "Assigned to me plus the unassigned pool" },
            ] as const
          ).map((s) => (
            <button
              key={s.id}
              type="button"
              title={s.title}
              aria-pressed={scope === s.id}
              onClick={() => onScopeChange(s.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                scope === s.id ? "bg-slate-800 text-slate-100 shadow-xs" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {error && cases.length > 0 && <p className="mt-2 text-xs text-red-400">Refresh failed: {error}</p>}
      <div className="mt-2 min-h-0 overflow-auto rounded-lg border border-slate-800 bg-slate-950">
          <table aria-busy={loading} className="w-full text-[13px]">
            <thead>
              <tr>
                {!compact && <Th>Accession / ID</Th>}
                <SortTh label="Patient" sortKey="patientName" sort={sort} onSort={onSort} />
                {!compact && <Th>Study</Th>}
                <SortTh label="Priority" sortKey="priority" sort={sort} onSort={onSort} />
                {!compact && <SortTh label="Report" sortKey="reportStatus" sort={sort} onSort={onSort} />}
                <SortTh label="Received" sortKey="receivedAt" sort={sort} onSort={onSort} />
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {cases.map((c) => {
                const urgentPending = c.urgency === "STAT" && c.status === "PENDING";
                const selected = c.id === selectedId;
                return (
                  <tr
                    key={c.id}
                    data-row
                    tabIndex={0}
                    aria-selected={selected}
                    onClick={() => onSelect(c)}
                    onKeyDown={rowKeyHandler(() => onSelect(c))}
                    className={`${rowCls} cursor-pointer ${
                      selected ? "bg-sky-500/10" : urgentPending ? "bg-red-500/5" : ""
                    }`}
                  >
                    {!compact && (
                      <td className={`${tdCls} num whitespace-nowrap text-xs text-slate-400`}>{accessionOf(c)}</td>
                    )}
                    <td className={tdCls}>
                      <div className="font-medium text-slate-300">{c.patientName}</div>
                      <div className="text-xs text-slate-500">
                        {formatAgeGender(c)}
                        {compact && ` · ${c.modality} ${c.bodyPart}`}
                        {compact && <AttachmentBadge count={c.attachmentCount} />}
                      </div>
                    </td>
                    {!compact && (
                      <td className={`${tdCls} whitespace-nowrap`}>
                        <span className="font-medium text-slate-300">{c.modality}</span>
                        <span className="text-slate-500"> · {c.bodyPart}</span>
                        <span className="ms-1.5 align-middle">
                          <SourceBadge source={c.source} />
                        </span>
                        <AttachmentBadge count={c.attachmentCount} />
                      </td>
                    )}
                    <td className={tdCls}>
                      <UrgencyBadge urgency={c.urgency} pulse={urgentPending} />
                    </td>
                    {!compact && (
                      <td className={tdCls}>
                        <StatusBadge status={c.status} />
                      </td>
                    )}
                    <td className={`${tdCls} num whitespace-nowrap text-xs text-slate-400`}>
                      <ReceivedStamp iso={c.createdAt} />
                    </td>
                  </tr>
                );
              })}
              {loading && cases.length === 0 && <TableSkeleton columns={compact ? 3 : 6} label="Loading worklist…" />}
              {empty && (
                <tr>
                  <td colSpan={compact ? 3 : 6} className={`px-3 py-8 text-center text-sm ${error ? "text-red-400" : "text-slate-500"}`}>
                    {empty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
      </div>
      <div className="shrink-0 pt-2">
        <Pager page={page} pageSize={pageSize} totalPages={totalPages} total={total} shown={cases.length}
          onPage={onPage} onPageSize={onPageSize} loading={loading} compact={compact} />
      </div>
    </div>
  );
}
