import { CalendarRange, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ALL_DATES, dateFilterLabel, type DateFilter } from "../lib/dateFilter";

const today = { kind: "today" } as const;
const presets = [
  { label: "Today", value: today },
  { label: "Yesterday", value: { kind: "yesterday" } },
  { label: "7d", value: { kind: "week" } },
  { label: "All", value: ALL_DATES },
] as const satisfies readonly { label: string; value: DateFilter }[];

const inputCls =
  "num h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900 [color-scheme:light] outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:[color-scheme:dark]";

interface WorklistDateFiltersProps {
  value: DateFilter;
  onChange: (value: DateFilter) => void;
  /** Horizontal alignment of the custom range popover relative to its trigger. */
  popoverAlign?: "left" | "right";
}

export function WorklistDateFilters({ value, onChange, popoverAlign = "right" }: WorklistDateFiltersProps) {
  const rangeId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalidRange = Boolean(from && to && from > to);
  const hasRange = value.kind === "range";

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

  function toggleRange() {
    if (!open) {
      setFrom(value.kind === "range" ? (value.from ?? "") : "");
      setTo(value.kind === "range" ? (value.to ?? "") : "");
    }
    setOpen(!open);
  }

  return (
    <div ref={rootRef} className="relative flex flex-wrap items-center gap-1.5">
      <div
        role="group"
        aria-label="Baghdad date presets"
        className="inline-flex h-9 items-center rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-900 dark:ring-1 dark:ring-slate-800"
      >
        {presets.map(({ label, value: preset }) => {
          const active = value.kind === preset.kind;
          return (
            <button
              key={preset.kind}
              type="button"
              aria-pressed={active}
              className={`h-8 rounded-md px-2.5 text-xs whitespace-nowrap transition-colors ${
                active
                  ? "bg-white font-medium text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100"
                  : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
              onClick={() => {
                onChange(preset);
                setOpen(false);
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {hasRange ? (
        <div className="inline-flex h-9 items-center rounded-lg bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? rangeId : undefined}
            aria-label={`Date range: ${dateFilterLabel(value)}`}
            title="Date range"
            onClick={toggleRange}
            className="inline-flex h-full items-center gap-1.5 rounded-s-lg ps-2.5 pe-1.5 text-xs font-medium whitespace-nowrap transition-colors hover:bg-sky-100/70 dark:hover:bg-sky-500/20"
          >
            <CalendarRange size={14} aria-hidden="true" />
            <span className="num">{dateFilterLabel(value)}</span>
          </button>
          <button
            type="button"
            aria-label="Clear date range"
            title="Clear date range"
            onClick={() => {
              setFrom("");
              setTo("");
              onChange(today);
              setOpen(false);
            }}
            className="inline-flex h-full items-center justify-center rounded-e-lg px-1.5 text-sky-600 transition-colors hover:bg-sky-100 hover:text-sky-900 dark:text-sky-300 dark:hover:bg-sky-500/25 dark:hover:text-white"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? rangeId : undefined}
          aria-label="Date range"
          title="Date range"
          onClick={toggleRange}
          className={`inline-flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
            open
              ? "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
              : "text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          }`}
        >
          <CalendarRange size={16} aria-hidden="true" />
        </button>
      )}

      {open && (
        <form
          id={rangeId}
          aria-label="Custom date range"
          className={`absolute top-full z-30 mt-2 flex w-max max-w-[calc(100vw-2rem)] flex-wrap items-end gap-2 rounded-xl border border-slate-200/90 bg-white p-3 shadow-lg shadow-slate-900/10 dark:border-slate-800 dark:bg-slate-900 dark:shadow-black/40 ${
            popoverAlign === "left" ? "start-0" : "end-0"
          }`}
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalidRange && (from || to)) {
              onChange({ kind: "range", from: from || undefined, to: to || undefined });
              setOpen(false);
            }
          }}
        >
          <label className="grid gap-1 text-xs font-medium text-slate-600 dark:text-slate-400">
            From
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className={inputCls} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-slate-600 dark:text-slate-400">
            To
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className={inputCls} />
          </label>
          <button
            type="submit"
            disabled={invalidRange || (!from && !to)}
            className="h-8 rounded-lg bg-sky-600 px-3 text-xs font-medium text-white transition-colors hover:bg-sky-700 disabled:opacity-50"
          >
            Apply
          </button>
          <button
            type="button"
            className="h-8 rounded-lg px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            onClick={() => {
              setFrom("");
              setTo("");
              if (hasRange) onChange(today);
              setOpen(false);
            }}
          >
            Clear
          </button>
          <span className="basis-full text-[11px] text-slate-500 dark:text-slate-400">Baghdad dates, inclusive</span>
          {invalidRange && <p role="alert" className="basis-full text-xs text-red-600 dark:text-red-400">From must be on or before To.</p>}
        </form>
      )}
    </div>
  );
}
