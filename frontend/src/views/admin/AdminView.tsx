import { RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useSearchParams } from "react-router-dom";
import { useCases } from "../../hooks/useCases";
import { fetchAccounting } from "../../lib/api";
import { ALL_DATES } from "../../lib/dateFilter";
import { AccountingSummaryView } from "./AccountingSummaryView";
import { AccountingTable } from "./AccountingTable";
import { AuditPanel } from "./AuditPanel";
import { BrandingCard } from "./BrandingCard";
import { ExamCatalogPanel } from "./ExamCatalogPanel";
import { KpiCards } from "./KpiCards";
import { NasBackupCard } from "./NasBackupCard";
import { SettingsCard } from "./SettingsCard";
import { SystemHealthCard, useSystemHealth } from "./SystemHealthCard";
import { useAdminLoad, useAdminPolling } from "./useAdminLoad";
import { UsersPanel } from "./UsersPanel";

const POLL_MS = 15_000;

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "accounting", label: "Accounting" },
  { id: "exams", label: "Exam catalog" },
  { id: "users", label: "Users" },
  { id: "audit", label: "Audit log" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function isTab(v: string | null): v is TabId {
  return TABS.some((t) => t.id === v);
}

function Overview({
  health,
  refreshRef,
  onRefreshingChange,
}: {
  health: ReturnType<typeof useSystemHealth>;
  refreshRef: MutableRefObject<(() => Promise<void>) | null>;
  onRefreshingChange: (busy: boolean) => void;
}) {
  // Overview totals cover every date; no case rows are needed for the badges.
  const { statusCounts, loading: casesLoading, refresh: refreshCases } = useCases({ pollMs: POLL_MS, dateFilter: ALL_DATES, countsOnly: true });

  const { data: accounting, initialLoading, error, load: refreshAccounting } = useAdminLoad(fetchAccounting);
  useAdminPolling(refreshAccounting, POLL_MS);

  const refresh = useCallback(async () => {
    onRefreshingChange(true);
    try {
      await Promise.all([refreshCases(), refreshAccounting()]);
    } finally {
      onRefreshingChange(false);
    }
  }, [onRefreshingChange, refreshCases, refreshAccounting]);

  useEffect(() => {
    refreshRef.current = refresh;
    return () => {
      refreshRef.current = null;
      onRefreshingChange(false);
    };
  }, [refresh, refreshRef, onRefreshingChange]);

  const pending = statusCounts.PENDING;
  const totalCases = statusCounts.PENDING + statusCounts.REPORTED + statusCounts.PRINTED;
  const rows = accounting ?? [];
  const payout = rows.reduce((sum, r) => sum + r.totalAmount, 0);

  return (
    <div className="space-y-4">
      <KpiCards
        totalCases={casesLoading ? null : totalCases}
        pendingCases={casesLoading ? null : pending}
        completedReports={casesLoading ? null : totalCases - pending}
        totalPayout={initialLoading ? null : payout}
      />

      <AccountingTable rows={rows} loading={initialLoading} error={error} />

      <SystemHealthCard {...health} />

      <NasBackupCard />

      <SettingsCard />

      <BrandingCard />
    </div>
  );
}

export function AdminView() {
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab: TabId = isTab(requested) ? requested : "overview";
  const health = useSystemHealth();
  const defaultsActive = health.stats?.defaultCredentialsActive;
  const overviewRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const [overviewRefreshing, setOverviewRefreshing] = useState(false);

  function selectTab(id: TabId) {
    setParams(id === "overview" ? {} : { tab: id }, { replace: true });
  }

  return (
    <div className="mx-auto w-full max-w-[96rem] space-y-4 p-3 sm:p-4">
      {defaultsActive === true && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <p><strong>Default credentials detected.</strong> Rotate any seeded account passwords and the default database password before clinical use.</p>
        </div>
      )}
      <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800">
        <div
          role="tablist"
          aria-label="Administration sections"
          className="flex gap-5 overflow-x-auto"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => selectTab(t.id)}
              className={`-mb-px shrink-0 border-b-2 px-0.5 pb-2 text-sm font-medium whitespace-nowrap ${
                tab === t.id
                  ? "border-sky-600 text-slate-900 dark:text-slate-100"
                  : "border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === "overview" && (
          <button
            type="button"
            onClick={() => void overviewRefreshRef.current?.()}
            disabled={overviewRefreshing}
            aria-label="Refresh"
            title="Refresh"
            className="mb-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <RefreshCw size={15} aria-hidden="true" className={overviewRefreshing ? "animate-spin" : ""} />
          </button>
        )}
      </div>

      {tab === "overview" && (
        <Overview health={health} refreshRef={overviewRefreshRef} onRefreshingChange={setOverviewRefreshing} />
      )}
      {tab === "accounting" && <AccountingSummaryView mode="admin" />}
      {tab === "exams" && <ExamCatalogPanel />}
      {tab === "users" && <UsersPanel />}
      {tab === "audit" && <AuditPanel />}
    </div>
  );
}
