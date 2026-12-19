import { Calendar, Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ALL_DATES, clinicDay, dateFilterLabel, type DateFilter } from "../lib/dateFilter";

interface DateFilterButtonProps {
  value: DateFilter;
  onChange: (value: DateFilter) => void;
}

const TODAY: DateFilter = { kind: "today" };

const RANGE_OPTIONS: { label: string; value: DateFilter }[] = [
  { label: "Today", value: TODAY },
  { label: "Last 7 days", value: { kind: "week" } },
  { label: "This month", value: { kind: "month" } },
  { label: "All dates", value: ALL_DATES },
];

const segBase = "px-2.5 py-1.5 text-xs font-medium";
const segOn = "bg-sky-600 text-white";
const segOff = "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800";

/**
 * Worklist date toolbar: one-click Today / All dates, plus a calendar popover for a specific day or a range.
 * The filter is applied by the server, so "Today" keeps the first load small.
 */
export function DateFilterButton({ value, onChange }: DateFilterButtonProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // The calendar button is highlighted when the filter is something other than Today / All dates.
  const custom = value.kind === "day" || value.kind === "week" || value.kind === "month";

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function pick(next: DateFilter) {
    onChange(next);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative flex items-center gap-1.5">
      <div
        role="group"
        aria-label="Date range"
        className="inline-flex overflow-hidden rounded-md border border-slate-300 dark:border-slate-700"
      >
        <button
          type="button"
          aria-pressed={value.kind === "today"}
          onClick={() => onChange(TODAY)}
          className={`${segBase} ${value.kind === "today" ? segOn : segOff}`}
        >
          Today
        </button>
        <button
          type="button"
          aria-pressed={value.kind === "all"}
          onClick={() => onChange(ALL_DATES)}
          className={`${segBase} border-l border-slate-300 dark:border-slate-700 ${value.kind === "all" ? segOn : segOff}`}
        >
          All dates
        </button>
      </div>

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={custom ? `Date filter: ${dateFilterLabel(value)}` : "Pick a date"}
        title="Pick a date"
        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs ${
          custom
            ? "border-sky-500/60 bg-sky-500/10 text-sky-700 dark:text-sky-300"
            : "border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        }`}
      >
        <Calendar size={14} />
        {custom && <span className="num font-medium whitespace-nowrap">{dateFilterLabel(value)}</span>}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Date filter"
          className="absolute top-full right-0 z-30 mt-2 w-60 rounded-lg border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
        >
          <ul className="space-y-0.5">
            {RANGE_OPTIONS.map((opt) => {
              const selected = opt.value.kind === value.kind;
              return (
                <li key={opt.label}>
                  <button
                    type="button"
                    onClick={() => pick(opt.value)}
                    className={`flex w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm ${
                      selected
                        ? "bg-sky-500/10 text-sky-700 dark:text-sky-300"
                        : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                    }`}
                  >
                    {opt.label}
                    {selected && <Check size={14} />}
                  </button>
                </li>
              );
            })}
          </ul>

          <label className="mt-2 block border-t border-slate-200 px-1 pt-2 dark:border-slate-800">
            <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Specific day</span>
            <input
              type="date"
              value={value.kind === "day" ? value.day : ""}
              max={clinicDay()}
              onChange={(e) => pick(e.target.value ? { kind: "day", day: e.target.value } : TODAY)}
              className="num w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 [color-scheme:light] outline-none focus:border-sky-600 focus:ring-1 focus:ring-sky-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:[color-scheme:dark]"
            />
          </label>
        </div>
      )}
    </div>
  );
}
