import { isAxiosError } from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCase, getErrorMessage } from "../lib/api";
import type { CaseRecord } from "../types/case";

/** Read the clinical payload for one open case, independently of worklist pagination. */
export function useCaseDetail(id: string | null, pollMs?: number) {
  const [detail, setDetail] = useState<{ id: string; record: CaseRecord | null; error: string | null }>();
  const active = useRef<AbortController | null>(null);

  const reload = useCallback(async (silent = false) => {
    if (!id) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    try {
      const record = await fetchCase(id, { silent, signal: request.signal });
      if (!request.signal.aborted) setDetail({ id, record, error: null });
    } catch (error) {
      if (request.signal.aborted) return;
      const status = isAxiosError(error) ? error.response?.status : undefined;
      const inaccessible = status === 401 || status === 403 || status === 404;
      setDetail((previous) => ({
        id,
        record: !inaccessible && previous?.id === id ? previous.record : null,
        error: getErrorMessage(error),
      }));
    } finally {
      if (active.current === request) active.current = null;
    }
  }, [id]);

  useEffect(() => {
    // Drop old details on open, including when reopening the same case.
    setDetail(undefined);
    if (!id) return;
    void reload();
    const timer = pollMs ? window.setInterval(() => { if (!active.current) void reload(true); }, pollMs) : undefined;
    return () => {
      active.current?.abort();
      active.current = null;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [id, pollMs, reload]);

  const replace = useCallback((record: CaseRecord) => {
    if (record.id !== id) return;
    active.current?.abort();
    setDetail((previous) => ({
      id,
      record: { ...record, attachmentCount: record.attachmentCount ?? previous?.record?.attachmentCount },
      error: null,
    }));
  }, [id]);

  return {
    record: detail?.id === id ? detail.record : null,
    error: detail?.id === id ? detail.error : null,
    reload, replace,
  };
}
