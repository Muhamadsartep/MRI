import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import { useCallback, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

export type SortDir = "asc" | "desc";

/** Value a column sorts by. Strings compare case-insensitively with numeric awareness (ID-2 < ID-10). */
type SortValue = string | number | null | undefined;

export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compare(a: SortValue, b: SortValue): number {
  // Empty values always sort last, whatever the direction.
  const aEmpty = a === null || a === undefined || a === "";
  const bEmpty = b === null || b === undefined || b === "";
  if (aEmpty || bEmpty) return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

/** Sorts `rows` by the active column; clicking the same header again flips the direction. */
export function useSort<T, K extends string>(
  rows: readonly T[],
  accessors: Record<K, (row: T) => SortValue>,
  initial: SortState<K>,
) {
  const [sort, setSort] = useState<SortState<K>>(initial);

  const sorted = useMemo(() => {
    const get = accessors[sort.key];
    const sign = sort.dir === "asc" ? 1 : -1;
    // Stable: ties keep the incoming (server) order.
    return rows
      .map((row, i) => ({ row, i }))
      .sort((x, y) => {
        const av = get(x.row);
        const bv = get(y.row);
        const aEmpty = av === null || av === undefined || av === "";
        const bEmpty = bv === null || bv === undefined || bv === "";
        if (aEmpty || bEmpty) return compare(av, bv) || x.i - y.i; // empties last in both directions
        return sign * compare(av, bv) || x.i - y.i;
      })
      .map((x) => x.row);
  }, [rows, accessors, sort]);

  const toggle = useCallback((key: K) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  }, []);

  return { sorted, sort, toggle };
}

/** Header cell that sorts when clicked (a real button, so it is keyboard-operable). */
export function SortTh<K extends string>({
  label,
  sortKey,
  sort,
  onSort,
  align = "left",
  className = "",
}: {
  label: ReactNode;
  sortKey: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  align?: "left" | "right";
  className?: string;
}) {
  const active = sort.key === sortKey;
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${thBase} ${align === "right" ? "text-end" : "text-start"} ${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 uppercase transition-colors hover:text-slate-900 dark:hover:text-slate-100 ${
          align === "right" ? "flex-row-reverse" : ""
        } ${active ? "text-slate-900 dark:text-slate-100" : ""}`}
      >
        {label}
        {active ? (
          sort.dir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />
        ) : (
          <ChevronsUpDown size={12} className="opacity-40" />
        )}
      </button>
    </th>
  );
}

/** Plain (non-sortable) header cell with the same look. */
export function Th({ children, align = "left", className = "" }: { children?: ReactNode; align?: "left" | "right"; className?: string }) {
  return (
    <th scope="col" className={`${thBase} ${align === "right" ? "text-end" : "text-start"} ${className}`}>
      {children}
    </th>
  );
}

const thBase =
  "sticky top-0 z-[1] border-b border-slate-200/80 bg-slate-50/95 px-3 py-2 text-[11px] font-semibold tracking-wide uppercase whitespace-nowrap text-slate-500 backdrop-blur-xs dark:border-slate-800 dark:bg-slate-900/95 dark:text-slate-400";

/** Table body classes: hairline dividers and a quiet hover/focus row. */
export const tbodyCls = "divide-y divide-slate-200/70 dark:divide-slate-800/80";
export const rowCls =
  "cursor-default transition-colors outline-none hover:bg-slate-50/90 focus-visible:bg-sky-50/80 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-600 dark:hover:bg-slate-800/40 dark:focus-visible:bg-sky-500/10";
export const tdCls = "px-3 py-2 align-middle";

/**
 * Keyboard navigation for a worklist: put `tabIndex={0}`, `data-row` and this handler on each `<tr>`.
 * Up/Down (or J/K) move between rows, Home/End jump, Enter/Space call `onOpen`.
 */
export function rowKeyHandler(onOpen: () => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return; // keys inside buttons/inputs belong to those controls
    const row = e.currentTarget;
    const rows = Array.from(row.closest("tbody")?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
    const i = rows.indexOf(row);
    const go = (n: number) => {
      e.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, n))]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
      case "j":
        go(i + 1);
        break;
      case "ArrowUp":
      case "k":
        go(i - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        onOpen();
        break;
    }
  };
}
