import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage, listCases, type CaseListPage, type CaseListQuery } from "../lib/api";
import type { CaseSummary, CaseStatus } from "../types/case";

export const DEFAULT_PAGE_SIZE = 25;

interface UseCasesOptions extends Omit<CaseListQuery, "page"> {
  /** Poll interval in ms (omit for a one-off load). */
  pollMs?: number;
}

type StatusCounts = Record<CaseStatus, number>;
const NO_COUNTS: StatusCounts = { PENDING: 0, REPORTED: 0, PRINTED: 0 };

interface UseCases {
  cases: CaseSummary[];
  /** Counts per status, regardless of the active status filter (for tab badges). */
  statusCounts: StatusCounts;
  /** Matching cases across all pages. */
  total: number;
  page: number;
  totalPages: number;
  setPage: (page: number) => void;
  loading: boolean;
  liveSearch: boolean;
  error: string | null;
  refresh: (silent?: boolean) => Promise<CaseListPage | null>;
  /** Update a visible case; the server decides placement and inclusion on refresh. */
  upsert: (c: CaseSummary) => void;
  /** Drop a case locally (after a delete). */
  remove: (id: string) => void;
}

/** Loads one page of the case list (filtered on the server) and optionally keeps it fresh by polling. */
export function useCases({
  pollMs,
  search,
  ...filters
}: UseCasesOptions = {}): UseCases {
  // Callers can pass fresh objects/arrays each render. Only changes in values reset the pager.
  const scopeKey = JSON.stringify(filters);
  const filterKey = JSON.stringify({ ...filters, search });
  const [cursor, setCursor] = useState({ filterKey, page: 1 });
  const page = cursor.filterKey === filterKey ? cursor.page : 1;
  if (cursor.filterKey !== filterKey) setCursor({ filterKey, page: 1 });

  const requestKey = `${filterKey}:${page}`;
  const [snapshot, setSnapshot] = useState<{ key: string; filterKey: string; scopeKey: string; data: CaseListPage } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const refreshRef = useRef<(silent?: boolean) => Promise<CaseListPage | null>>(async () => null);
  const previous = useRef<{ scopeKey: string; search?: string } | null>(null);

  const refresh = useCallback((silent?: boolean) => refreshRef.current(silent), []);
  const setPage = useCallback((p: number) => setCursor({ filterKey, page: Math.max(1, p) }), [filterKey]);

  const upsert = useCallback((c: CaseSummary) => {
    setSnapshot((prev) => prev && {
      ...prev,
      data: {
        ...prev.data,
        items: prev.data.items.map((row) => row.id === c.id
          ? { ...c, attachmentCount: c.attachmentCount ?? row.attachmentCount }
          : row),
      },
    });
  }, []);

  const remove = useCallback((id: string) => {
    setSnapshot((prev) => {
      if (!prev?.data.items.some((c) => c.id === id)) return prev;
      const total = Math.max(0, prev.data.total - 1);
      const totalPages = Math.max(1, Math.ceil(total / prev.data.pageSize));
      return {
        ...prev,
        data: { ...prev.data, items: prev.data.items.filter((c) => c.id !== id), total, totalPages },
      };
    });
  }, []);

  useEffect(() => {
    if (snapshot?.key === requestKey && snapshot.data.items.length === 0 && page > 1) {
      setCursor((prev) => (
        prev.filterKey === filterKey && prev.page === page
          ? { filterKey, page: Math.max(1, Math.min(page - 1, snapshot.data.totalPages)) }
          : prev
      ));
    }
  }, [filterKey, page, requestKey, snapshot]);

  useEffect(() => {
    const request = { ...JSON.parse(filterKey) as Omit<CaseListQuery, "page">, page };
    const searchOnly = previous.current?.scopeKey === scopeKey && previous.current.search !== search;
    previous.current = { scopeKey, search };
    let active: AbortController | null = null;
    const load = async (silent = false): Promise<CaseListPage | null> => {
      active?.abort();
      const current = new AbortController();
      active = current;
      try {
        const data = await listCases(request, { silent, signal: current.signal });
        if (current.signal.aborted) return null;
        if (data.page > data.totalPages) {
          setCursor((prev) => prev.filterKey === filterKey && prev.page === page
            ? { filterKey, page: data.totalPages }
            : prev);
          return null;
        }
        setSnapshot({ key: requestKey, filterKey, scopeKey, data });
        setFailure(null);
        return data;
      } catch (err) {
        if (!current.signal.aborted) setFailure({ key: requestKey, message: getErrorMessage(err) });
        return null;
      } finally {
        if (active === current) active = null;
      }
    };
    refreshRef.current = load;
    void load(searchOnly);
    const timer = pollMs ? window.setInterval(() => { if (!active) void load(true); }, pollMs) : undefined;
    return () => {
      active?.abort();
      refreshRef.current = async () => null;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [filterKey, page, pollMs, requestKey, scopeKey, search]);

  const data = snapshot?.key === requestKey ? snapshot.data : null;
  const metadata = snapshot?.filterKey === filterKey ? snapshot.data : null;
  const error = failure?.key === requestKey ? failure.message : null;
  // Keep the table stable while typing, but do not reuse rows across scope/tab/date changes or on failure.
  const liveSearch = !data && !error && snapshot?.scopeKey === scopeKey && snapshot.filterKey !== filterKey;
  const visible = data ?? (liveSearch ? snapshot.data : null);
  return {
    cases: visible?.items ?? [], statusCounts: metadata?.statusCounts ?? NO_COUNTS,
    total: metadata?.total ?? visible?.total ?? 0, page, totalPages: metadata?.totalPages ?? visible?.totalPages ?? 1, setPage,
    loading: !data && !error, liveSearch, error, refresh, upsert, remove,
  };
}
