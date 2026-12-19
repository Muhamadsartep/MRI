import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage, type RequestOptions } from "../../lib/api";

type LoadMode = "initial" | "manual" | "poll";

/** Separate first-load placeholders from manual feedback. Polls never interrupt an active read. */
export function useAdminLoad<T>(request: (options: RequestOptions) => Promise<T>, onLoaded?: (data: T) => void) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const lifetime = useRef<{ active: AbortController | null } | null>(null);

  const load = useCallback(async (mode: LoadMode = "manual") => {
    const scope = lifetime.current;
    if (!scope || (mode === "poll" && scope.active)) return;
    scope.active?.abort();
    const controller = new AbortController();
    scope.active = controller;
    if (mode === "manual") setRefreshing(true);
    try {
      const next = await request({ silent: mode === "poll", signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(next);
      setError(null);
      onLoaded?.(next);
    } catch (err) {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    } finally {
      if (scope.active === controller) scope.active = null;
      if (!controller.signal.aborted) {
        setInitialLoading(false);
        if (mode === "manual") setRefreshing(false);
      }
    }
  }, [request, onLoaded]);

  useEffect(() => {
    const scope: { active: AbortController | null } = { active: null };
    lifetime.current = scope;
    void load("initial");
    return () => {
      scope.active?.abort();
      lifetime.current = null;
    };
  }, [load]);

  /** Apply a mutation result without allowing an older read to overwrite it. */
  const replaceData = useCallback((next: T) => {
    const scope = lifetime.current;
    if (!scope) return;
    scope.active?.abort();
    scope.active = null;
    setData(next);
    setError(null);
    setInitialLoading(false);
    setRefreshing(false);
  }, []);

  return { data, error, initialLoading, refreshing, load, replaceData };
}

export function useAdminPolling(load: (mode: LoadMode) => Promise<void>, interval: number | null) {
  useEffect(() => {
    if (interval === null) return;
    const timer = window.setInterval(() => void load("poll"), interval);
    return () => window.clearInterval(timer);
  }, [load, interval]);
}
