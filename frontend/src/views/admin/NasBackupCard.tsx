import { CloudUpload, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { StatusDot } from "../../components/Badges";
import { BlockSkeleton, ButtonSpinner } from "../../components/Loading";
import { useToast } from "../../components/Toast";
import {
  backupArchiveDownloadUrl,
  fetchBackupHistory,
  fetchNasBackupStatus,
  getErrorMessage,
  runNasBackupNow,
  snapshotDownloadUrl,
  type NasBackupStatus,
} from "../../lib/api";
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

function shortHash(hash: string | null | undefined): string {
  if (!hash) return "—";
  return hash.length > 16 ? `${hash.slice(0, 12)}…${hash.slice(-6)}` : hash;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="shrink-0 text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="min-w-0 text-end font-medium break-words num">{children}</dd>
    </div>
  );
}

function StatusBadge({ status }: { status: NasBackupStatus }) {
  const base = "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap";
  if (!status.configured) {
    return (
      <span className={`${base} rounded-md bg-amber-50 px-2 py-0.5 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300`}>
        Target Not Configured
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

/** Admin overview card: automated backup target, snapshot history/checksums, Backup Now, and DB+data archive download. */
export function NasBackupCard() {
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const [downloadingArchive, setDownloadingArchive] = useState(false);
  const downloadCooldownRef = useRef<number | null>(null);
  const wasRunning = useRef(false);

  useEffect(() => () => {
    if (downloadCooldownRef.current !== null) window.clearTimeout(downloadCooldownRef.current);
  }, []);

  const {
    data: history,
    error: historyError,
    refreshing: historyRefreshing,
    load: loadHistory,
  } = useAdminLoad(fetchBackupHistory);

  const onStatusLoaded = useCallback((next: NasBackupStatus) => {
    if (wasRunning.current && !next.running) {
      if (next.last?.status === "SUCCESS") toast.success("Backup completed and verified");
      else toast.error("Backup failed: see the card for details");
      void loadHistory("poll");
    }
    wasRunning.current = next.running;
  }, [toast, loadHistory]);

  const { data: status, error, initialLoading, refreshing, load, replaceData } = useAdminLoad(fetchNasBackupStatus, onStatusLoaded);

  const running = status?.running ?? false;
  const target = status?.target;
  const checking = target?.state === "checking";
  useAdminPolling(load, starting ? null : running || checking ? RUNNING_POLL_MS : IDLE_POLL_MS);

  async function refreshAll() {
    await Promise.all([load(), loadHistory()]);
  }

  const last = status?.last ?? null;
  const failedSteps = last?.steps.filter((s) => !s.ok) ?? [];
  const canRun = status?.configured === true && !running && !starting;
  const snapshots = history?.snapshots ?? [];
  const recentFailedRuns = (history?.runs ?? []).filter((r) => r.status === "FAILED").slice(0, 5);

  async function runNow() {
    if (!canRun) return;
    setStarting(true);
    try {
      const next = await runNasBackupNow();
      wasRunning.current = Boolean(next.running);
      replaceData(next);
      toast.success("Backup started");
    } catch (err) {
      toast.error(getErrorMessage(err));
      void load();
    } finally {
      setStarting(false);
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
          <CloudUpload size={16} className="text-slate-400" />
          Backup &amp; Disaster Recovery
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {status && <StatusBadge status={status} />}
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={refreshing || historyRefreshing}
            aria-label="Refresh backup status"
            title="Refresh backup status"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <RefreshCw size={14} aria-hidden="true" className={refreshing || historyRefreshing ? "animate-spin" : ""} />
          </button>
          <a
            href={backupArchiveDownloadUrl()}
            download
            aria-disabled={downloadingArchive}
            onClick={(e) => {
              if (downloadingArchive) {
                e.preventDefault();
                return;
              }
              setDownloadingArchive(true);
              if (downloadCooldownRef.current !== null) window.clearTimeout(downloadCooldownRef.current);
              downloadCooldownRef.current = window.setTimeout(() => {
                downloadCooldownRef.current = null;
                setDownloadingArchive(false);
              }, 4000);
            }}
            className={`inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 ${
              downloadingArchive ? "pointer-events-none opacity-60" : ""
            }`}
          >
            {downloadingArchive ? <ButtonSpinner /> : <Download size={15} />}
            {downloadingArchive ? "Preparing archive…" : "Download DB + Data (.tar.gz)"}
          </a>
          <button
            type="button"
            onClick={() => void runNow()}
            disabled={!canRun}
            title={status && !status.configured ? "Set NAS_BACKUP_DIR or BACKUP_DIR in backend/.env first" : undefined}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
          >
            {starting ? <ButtonSpinner /> : <CloudUpload size={15} />}
            Backup Now
          </button>
        </div>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">Could not refresh backup status: {error}</p>}
      {initialLoading && !status && !error && <BlockSkeleton label="Loading backup status…" className="max-w-xl py-1" />}

      {status && (
        <div className="grid grid-cols-1 gap-x-8 gap-y-1 md:grid-cols-2">
          <dl className="space-y-1">
            <Row label="Backup target">
              {status.configured ? (
                <span title={status.targetDir ?? undefined}>
                  {status.targetMode === "nas" ? "NAS: " : "Local: "}
                  {status.targetDir}
                </span>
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
            <Row label="Retention">Last {status.retentionCount} snapshots</Row>
            <Row label="Orthanc sync">{status.orthancMode}</Row>
          </dl>
          <dl className="space-y-1">
            <Row label="Last attempt">{last?.lastRunAt ? formatStamp(last.lastRunAt) : "—"}</Row>
            <Row label="Last success">{last?.lastSuccessAt ? formatStamp(last.lastSuccessAt) : "—"}</Row>
            <Row label="Duration">{running ? "running…" : formatDuration(last?.durationMs)}</Row>
            <Row label="Snapshot size">
              {last?.totalBackupSizeBytes !== null && last?.totalBackupSizeBytes !== undefined
                ? `${formatBytes(last.totalBackupSizeBytes)} (DB ${formatBytes(last.dbBackupSizeBytes)})`
                : formatBytes(last?.dbBackupSizeBytes)}
            </Row>
            <Row label="Manifest SHA-256">
              <span title={last?.digestSha256 ?? undefined}>{shortHash(last?.digestSha256)}</span>
            </Row>
            {last?.triggeredBy && <Row label="Started by">{last.triggeredBy === "scheduler" ? "Scheduler" : last.triggeredBy.replace(/^admin:/, "")}</Row>}
          </dl>
        </div>
      )}

      {target?.error && (
        <p role="status" className="mt-2 text-xs text-amber-700 dark:text-amber-300">{target.error}</p>
      )}

      {last?.status === "FAILED" && (
        <div role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          <p className="font-semibold">Last backup failed</p>
          {failedSteps.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 ps-4 break-words">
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

      {historyError && (
        <p role="alert" className="mt-3 text-xs text-red-600 dark:text-red-400">
          Could not load backup history: {historyError}
        </p>
      )}
      {history?.snapshotScanError && (
        <p role="status" className="mt-3 text-xs text-amber-700 dark:text-amber-300">
          Could not list snapshots from target: {history.snapshotScanError}
        </p>
      )}

      {snapshots.length > 0 && (
        <div className="mt-4 border-t border-slate-200 pt-3 dark:border-slate-800">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <ShieldCheck size={14} />
            Backup History ({snapshots.length} snapshot{snapshots.length === 1 ? "" : "s"})
          </h3>
          <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
            <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
              <thead className="bg-slate-50 text-start text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
                <tr>
                  <th className="px-2.5 py-1.5 font-medium">Created</th>
                  <th className="px-2.5 py-1.5 font-medium">Files</th>
                  <th className="px-2.5 py-1.5 font-medium">Size</th>
                  <th className="px-2.5 py-1.5 font-medium">Orthanc</th>
                  <th className="px-2.5 py-1.5 font-medium">SHA-256 Digest</th>
                  <th className="px-2.5 py-1.5 font-medium">Trigger</th>
                  <th className="px-2.5 py-1.5 text-end font-medium">Archive</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {snapshots.map((snap) => (
                  <tr key={snap.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                    <td className="px-2.5 py-1.5 whitespace-nowrap num">{formatStamp(snap.createdAt)}</td>
                    <td className="px-2.5 py-1.5 num">{snap.totalFiles}</td>
                    <td className="px-2.5 py-1.5 whitespace-nowrap num" title={`DB ${formatBytes(snap.dbSizeBytes)}, Data ${formatBytes(snap.dataSizeBytes)}`}>
                      {formatBytes(snap.totalSizeBytes)}
                    </td>
                    <td className="px-2.5 py-1.5 whitespace-nowrap">
                      {snap.orthancIncluded ? "Included" : "Skipped"}
                    </td>
                    <td className="px-2.5 py-1.5 num" title={snap.digestSha256}>
                      {shortHash(snap.digestSha256)}
                    </td>
                    <td className="px-2.5 py-1.5 whitespace-nowrap">
                      {snap.triggeredBy === "scheduler" ? "Scheduler" : snap.triggeredBy.replace(/^admin:/, "")}
                    </td>
                    <td className="px-2.5 py-1.5 text-end whitespace-nowrap">
                      <a
                        href={snapshotDownloadUrl(snap.id)}
                        download
                        className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline dark:text-sky-400"
                      >
                        <Download size={12} />
                        .tar.gz
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {recentFailedRuns.length > 0 && (
        <div className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-medium text-red-600 dark:text-red-400">Recent failed runs:</span>{" "}
          {recentFailedRuns.map((r) => `${r.lastRunAt ? formatStamp(r.lastRunAt) : "unknown"} (${r.error ?? "error"})`).join(" · ")}
        </div>
      )}

      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        {status && !status.configured ? (
          <>
            Set <span className="num">NAS_BACKUP_DIR</span> or <span className="num">BACKUP_DIR</span> in{" "}
            <span className="num">backend/.env</span> for scheduled snapshots. Restore is CLI-only:{" "}
            <span className="num">scripts/restore-backup.sh</span> / <span className="num">.ps1</span>.
          </>
        ) : (
          <>
            Restore is CLI-only for safety: <span className="num">scripts/restore-backup.sh</span> (Linux) or{" "}
            <span className="num">scripts/restore-backup.ps1</span> (Windows).
          </>
        )}
      </p>
    </section>
  );
}
