import { Printer } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BlockSkeleton, ButtonSpinner } from "../../components/Loading";
import { Modal } from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useCaseDetail } from "../../hooks/useCaseDetail";
import { getErrorMessage, markPrinted } from "../../lib/api";
import { A4Report } from "./A4Report";

interface PrintPreviewModalProps {
  caseId: string;
  onClose: () => void;
  onPrinted: () => void;
}

/** Width of an A4 sheet at 96dpi (210mm). */
const A4_PX = 794;

/**
 * Screen-only preview: scales the fixed-size A4 sheet down (never up) to fit the
 * available width. The real print copy is a separate portal and is unaffected.
 */
function FitToWidth({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [height, setHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      const cs = getComputedStyle(o);
      const available = o.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      setScale(Math.min(1, available / A4_PX));
      setHeight(i.offsetHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={outer} className="overflow-hidden rounded-lg bg-slate-200 p-2 sm:p-4 dark:bg-slate-950">
      <div className="mx-auto" style={{ width: A4_PX * scale, height: height === null ? undefined : height * scale }}>
        <div
          ref={inner}
          className="w-[210mm] origin-top-left ring-1 ring-slate-300"
          style={{ transform: `scale(${scale})` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function PrintPreviewModal({ caseId, onClose, onPrinted }: PrintPreviewModalProps) {
  const toast = useToast();
  const { record: current, error, reload, replace } = useCaseDetail(caseId);
  const [busy, setBusy] = useState(false);

  async function handlePrint() {
    if (!current) return;
    setBusy(true);
    try {
      let latest = current;
      if (current.status !== "PRINTED") {
        latest = await markPrinted(current.id);
        replace(latest);
        onPrinted();
      }
      // Let React commit before the print snapshot is taken.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      window.print();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        title="Official report preview"
        onClose={onClose}
        widthClass="max-w-[900px]"
        footer={
          <>
            <span className="mr-auto hidden text-xs text-slate-400 sm:inline">
              {current && (current.status === "PRINTED" ? "Already marked as printed." : "Printing marks this case as PRINTED.")}
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => void handlePrint()}
              disabled={busy || !current}
              className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
            >
              {busy ? <ButtonSpinner /> : <Printer size={16} />}
              <span className="hidden sm:inline">Print Official Report</span>
              <span className="sm:hidden">Print</span>
            </button>
          </>
        }
      >
        {/* On-screen preview: a sheet of A4 paper on a grey desk */}
        {error ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error} <button type="button" className="underline" onClick={() => void reload()}>Retry</button>
          </p>
        ) : current ? <FitToWidth>
          <A4Report caseRecord={current} />
        </FitToWidth> : (
          <BlockSkeleton label="Loading report…" className="min-h-56" />
        )}
      </Modal>

      {/* Print-only copy, mounted outside #root so print CSS can show it alone. */}
      {current && createPortal(
        <div className="print-root">
          <A4Report caseRecord={current} />
        </div>,
        document.body,
      )}
    </>
  );
}
