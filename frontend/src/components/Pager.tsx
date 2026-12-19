import { ChevronLeft, ChevronRight } from "lucide-react";
import { WORKLIST_PAGE_SIZES } from "../hooks/useWorklistPreferences";

interface PagerProps {
  page: number;
  pageSize: number;
  totalPages: number;
  total: number;
  shown: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  loading?: boolean;
  quiet?: boolean;
  compact?: boolean;
}

const btn =
  "inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-slate-300 px-1 text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800";

function pageNumbers(page: number, totalPages: number, compact: boolean) {
  const neighbours = compact ? 0 : 1;
  const numbers = [1, totalPages, page];
  for (let i = Math.max(1, page - neighbours); i <= Math.min(totalPages, page + neighbours); i++) numbers.push(i);
  if (!compact && totalPages <= 5) for (let i = 1; i <= totalPages; i++) numbers.push(i);
  else if (!compact && page <= 2) numbers.push(2, 3);
  else if (!compact && page >= totalPages - 1) numbers.push(totalPages - 2, totalPages - 1);
  return [...new Set(numbers)].filter((n) => n <= totalPages).sort((a, b) => a - b);
}

/** Worklist footer with numbered navigation and a browser-persisted page-size control. */
export function Pager({ page, pageSize, totalPages, total, shown, onPage, onPageSize, loading, quiet, compact = false }: PagerProps) {
  const numbers = pageNumbers(page, totalPages, compact);
  const start = (page - 1) * pageSize;
  const number = (value: number) => value.toLocaleString("en-US");
  const range = shown > 0
    ? `Showing ${number(start + 1)}–${number(start + shown)} of ${number(total)} ${total === 1 ? "study" : "studies"}`
    : loading ? "Loading…" : total > 0 ? `Showing 0 of ${number(total)} studies` : "No studies to show";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1 text-xs text-slate-500 dark:text-slate-400">
      <span className={`num whitespace-nowrap ${quiet ? "invisible" : ""}`} aria-live="polite">
        {range}
      </span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <label className="flex items-center gap-1.5 whitespace-nowrap">
          Rows per page
          <select
            className="num rounded border border-slate-300 bg-white px-1.5 py-1 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            value={pageSize}
            onChange={(e) => onPageSize(Number(e.target.value))}
          >
            {WORKLIST_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        {total > 0 && (
          <nav className={`flex items-center gap-1 ${quiet ? "invisible" : ""}`} aria-label="Worklist pages">
            <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
              <ChevronLeft size={14} aria-hidden="true" />
              {!compact && <span className="pr-1">Prev</span>}
            </button>
            {numbers.map((value, index) => (
              <span className="inline-flex items-center gap-1" key={value}>
                {index > 0 && value - numbers[index - 1]! > 1 && <span aria-hidden="true">…</span>}
                <button
                  type="button"
                  className={`${btn} num ${page === value ? "border-sky-600 bg-sky-50 text-sky-700 dark:border-sky-500 dark:bg-sky-500/15 dark:text-sky-300" : ""}`}
                  aria-label={`Page ${value}`}
                  aria-current={page === value ? "page" : undefined}
                  onClick={() => onPage(value)}
                >
                  {value}
                </button>
              </span>
            ))}
            <button type="button" className={btn} disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Next page">
              {!compact && <span className="pl-1">Next</span>}
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </nav>
        )}
      </div>
    </div>
  );
}
