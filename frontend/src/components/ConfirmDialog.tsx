import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Modal } from "./Modal";

export interface ConfirmOptions {
  title: string;
  /** One short sentence. Omit when the title says it all. */
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" colours the confirm button red (irreversible actions). */
  tone?: "primary" | "danger";
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/** Promise-based replacement for window.confirm(): `if (!(await confirm({ title: "…" }))) return;` */
export function useConfirm(): Confirm {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error("useConfirm must be used inside <ConfirmProvider>");
  return ctx;
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);

  const confirm = useCallback<Confirm>((options) => {
    // A second request while one is open cancels the first.
    current.current?.resolve(false);
    return new Promise<boolean>((resolve) => {
      const p = { ...options, resolve };
      current.current = p;
      setPending(p);
    });
  }, []);

  const settle = useCallback((ok: boolean) => {
    current.current?.resolve(ok);
    current.current = null;
    setPending(null);
  }, []);

  const api = useMemo(() => confirm, [confirm]);

  return (
    <ConfirmContext.Provider value={api}>
      {children}
      {pending && (
        <Modal
          title={pending.title}
          widthClass="max-w-sm"
          onClose={() => settle(false)}
          footer={
            <>
              <button
                type="button"
                onClick={() => settle(false)}
                className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {pending.cancelLabel ?? "Cancel"}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => settle(true)}
                className={`rounded-md px-3 py-1.5 text-sm font-semibold text-white ${
                  pending.tone === "danger" ? "bg-red-600 hover:bg-red-700" : "bg-sky-600 hover:bg-sky-700"
                }`}
              >
                {pending.confirmLabel ?? "Confirm"}
              </button>
            </>
          }
        >
          {pending.message && <p className="text-sm text-slate-600 dark:text-slate-400">{pending.message}</p>}
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}
