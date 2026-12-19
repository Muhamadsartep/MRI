import { useCallback, useEffect, useState } from "react";
import { getErrorMessage, listExams } from "../lib/api";
import type { ExamCatalogItem } from "../types/case";

interface UseExamCatalog {
  exams: ExamCatalogItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/** Loads the exam catalog once. `includeInactive` is honoured for admins only (the server decides). */
export function useExamCatalog(includeInactive = false): UseExamCatalog {
  const [exams, setExams] = useState<ExamCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      // The Staff pickers load in the background; the Admin catalog is a primary list view.
      setExams(await listExams(includeInactive, { silent: !includeInactive }));
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [includeInactive]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { exams, loading, error, refresh };
}
