import { CloudUpload, RefreshCw } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { StatusDot } from "../../components/Badges";
import { BlockSkeleton, ButtonSpinner } from "../../components/Loading";
import { useToast } from "../../components/Toast";
import { fetchNasBackupStatus, getErrorMessage, runNasBackupNow, type NasBackupStatus } from "../../lib/api";
import { formatStamp } from "../../lib/format";
import { useAdminLoad, useAdminPolling } from "./useAdminLoad";

const IDLE_POLL_MS = 30_000;
const RUNNING_POLL_MS = 3_000;

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-words num">{children}</dd>
    </div>
  );
}

function StatusBadge({ status }: { status: NasBackupStatus }) {
  const base = "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap";
  if (!status.configured) {
    return (
      <span className={`${base} rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-700 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-300`}>
        Not Configured
      </span>
    );
  }
  if (status.running) {
    return (
      <span className={`${base} text-sky-700 dark:text-sky-300`}>
        <StatusDot tone="sky" />
        Running…
      </span>
    );
  }
  if (!status.last?.status) {
    return (
      <span className={`${base} text-slate-600 dark:text-slate-400`}>
        <StatusDot tone="slate" />
        Never run
      </span>
    );
  }
  return status.last.status === "SUCCESS" ? (
    <span className={`${base} text-emerald-700 dark:text-emerald-400`}>
      <StatusDot tone="emerald" />
      Success
    </span>
  ) : (
    <span className={`${base} text-red-600 dark:text-red-400`}>
      <StatusDot tone="red" />
      Failed
    </span>
  );
}

/** Admin overview card: NAS target, last run result and a "run now" button (see SYSTEM_ARCHITECTURE.md §6.13). */
export function NasBackupCard() {
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const wasRunning = useRef(false);

  const onStatusLoaded = useCallback((next: NasBackupStatus) => {
    // A run that was in progress just ended: tell the admin how it went.
    if (wasRunning.current && !next.running) {
      if (next.last?.status === "SUCCESS") toast.success("NAS backup completed");
      else toast.error("NAS backup failed: see the card for details");
    }
    wasRunning.current = next.running;
  }, [toast]);
  const { data: status, error, initialLoading, refreshing, load, replaceData } = useAdminLoad(fetchNasBackupStatus, onStatusLoaded);

  const running = status?.running ?? false;
  const target = status?.target;
  const checking = target?.state === "checking";
  useAdminPolling(load, starting ? null : running || checking ? RUNNING_POLL_MS : IDLE_POLL_MS);

  async function runNow() {
    setStarting(true);
    try {
      const next = await runNasBackupNow();
      wasRunning.current = true;
      replaceData(next);
      toast.success("NAS backup started");
    } catch (err) {
      toast.error(getErrorMessage(err));
      void load();
    } finally {
      setStarting(false);
    }
  }

  const last = status?.last ?? null;
  const failedSteps = last?.steps.filter((s) => !s.ok) ?? [];
  const canRun = status?.configured === true && !running && !starting;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-500 dark:text-slate-400">
          <CloudUpload size={16} className="text-slate-400" />
          NAS Backup &amp; Disaster Recovery
        </h2>
        <div className="flex items-center gap-2">
          {status && <StatusBadge status={status} />}
          <button
            type="button"
            onClick={() => void load()}
            disabled={refreshing}
            aria-label="Refresh NAS backup status"
            className="inline-flex items-center rounded-md border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {refreshing ? <ButtonSpinner /> : <RefreshCw size={14} />}
          </button>
          <button
            type="button"
            onClick={() => void runNow()}
            disabled={!canRun}
            title={status && !status.configured ? "Set NAS_BACKUP_DIR in backend/.env first" : undefined}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {starting ? <ButtonSpinner /> : <CloudUpload size={15} />}
            Run NAS Backup Now
          </button>
        </div>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">Could not refresh NAS backup status: {error}</p>}
      {initialLoading && !status && !error && <BlockSkeleton label="Loading NAS backup status…" className="max-w-xl py-1" />}

      {status && (
        <div className="grid grid-cols-1 gap-x-8 gap-y-1 md:grid-cols-2">
          <dl className="space-y-1">
            <Row label="Backup folder">
              {status.configured ? (
                <span title={status.targetDir ?? undefined}>{status.targetDir}</span>
              ) : (
                <span className="text-amber-700 dark:text-amber-300">Not Configured</span>
              )}
            </Row>
            {target && status.configured && (
              <Row label="Target health">
                <span title={target.checkedAt ? `Checked ${formatStamp(target.checkedAt)}` : undefined}>
                  {target.state === "ready" ? (target.mounted ? "Mounted and writable" : "Reachable and writable")
                    : target.state === "unmounted" ? "Not mounted"
                    : target.state === "unreachable" ? "Unavailable or not writable" : "Checking…"}
                </span>
              </Row>
            )}
            <Row label="Schedule">
              {status.scheduleActive ? (
                <>
                  <span>{status.cron}</span>
                  {status.nextRunAt && <span className="block text-xs font-normal text-slate-400">next {formatStamp(status.nextRunAt)}</span>}
                </>
              ) : (
                "Off"
              )}
            </Row>
            <Row label="DB dumps kept">{status.retentionDays} days</Row>
          </dl>
          <dl className="space-y-1">
            <Row label="Last attempt">{last?.lastRunAt ? formatStamp(last.lastRunAt) : "—"}</Row>
            <Row label="Last success">{last?.lastSuccessAt ? formatStamp(last.lastSuccessAt) : "—"}</Row>
            <Row label="Duration">{running ? "running…" : formatDuration(last?.durationMs)}</Row>
            <Row label="Database dumps">{formatBytes(last?.dbBackupSizeBytes)}</Row>
            {last?.triggeredBy && <Row label="Started by">{last.triggeredBy === "scheduler" ? "Scheduler" : last.triggeredBy.replace(/^admin:/, "")}</Row>}
          </dl>
        </div>
      )}

      {status && !status.configured && (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          Automatic NAS backup is off. Set <span className="num">NAS_BACKUP_DIR</span> to a mounted NAS folder or UNC share in{" "}
          <span className="num">backend/.env</span> and restart the server.
        </p>
      )}
      {target?.error && (
        <p role="status" className="mt-2 text-xs text-amber-700 dark:text-amber-300">{target.error}</p>
      )}

      {last?.status === "FAILED" && (
        <div role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          <p className="font-semibold">Last backup failed</p>
          {failedSteps.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 break-words">
              {failedSteps.map((s) => (
                <li key={s.name}>
                  <span className="font-medium">{s.name}:</span> {s.detail}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 break-words">{last.error}</p>
          )}
        </div>
      )}

      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        Each run backs up both PostgreSQL databases, DICOM files and app data.{" "}
        {status?.mirrorDelete ? "Mirror-delete is on: archived files may be removed when deleted at the source."
          : "The file archive is additive; source deletions are not copied to the NAS."}
      </p>
    </section>
  );
}
