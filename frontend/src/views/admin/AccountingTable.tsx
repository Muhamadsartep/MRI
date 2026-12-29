import { TableSkeleton } from "../../components/Loading";
import { formatIQD } from "../../lib/format";
import type { AccountingRow } from "../../lib/api";

interface AccountingTableProps {
  rows: AccountingRow[];
  loading: boolean;
  error: string | null;
}

const th = "bg-slate-50/80 dark:bg-slate-800/50 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400";

export function AccountingTable({ rows, loading, error }: AccountingTableProps) {
  const totals = rows.reduce(
    (acc, r) => ({
      mri: acc.mri + r.mriCount,
      ct: acc.ct + r.ctCount,
      xray: acc.xray + r.xrayCount,
      cases: acc.cases + r.totalCases,
      amount: acc.amount + r.totalAmount,
    }),
    { mri: 0, ct: 0, xray: 0, cases: 0, amount: 0 },
  );

  return (
    <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">Radiologist reports</h2>
      </div>

      {error && rows.length > 0 && <p role="alert" className="px-4 py-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {error && rows.length === 0 ? (
        <p role="alert" className="px-4 py-10 text-center text-sm text-red-600 dark:text-red-400">{error}</p>
      ) : !loading && rows.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
          No finalized reports.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm whitespace-nowrap">
            <thead className="border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className={`${th} text-start`}>Doctor</th>
                <th className={`${th} text-end`}>MRI</th>
                <th className={`${th} text-end`}>CT</th>
                <th className={`${th} text-end`}>X-Ray</th>
                <th className={`${th} text-end`}>Total reports</th>
                <th className={`${th} text-end`}>Total amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 num dark:divide-slate-800">
              {loading && <TableSkeleton columns={6} rows={3} label="Loading radiologist reports…" />}
              {rows.map((r) => (
                <tr key={r.doctorName}>
                  <td className="px-3 py-1.5 font-medium">{r.doctorName}</td>
                  <td className="px-3 py-1.5 text-end">{r.mriCount}</td>
                  <td className="px-3 py-1.5 text-end">{r.ctCount}</td>
                  <td className="px-3 py-1.5 text-end">{r.xrayCount}</td>
                  <td className="px-3 py-1.5 text-end">{r.totalCases}</td>
                  <td className="px-3 py-1.5 text-end font-semibold">{formatIQD(r.totalAmount)}</td>
                </tr>
              ))}
            </tbody>
            {!loading && <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold num dark:border-slate-700 dark:bg-slate-800/40">
              <tr>
                <td className="px-3 py-1.5">Total</td>
                <td className="px-3 py-1.5 text-end">{totals.mri}</td>
                <td className="px-3 py-1.5 text-end">{totals.ct}</td>
                <td className="px-3 py-1.5 text-end">{totals.xray}</td>
                <td className="px-3 py-1.5 text-end">{totals.cases}</td>
                <td className="px-3 py-1.5 text-end">{formatIQD(totals.amount)}</td>
              </tr>
            </tfoot>}
          </table>
        </div>
      )}
    </section>
  );
}
