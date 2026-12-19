export type DateFilter =
  | { kind: "all" }
  | { kind: "today" }
  | { kind: "yesterday" }
  | { kind: "week" }
  | { kind: "month" }
  /** Bounds are inclusive Baghdad dates; at least one must be present. */
  | { kind: "range"; from?: string; to?: string }
  /** `day` is a Baghdad calendar date in `YYYY-MM-DD` form. */
  | { kind: "day"; day: string };

export const ALL_DATES: DateFilter = { kind: "all" };

const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;

export function clinicDay(now = new Date()): string {
  return new Date(now.getTime() + BAGHDAD_OFFSET_MS).toISOString().slice(0, 10);
}

export function clinicRangeStart(kind: "week" | "month", now = new Date()): Date {
  const day = clinicDay(now);
  const start = Date.parse(`${kind === "month" ? `${day.slice(0, 7)}-01` : day}T00:00:00+03:00`);
  return new Date(start - (kind === "week" ? 6 * 86_400_000 : 0));
}

function parseLocalDay(day: string): Date | null {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

/** True when the ISO timestamp falls inside the Baghdad date filter. */
export function matchesDateFilter(iso: string, filter: DateFilter, now: Date = new Date()): boolean {
  if (filter.kind === "all") return true;
  const created = new Date(iso);
  if (!Number.isFinite(created.getTime())) return false;

  switch (filter.kind) {
    case "today":
      return clinicDay(created) === clinicDay(now);
    case "yesterday":
      return clinicDay(created) === clinicDay(new Date(now.getTime() - 86_400_000));
    case "week":
      return created >= clinicRangeStart(filter.kind, now) && clinicDay(created) <= clinicDay(now);
    case "month":
      return created >= clinicRangeStart(filter.kind, now);
    case "day":
      return clinicDay(created) === filter.day;
    case "range": {
      const day = clinicDay(created);
      return (!filter.from || day >= filter.from) && (!filter.to || day <= filter.to);
    }
  }
}

/** Short label for the active filter, suitable for a compact button. */
export function dateFilterLabel(filter: DateFilter): string {
  switch (filter.kind) {
    case "all":
      return "All dates";
    case "today":
      return "Today";
    case "yesterday":
      return "Yesterday";
    case "week":
      return "7 Days";
    case "month":
      return "This Month";
    case "range":
      return `${filter.from ?? "…"} – ${filter.to ?? "…"}`;
    case "day": {
      const d = parseLocalDay(filter.day);
      return d ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "Date";
    }
  }
}
