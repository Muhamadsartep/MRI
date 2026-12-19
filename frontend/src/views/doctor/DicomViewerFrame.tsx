import { useEffect, useState, type ReactNode } from "react";
import { MinimalLoader } from "../../components/Loading";

const LOAD_TIMEOUT_MS = 15_000;

/** Key this component by study URL and reload generation, not just the iframe. */
export function DicomViewerFrame({ src, title, active, onRetry, children }: {
  src: string; title: string; active: boolean; onRetry: () => void; children: ReactNode;
}) {
  const [status, setStatus] = useState<"opening" | "ready" | "timeout" | "error">("opening");

  useEffect(() => {
    if (status !== "opening") return;
    const timer = window.setTimeout(() => setStatus((state) => state === "opening" ? "timeout" : state), LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  return (
    <div
      className={`@container absolute inset-0 overflow-hidden bg-black [--viewer-loading-surface:#000] ${active ? "" : "invisible"}`}
      aria-hidden={!active}
      inert={!active}
    >
      {/* Keep the iframe sized and mounted, including while loading and when attachments are open.
          On phones OHIF gets a wide virtual viewport so its toolbar remains usable. */}
      <iframe
        src={src}
        title={title}
        allow="fullscreen; clipboard-write"
        inert={status === "opening"}
        onLoad={() => setStatus("ready")}
        onError={() => setStatus("error")}
        className="absolute top-0 left-0 h-[208.33%] w-[208.33%] origin-top-left scale-[0.48] border-0 md:h-full md:w-full md:scale-100"
      />
      {status !== "opening" && children}
      {active && status === "opening" && <MinimalLoader mode="contained" label="Opening viewer…" />}
      {active && (status === "timeout" || status === "error") && (
        <div role="status" aria-live="polite" className="absolute inset-x-2 bottom-2 z-20 flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-300">
          <span>{status === "timeout" ? "The viewer is taking longer than expected." : "The viewer could not be opened."}</span>
          <button type="button" onClick={onRetry} className="rounded border border-slate-600 px-2 py-1 hover:bg-slate-800">
            Retry viewer
          </button>
        </div>
      )}
    </div>
  );
}
