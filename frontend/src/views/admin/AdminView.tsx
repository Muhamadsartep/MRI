import { RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ButtonSpinner } from "../../components/Loading";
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

function Overview({ health }: { health: ReturnType<typeof useSystemHealth> }) {
  // Overview totals cover every date; no case rows are needed for the badges.
  const { statusCounts, loading: casesLoading, refresh: refreshCases } = useCases({ pollMs: POLL_MS, dateFilter: ALL_DATES, countsOnly: true });

  const { data: accounting, initialLoading, error, load: refreshAccounting } = useAdminLoad(fetchAccounting);
  useAdminPolling(refreshAccounting, POLL_MS);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      await Promise.all([refreshCases(), refreshAccounting()]);
    } finally {
      setRefreshing(false);
    }
  }

  const pending = statusCounts.PENDING;
  const totalCases = statusCounts.PENDING + statusCounts.REPORTED + statusCounts.PRINTED;
  const rows = accounting ?? [];
  const payout = rows.reduce((sum, r) => sum + r.totalAmount, 0);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-label="Refresh"
          className="inline-flex shrink-0 items-center rounded-md border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          {refreshing ? <ButtonSpinner /> : <RefreshCw size={15} />}
        </button>
      </div>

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
      <div
        role="tablist"
        aria-label="Administration sections"
        className="flex gap-5 overflow-x-auto border-b border-slate-200 dark:border-slate-800"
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

      {tab === "overview" && <Overview health={health} />}
      {tab === "accounting" && <AccountingSummaryView mode="admin" />}
      {tab === "exams" && <ExamCatalogPanel />}
      {tab === "users" && <UsersPanel />}
      {tab === "audit" && <AuditPanel />}
    </div>
  );
}
