import { useState } from "react";
import type { SortState } from "../components/DataTable";
import type { CaseSortBy } from "../lib/api";
import { DEFAULT_PAGE_SIZE } from "./useCases";

export const WORKLIST_PAGE_SIZES = [10, 25, 50, 100] as const;

export function useWorklistPageSize(portal: "staff" | "doctor") {
  const key = `ris.worklist.${portal}.pageSize`;
  const [pageSize, setPageSize] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return WORKLIST_PAGE_SIZES.find((size) => String(size) === saved) ?? DEFAULT_PAGE_SIZE;
    } catch {
      return DEFAULT_PAGE_SIZE;
    }
  });
  return {
    pageSize,
    setPageSize: (next: number) => {
      const matched = WORKLIST_PAGE_SIZES.find((size) => size === next);
      if (matched === undefined) return;
      setPageSize(matched);
      try {
        localStorage.setItem(key, String(next));
      } catch {
        // The preference still works for the current visit when browser storage is unavailable.
      }
    },
  };
}

export function useWorklistSort(initial: SortState<CaseSortBy>) {
  const [sort, setSort] = useState(initial);
  return {
    sort,
    toggleSort: (key: CaseSortBy) => {
      setSort((prev) => ({
        key,
        dir: prev.key === key
          ? (prev.dir === "asc" ? "desc" : "asc")
          : (key === "receivedAt" || key === "createdAt" || key === "priority" ? "desc" : "asc"),
      }));
    },
  };
}
