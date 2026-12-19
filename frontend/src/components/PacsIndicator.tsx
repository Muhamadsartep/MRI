import { useEffect, useState } from "react";
import { fetchHealth, type HealthResponse } from "../lib/api";
import { StatusDot } from "./Badges";

const POLL_MS = 30_000;

type State = { kind: "checking" } | { kind: "ready"; health: HealthResponse } | { kind: "unreachable" };

/** Live connection dot for the PACS (Orthanc): green = reachable, red = down, grey = backend not answering. */
export function PacsIndicator() {
  const [state, setState] = useState<State>({ kind: "checking" });

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      fetchHealth({ silent: true })
        .then((health) => {
          if (!cancelled) setState({ kind: "ready", health });
        })
        .catch(() => {
          if (!cancelled) setState({ kind: "unreachable" });
        });
    };
    check();
    const timer = setInterval(check, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  let tone: "emerald" | "red" | "slate" = "slate";
  let text = "PACS";
  let title = "Checking PACS connection…";
  if (state.kind === "unreachable") {
    title = "Server not responding";
  } else if (state.kind === "ready") {
    const orthanc = state.health.services.orthanc;
    tone = orthanc.ok ? "emerald" : "red";
    title = orthanc.ok ? "PACS (Orthanc) connected" : `PACS (Orthanc) offline: ${orthanc.error}`;
    if (!orthanc.ok) text = "PACS offline";
  }

  return (
    <span
      role="status"
      title={title}
      className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-800 dark:text-slate-400"
    >
      <StatusDot tone={tone} />
      <span className={tone === "red" ? "text-red-600 dark:text-red-400" : ""}>{text}</span>
    </span>
  );
}
