import { DatabaseBackup, Download, HardDrive, RefreshCw, Server } from "lucide-react";
import type { ReactNode } from "react";
import { StatusDot } from "../../components/Badges";
import { ButtonSpinner, Skeleton } from "../../components/Loading";
import { backupDownloadUrl, fetchSystemStats } from "../../lib/api";
import { useAdminLoad, useAdminPolling } from "./useAdminLoad";

const POLL_MS = 30_000;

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

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function Pill({ ok, label }: { ok: boolean; label?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
        ok ? "text-slate-600 dark:text-slate-400" : "text-red-600 dark:text-red-400"
      }`}
    >
      <StatusDot tone={ok ? "emerald" : "red"} />
      {label ?? (ok ? "Online" : "Offline")}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="text-right font-medium num">{children}</dd>
    </div>
  );
}

function Panel({ icon, title, status, children }: { icon: ReactNode; title: string; status?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <span className="text-slate-400">{icon}</span>
          {title}
        </h3>
        {status}
      </div>
      <dl className="space-y-1">{children}</dl>
    </div>
  );
}

export function useSystemHealth() {
  const { data: stats, error, initialLoading, refreshing, load } = useAdminLoad(fetchSystemStats);
  useAdminPolling(load, POLL_MS);
  return { stats, error, initialLoading, refreshing, load };
}

/** Admin overview card: service status, PACS counts, disk usage and the database backup download. */
export function SystemHealthCard({ stats, error, initialLoading, refreshing, load }: ReturnType<typeof useSystemHealth>) {
  const disk = stats?.disk ?? null;
  const usedPct = disk && disk.totalBytes > 0 ? Math.round(((disk.totalBytes - disk.freeBytes) / disk.totalBytes) * 100) : null;
  const lowDisk = disk !== null && (disk.freeBytes < 5 * 1024 ** 3 || (usedPct !== null && usedPct >= 90));

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-500 dark:text-slate-400">System</h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            disabled={refreshing}
            aria-label="Refresh system health"
            className="inline-flex items-center rounded-md border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {refreshing ? <ButtonSpinner /> : <RefreshCw size={14} />}
          </button>
          <a
            href={backupDownloadUrl()}
            download
            title="Download portable JSON metadata snapshot (excludes attachments, signatures and DICOM binaries)"
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Download size={15} />
            Export JSON
          </a>
        </div>
      </div>

      {error && <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">Could not refresh system stats: {error}</p>}
      {initialLoading && !stats && !error && (
        <div role="status" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <span className="sr-only">Loading system health…</span>
          {["database", "pacs", "storage", "app"].map((panel) => (
            <div key={panel} className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
          ))}
        </div>
      )}

      {stats && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <Panel
            icon={<DatabaseBackup size={16} />}
            title="Database"
            status={<Pill ok={stats.database.ok} />}
          >
            {stats.database.ok ? (
              <>
                <Row label="Engine">{stats.database.version || "PostgreSQL"}</Row>
                <Row label="Size">{formatBytes(stats.database.sizeBytes)}</Row>
                <Row label="Latency">{stats.database.latencyMs} ms</Row>
              </>
            ) : (
              <p className="text-xs break-words text-red-600 dark:text-red-400">{stats.database.error}</p>
            )}
          </Panel>

          <Panel icon={<Server size={16} />} title="Orthanc PACS" status={<Pill ok={stats.orthanc.ok} />}>
            {stats.orthanc.ok ? (
              <>
                <Row label="Version">{stats.orthanc.version ?? "—"}</Row>
                <Row label="Studies">{stats.orthanc.studies.toLocaleString("en-US")}</Row>
                <Row label="Instances">{stats.orthanc.instances.toLocaleString("en-US")}</Row>
              </>
            ) : (
              <p className="text-xs break-words text-red-600 dark:text-red-400">{stats.orthanc.error}</p>
            )}
          </Panel>

          <Panel icon={<HardDrive size={16} />} title="Storage" status={lowDisk ? <Pill ok={false} label="Low space" /> : undefined}>
            <Row label="Imaging data">
              <span title={stats.storage.exists ? stats.storage.path : "Folder not visible to the backend; using Orthanc's figure"}>
                {stats.storage.partial ? "≥ " : ""}
                {formatBytes(stats.storage.effectiveBytes)}
              </span>
            </Row>
            {stats.storage.exists && <Row label="Files">{stats.storage.files.toLocaleString("en-US")}</Row>}
            {disk ? (
              <>
                <Row label="Free on disk">
                  <span className={lowDisk ? "text-red-600 dark:text-red-400" : ""}>
                    {formatBytes(disk.freeBytes)} <span className="text-slate-400">of {formatBytes(disk.totalBytes)}</span>
                  </span>
                </Row>
                {usedPct !== null && (
                  <div
                    role="progressbar"
                    aria-label="Disk used"
                    aria-valuenow={usedPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
                  >
                    <div
                      className={`h-full rounded-full ${lowDisk ? "bg-red-500" : usedPct >= 75 ? "bg-amber-500" : "bg-emerald-500"}`}
                      style={{ width: `${usedPct}%` }}
                    />
                  </div>
                )}
              </>
            ) : (
              <Row label="Free on disk">—</Row>
            )}
          </Panel>

          <Panel icon={<Server size={16} />} title="Application" status={<Pill ok label={stats.app.environment} />}>
            <Row label="Uptime">{formatUptime(stats.app.uptimeSeconds)}</Row>
            <Row label="Memory">{formatBytes(stats.app.memoryRssBytes)}</Row>
            <Row label="Node">{stats.app.node}</Row>
          </Panel>
        </div>
      )}

      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        Backup is a JSON export of the database (no passwords). DICOM images are not included: back up the Orthanc
        storage folder separately.
      </p>
    </section>
  );
}
