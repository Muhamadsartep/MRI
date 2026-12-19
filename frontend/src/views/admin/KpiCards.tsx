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
    <div className="min-w-0 px-4 py-2.5">
      <p className="truncate text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">{label}</p>
      {value === null ? (
        <div className="flex h-[30px] items-center" aria-busy="true">
          <Skeleton className="h-4 w-16 max-w-full" />
        </div>
      ) : (
        <p className="num mt-0.5 truncate text-xl font-semibold text-slate-900 dark:text-slate-100">{value}</p>
      )}
    </div>
  );
}

export function KpiCards({ totalCases, pendingCases, completedReports, totalPayout }: KpiCardsProps) {
  return (
    <div className="grid grid-cols-2 divide-x divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white lg:grid-cols-4 lg:divide-y-0 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      <Stat label="Studies" value={totalCases?.toLocaleString("en-US") ?? null} />
      <Stat label="Pending" value={pendingCases?.toLocaleString("en-US") ?? null} />
      <Stat label="Finalized" value={completedReports?.toLocaleString("en-US") ?? null} />
      <Stat label="Radiologist payout" value={totalPayout === null ? null : formatIQD(totalPayout)} />
    </div>
  );
}
