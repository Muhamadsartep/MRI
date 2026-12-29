import { ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { TableSkeleton } from "../../components/Loading";
import { RoleBadge } from "../../components/RoleBadge";
import { getErrorMessage, listAuditLogs, type AuditEntry, type AuditPage } from "../../lib/api";

const PAGE_SIZE = 25;
const INITIAL_REQUEST = { page: 1, action: "", user: "", silent: false };

const th = "bg-slate-50/80 dark:bg-slate-800/50 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400";
const inputCls =
  "h-9 rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 dark:border-slate-700 dark:bg-slate-950";

const ACTION_TONE: Record<string, string> = {
  LOGIN_FAILED: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  LOGIN_BLOCKED: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  USER_CREATED: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  USER_UPDATED: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  BRANDING_UPDATED: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  REPORT_SIGNED: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  CASE_CREATED: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  CASE_PRINTED: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  CASE_DELETED: "bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300",
  STUDY_DOWNLOADED: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  BACKUP_DOWNLOADED: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
};
const DEFAULT_TONE = "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";

function label(action: string): string {
  return action
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function formatValue(v: unknown): string {
  if (v !== null && typeof v === "object" && "from" in v && "to" in v) {
    const { from, to } = v as { from: unknown; to: unknown };
    return `${formatValue(from)} → ${formatValue(to)}`;
  }
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** Flattens the JSON details into short "key: value" pieces. */
function summarize(details: string | null): string[] {
  if (!details) return [];
  try {
    const parsed: unknown = JSON.parse(details);
    if (!parsed || typeof parsed !== "object") return [String(parsed)];
    const out: string[] = [];
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k === "changes" && v && typeof v === "object") {
        for (const [ck, cv] of Object.entries(v as Record<string, unknown>)) {
          out.push(ck === "passwordReset" ? "password reset" : `${ck}: ${formatValue(cv)}`);
        }
      } else {
        out.push(`${k}: ${formatValue(v)}`);
      }
    }
    return out;
  } catch {
    return [details];
  }
}

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}

function Row({ e }: { e: AuditEntry }) {
  const details = summarize(e.details);
  return (
    <tr className="align-top">
      <td className="px-3 py-1.5 whitespace-nowrap text-slate-500 num dark:text-slate-400">
        {formatTimestamp(e.createdAt)}
      </td>
      <td className="px-3 py-1.5">
        <div className="font-medium">{e.userName}</div>
        <div className="mt-0.5">
          <RoleBadge role={e.userRole} />
        </div>
      </td>
      <td className="px-3 py-1.5">
        <span
          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${ACTION_TONE[e.action] ?? DEFAULT_TONE}`}
        >
          {label(e.action)}
        </span>
      </td>
      <td className="px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400">
        {e.targetType && <div className="font-medium text-slate-700 dark:text-slate-300">{e.targetType}</div>}
        {e.targetId && <div className="max-w-[10rem] truncate font-mono" title={e.targetId}>{e.targetId}</div>}
      </td>
      <td className="max-w-[22rem] px-3 py-1.5 text-xs break-words text-slate-600 dark:text-slate-300">
        {details.length > 0 ? details.join(" · ") : <span className="text-slate-400">—</span>}
      </td>
      <td className="px-3 py-1.5 font-mono text-xs whitespace-nowrap text-slate-500 dark:text-slate-400">
        {e.ipAddress ?? "—"}
      </td>
    </tr>
  );
}

export function AuditPanel() {
  const [userInput, setUserInput] = useState("");
  const [request, setRequest] = useState(INITIAL_REQUEST);
  const [settledRequest, setSettledRequest] = useState<typeof request | null>(null);
  const [data, setData] = useState<AuditPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { page, action, user, silent } = request;
  const pending = settledRequest !== request;
  const refreshing = pending && !silent && request !== INITIAL_REQUEST;

  // Debounce the user filter so typing doesn't fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => {
      const user = userInput.trim();
      setRequest((previous) => previous.user === user ? previous : { ...previous, page: 1, user, silent: true });
    }, 350);
    return () => clearTimeout(t);
  }, [userInput]);

  useEffect(() => {
    const controller = new AbortController();
    void listAuditLogs(
      { page, pageSize: PAGE_SIZE, action: action || undefined, user: user || undefined },
      { silent, signal: controller.signal },
    ).then((next) => {
      if (controller.signal.aborted) return;
      setData(next);
      setError(null);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    }).finally(() => {
      if (!controller.signal.aborted) setSettledRequest(request);
    });
    return () => controller.abort();
  }, [request, page, action, user, silent]);

  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const visiblePage = data?.page ?? page;
  const from = (visiblePage - 1) * pageSize + 1;
  const to = from + (data?.items.length ?? 0) - 1;

  useEffect(() => {
    if (data && data.page > pages && !pending) {
      setRequest((previous) => (previous.page === pages ? previous : { ...previous, page: pages, silent: true }));
    }
  }, [data, pages, pending]);

  return (
    <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">Audit trail</h2>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={action}
            onChange={(e) => {
              const action = e.target.value;
              setRequest((previous) => ({ ...previous, action, page: 1, silent: false }));
            }}
            aria-label="Filter by action"
            className={inputCls}
          >
            <option value="">All actions</option>
            {(data?.actions ?? []).map((a) => (
              <option key={a} value={a}>
                {label(a)}
              </option>
            ))}
          </select>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute top-1/2 start-3 -translate-y-1/2 text-slate-400" />
            <input
              value={userInput}
              onChange={(e) => setUserInput(e.target.value)}
              placeholder="Filter by user…"
              aria-label="Filter by user"
              maxLength={200}
              className={`${inputCls} w-44 ps-8`}
            />
          </div>
          <button
            type="button"
            onClick={() => setRequest((previous) => ({ ...previous, silent: false }))}
            disabled={refreshing}
            aria-label="Refresh"
            title="Refresh"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <RefreshCw size={16} aria-hidden="true" className={refreshing ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {error && data && (
        <p role="alert" className="px-4 py-2 text-sm text-red-600 dark:text-red-400">
          {error} (showing previous results).
        </p>
      )}
      {error && !data ? (
        <p role="alert" className="px-4 py-10 text-center text-sm text-red-600 dark:text-red-400">{error}</p>
      ) : data && data.items.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
          No entries.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className={`${th} text-start`}>When</th>
                <th className={`${th} text-start`}>User</th>
                <th className={`${th} text-start`}>Action</th>
                <th className={`${th} text-start`}>Target</th>
                <th className={`${th} text-start`}>Details</th>
                <th className={`${th} text-start`}>IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {!data && <TableSkeleton columns={6} label="Loading audit entries…" />}
              {data?.items.map((e) => (
                <Row key={e.id} e={e} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <span>{total === 0 ? "0 entries" : from > to ? `0 of ${total}` : `${from}–${to} of ${total}`}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setRequest((previous) => ({ ...previous, page: Math.max(1, previous.page - 1), silent: false }))}
            disabled={page <= 1 || pending}
            aria-label="Previous page"
            className="rounded-md border border-slate-300 p-1.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <ChevronLeft size={14} className="rtl:rotate-180" />
          </button>
          <span className="px-2 num">
            Page {visiblePage} / {pages}
          </span>
          <button
            type="button"
            onClick={() => setRequest((previous) => ({ ...previous, page: Math.min(pages, previous.page + 1), silent: false }))}
            disabled={page >= pages || pending}
            aria-label="Next page"
            className="rounded-md border border-slate-300 p-1.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <ChevronRight size={14} className="rtl:rotate-180" />
          </button>
        </div>
      </div>
    </section>
  );
}
