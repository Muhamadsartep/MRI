import { AlertTriangle, X } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

type ToastKind = "success" | "warning" | "error";

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  sticky?: boolean;
}

interface ToastOptions {
  /** Keep visible until the user manually dismisses it. */
  sticky?: boolean;
}

interface ToastApi {
  /** Short confirmation of a completed action. Keep it to a few words. */
  success: (message: string) => void;
  warning: (message: string, options?: ToastOptions) => void;
  error: (message: string, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

const MAX_VISIBLE = 4;

/** Status strip: compact, hairline, bottom-left; warnings/errors stay longer or until manually dismissed. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string, options?: ToastOptions) => {
      const id = nextId.current++;
      const sticky = options?.sticky ?? false;
      setToasts((prev) => {
        if (prev.some((t) => t.message === message && t.kind === kind)) return prev;
        return [...prev, { id, kind, message, sticky }].slice(-MAX_VISIBLE);
      });
      if (!sticky) {
        const timeoutMs = kind === "error" ? 8000 : kind === "warning" ? 12000 : 2500;
        setTimeout(() => dismiss(id), timeoutMs);
      }
    },
    [dismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (m) => push("success", m),
      warning: (m, opts) => push("warning", m, opts),
      error: (m, opts) => push("error", m, opts),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-3 left-3 z-[100] flex w-[calc(100vw-1.5rem)] max-w-md flex-col gap-2"
      >
        {toasts.map((t) => {
          const isAlert = t.kind === "error" || t.kind === "warning";
          const borderCls =
            t.kind === "error"
              ? "border-l-red-500 border-red-200 bg-white text-slate-800 dark:border-slate-700 dark:border-l-red-500 dark:bg-slate-900 dark:text-slate-200"
              : t.kind === "warning"
                ? "border-l-amber-500 border-amber-300 bg-amber-50 text-amber-950 shadow-md dark:border-amber-700/70 dark:border-l-amber-400 dark:bg-amber-950/90 dark:text-amber-100"
                : "border-l-emerald-500 border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300";

          return (
            <div
              key={t.id}
              role={isAlert ? "alert" : "status"}
              className={`pointer-events-auto flex items-start gap-2 rounded-lg border border-l-4 px-3 py-2 text-xs ${borderCls}`}
            >
              {t.kind === "warning" && (
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              )}
              <p className="min-w-0 flex-1 leading-relaxed font-medium break-words">{t.message}</p>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label="Dismiss"
                className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
