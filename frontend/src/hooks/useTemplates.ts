import { useCallback, useEffect, useState } from "react";
import { listTemplates } from "../lib/api";
import type { ReportTemplate } from "../types/case";

interface UseTemplates {
  templates: ReportTemplate[];
  reload: () => Promise<void>;
}

export function useTemplates(): UseTemplates {
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);

  const reload = useCallback(async () => {
    try {
      setTemplates(await listTemplates({ silent: true }));
    } catch {
      /* Templates are a convenience; the editor still works without them. */
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { templates, reload };
}
