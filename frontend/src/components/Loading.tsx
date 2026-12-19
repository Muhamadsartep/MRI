import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import { fullscreenLoading, requestLoading } from "../lib/loading";

export function MinimalLoader({ mode, label = "Loading…" }: { mode: "contained" | "fullscreen"; label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label || "Loading"}
      className={`app-loading app-loading--${mode} grid place-items-center`}
    >
      <div className="flex flex-col items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span className="app-loading-ring size-8" aria-hidden="true" />
        {label && <span>{label}</span>}
      </div>
    </div>
  );
}

/** Mount only when a permitted full-screen flow is pending. Cleanup also covers abandoned Suspense trees. */
export function BlockingFallback({ label = "Loading…" }: { label?: string }) {
  useLayoutEffect(() => fullscreenLoading.begin(label), [label]);
  return null;
}

export function LoadingFrame({ children }: { children: ReactNode }) {
  const blocker = useSyncExternalStore(fullscreenLoading.subscribe, fullscreenLoading.getSnapshot);
  const progress = useSyncExternalStore(requestLoading.subscribe, requestLoading.getSnapshot);
  return (
    <>
      <div className="contents" inert={blocker !== null}>{children}</div>
      {blocker !== null ? <MinimalLoader mode="fullscreen" label={blocker} /> : progress !== null && (
        <div className="app-loading-progress" role="status" aria-live="polite">
          <span className="sr-only">Loading…</span>
          <div aria-hidden="true" />
        </div>
      )}
    </>
  );
}

/** Decorative only: the native disabled button retains the action's accessible label. */
export function ButtonSpinner() {
  return <span className="app-loading-ring app-loading-ring--inline size-[14px] shrink-0" aria-hidden="true" />;
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <span className={`app-loading-skeleton block rounded ${className}`} aria-hidden="true" />;
}

export function TableSkeleton({ columns, rows = 5, label = "Loading…", colSpan }: {
  columns: number; rows?: number; label?: string; colSpan?: number;
}) {
  return Array.from({ length: rows }, (_, row) => (
    <tr key={row} aria-hidden={row === 0 ? undefined : true}>
      {Array.from({ length: columns }, (_, column) => (
        <td key={column} colSpan={columns === 1 ? colSpan : undefined} className="px-3 py-3">
          {row === 0 && column === 0 && <span role="status" aria-live="polite" className="sr-only">{label}</span>}
          <Skeleton className={`h-3 ${columns === 1 ? "w-full" : ["w-3/4", "w-2/3", "w-1/2"][column % 3]}`} />
        </td>
      ))}
    </tr>
  ));
}

export function BlockSkeleton({ lines = 3, label = "Loading…", className = "" }: {
  lines?: number; label?: string; className?: string;
}) {
  return (
    <div className={`space-y-3 ${className}`} role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton key={index} className={`h-3 ${index === 0 ? "w-1/3" : index % 2 ? "w-full" : "w-4/5"}`} />
      ))}
    </div>
  );
}
