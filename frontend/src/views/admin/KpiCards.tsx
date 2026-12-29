import { Skeleton } from "../../components/Loading";
import { formatIQD } from "../../lib/format";

interface KpiCardsProps {
  totalCases: number | null;
  pendingCases: number | null;
  completedReports: number | null;
  totalPayout: number | null;
}

function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="min-w-0 rounded-lg border border-slate-200 bg-white px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900">
      <p className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
      {value === null ? (
        <div className="mt-1 flex h-[28px] items-center" aria-busy="true">
          <Skeleton className="h-4 w-16 max-w-full" />
        </div>
      ) : (
        <p className="num mt-1 truncate text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">{value}</p>
      )}
    </div>
  );
}

export function KpiCards({ totalCases, pendingCases, completedReports, totalPayout }: KpiCardsProps) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Studies" value={totalCases?.toLocaleString("en-US") ?? null} />
      <Stat label="Pending" value={pendingCases?.toLocaleString("en-US") ?? null} />
      <Stat label="Finalized" value={completedReports?.toLocaleString("en-US") ?? null} />
      <Stat label="Radiologist payout" value={totalPayout === null ? null : formatIQD(totalPayout)} />
    </div>
  );
}
