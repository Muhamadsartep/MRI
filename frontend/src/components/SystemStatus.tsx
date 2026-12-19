import { useEffect, useState } from "react";
import { fetchHealth, type HealthResponse, type ServiceStatus } from "../lib/api";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; health: HealthResponse };

function Pill({ label, status }: { label: string; status: ServiceStatus | undefined }) {
  const ok = status?.ok === true;
  return (
    <li
      className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-2 text-sm dark:border-slate-800"
      title={status && !status.ok ? status.error : undefined}
    >
      <span>{label}</span>
      <span
        className={
          ok
            ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
            : "rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/40 dark:text-red-300"
        }
      >
        {ok ? "Online" : "Offline"}
      </span>
    </li>
  );
}

export function SystemStatus() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    fetchHealth({ silent: true })
      .then((health) => {
        if (!cancelled) setState({ kind: "ready", health });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({ kind: "error", message: err instanceof Error ? err.message : "Request failed" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const services = state.kind === "ready" ? state.health.services : undefined;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <h2 className="mb-3 text-sm font-semibold text-slate-500 dark:text-slate-400">System status</h2>
      {state.kind === "loading" && <p className="text-sm text-slate-500">Checking…</p>}
      {state.kind === "error" && (
        <p className="text-sm text-red-600 dark:text-red-400">Backend unreachable: {state.message}</p>
      )}
      {state.kind === "ready" && (
        <ul className="space-y-2">
          <Pill label="API" status={services?.api} />
          <Pill label="Database (PostgreSQL)" status={services?.database} />
          <Pill label="Orthanc PACS" status={services?.orthanc} />
        </ul>
      )}
    </section>
  );
}
