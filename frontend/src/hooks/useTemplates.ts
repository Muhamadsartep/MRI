import { useCallback, useEffect, useRef, useState } from "react";
import { listTemplates } from "../lib/api";
import type { ReportTemplate } from "../types/case";

interface UseTemplates {
  templates: ReportTemplate[];
  reload: () => Promise<void>;
}

export function useTemplates(): UseTemplates {
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const activeRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const reload = useCallback(async () => {
    activeRef.current?.abort();
    const controller = new AbortController();
    activeRef.current = controller;
    try {
      const next = await listTemplates({ silent: true, signal: controller.signal });
      if (!controller.signal.aborted && mountedRef.current) {
        setTemplates(next);
      }
    } catch {
      /* Templates are a convenience; the editor still works without them. */
    } finally {
      if (activeRef.current === controller) activeRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void reload();
    return () => {
      mountedRef.current = false;
      activeRef.current?.abort();
      activeRef.current = null;
    };
  }, [reload]);

  return { templates, reload };
}
