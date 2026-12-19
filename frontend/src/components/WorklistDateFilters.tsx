import { CalendarRange } from "lucide-react";
import { useId, useState } from "react";
import { ALL_DATES, dateFilterLabel, type DateFilter } from "../lib/dateFilter";

const today = { kind: "today" } as const;
const presets = [
  { label: "Today", value: today },
  { label: "Yesterday", value: { kind: "yesterday" } },
  { label: "7 days", value: { kind: "week" } },
  { label: "All dates", value: ALL_DATES },
] as const satisfies readonly { label: string; value: DateFilter }[];

const off = "border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800";
const on = "border-sky-600 bg-sky-50 text-sky-800 dark:border-sky-500/60 dark:bg-sky-500/15 dark:text-sky-300";
const input = "num rounded-md border border-slate-300 bg-white px-2 py-1 text-xs [color-scheme:light] dark:border-slate-700 dark:bg-slate-950 dark:[color-scheme:dark]";

export function WorklistDateFilters({ value, onChange }: { value: DateFilter; onChange: (value: DateFilter) => void }) {
  const rangeId = useId();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalidRange = Boolean(from && to && from > to);
  const hasRange = value.kind === "range";

  function toggleRange() {
    if (!open) {
      setFrom(value.kind === "range" ? (value.from ?? "") : "");
      setTo(value.kind === "range" ? (value.to ?? "") : "");
    }
    setOpen(!open);
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div role="group" aria-label="Baghdad date presets" className="flex flex-wrap items-center gap-1">
        {presets.map(({ label, value: preset }) => {
          const active = value.kind === preset.kind;
          return (
            <button
              key={preset.kind}
              type="button"
              aria-pressed={active}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${active ? on : off}`}
              onClick={() => { onChange(preset); setOpen(false); }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? rangeId : undefined}
        onClick={toggleRange}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${hasRange ? on : off}`}
      >
        <CalendarRange size={14} aria-hidden="true" />
        {hasRange ? `Date range: ${dateFilterLabel(value)}` : "Date range"}
      </button>
      {open && (
        <form
          id={rangeId}
          aria-label="Custom date range"
          className="flex basis-full flex-wrap items-end gap-x-2 gap-y-1 rounded-md border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalidRange && (from || to)) {
              onChange({ kind: "range", from: from || undefined, to: to || undefined });
              setOpen(false);
            }
          }}
        >
          <label className="grid gap-1 text-xs">
            From
            <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className={input} />
          </label>
          <label className="grid gap-1 text-xs">
            To
            <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className={input} />
          </label>
          <button
            type="submit"
            disabled={invalidRange || (!from && !to)}
            className="rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
          >
            Apply
          </button>
          <button
            type="button"
            className={`rounded-md border px-2.5 py-1 text-xs font-medium ${off}`}
            onClick={() => {
              setFrom("");
              setTo("");
              if (hasRange) onChange(today);
              setOpen(false);
            }}
          >
            Clear
          </button>
          <span className="text-xs text-slate-500 dark:text-slate-400">Baghdad dates, inclusive</span>
          {invalidRange && <p role="alert" className="basis-full text-xs text-red-600 dark:text-red-400">From must be on or before To.</p>}
        </form>
      )}
    </div>
  );
}
