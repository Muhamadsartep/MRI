import { Download, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { PaymentBadge, SourceBadge } from "../../components/Badges";
import { Skeleton, TableSkeleton } from "../../components/Loading";
import { Field, formatIqd, inputCls } from "../../components/PricingFields";
import { useToast } from "../../components/Toast";
import { downloadCsv } from "../../lib/csv";
import { clinicDay } from "../../lib/dateFilter";
import {
  fetchAccountingSummary,
  getErrorMessage,
  type AccountingSummary,
  type PaymentFilter,
  type SummaryQuery,
} from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import type { Modality, PaymentStatus } from "../../types/case";

const MODALITY_OPTIONS: Modality[] = ["MRI", "CT", "XRAY"];
const PAYMENT_OPTIONS: PaymentStatus[] = ["PAID", "PARTIAL", "UNPAID"];
/** Case rows rendered on screen; the CSV always has every row. */
const ROW_LIMIT = 300;

const th = "bg-slate-50/80 dark:bg-slate-800/50 px-3 py-1.5 text-start text-[11px] font-semibold tracking-wide whitespace-nowrap text-slate-500 uppercase dark:text-slate-400";
const thR = `${th} text-end`;
const td = "px-3 py-1.5 whitespace-nowrap";
const tdR = `${td} text-end num`;
const card = "rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900";
const kpiGrid = "grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6";

function daysAgo(n: number, now = new Date()): string {
  return clinicDay(new Date(now.getTime() - n * 86_400_000));
}

function Kpi({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return (
    <div className={`${card} p-3 sm:p-4`}>
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`mt-1 text-lg font-semibold tracking-tight num sm:text-xl ${tone}`}>{value}</p>
    </div>
  );
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className={`${card} overflow-hidden`}>
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

interface AccountingSummaryViewProps {
  /** "admin": any date range, filters, commission and referral export. "staff": today's shift only. */
  mode: "admin" | "staff";
}

export function AccountingSummaryView({ mode }: AccountingSummaryViewProps) {
  const toast = useToast();
  const admin = mode === "admin";
  const [from, setFrom] = useState(() => daysAgo(29));
  const [to, setTo] = useState(() => clinicDay());
  const [modality, setModality] = useState<Modality | "">("");
  const [referringDoctor, setReferringDoctor] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<PaymentFilter>("");
  const [commissionPct, setCommissionPct] = useState("");

  const [applied, setApplied] = useState<SummaryQuery>(() => (admin ? { from: daysAgo(29), to: clinicDay() } : {}));
  const [data, setData] = useState<AccountingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetchAccountingSummary(applied, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [applied, tick]);

  const dateOrderInvalid = Boolean(admin && from && to && from > to);

  const apply = useCallback(
    (next: Partial<{ from: string; to: string; referringDoctor: string; paymentStatus: PaymentFilter }> = {}) => {
      const f = next.from ?? from;
      const t = next.to ?? to;
      if (f && t && f > t) return;
      const r = next.referringDoctor ?? referringDoctor;
      const p = next.paymentStatus ?? paymentStatus;
      setApplied({ from: f, to: t, modality, referringDoctor: r.trim(), paymentStatus: p });
    },
    [from, to, modality, referringDoctor, paymentStatus],
  );

  function preset(days: number | "month") {
    const now = new Date();
    const t = clinicDay(now);
    const f = days === "month" ? `${t.slice(0, 7)}-01` : daysAgo(days, now);
    setFrom(f);
    setTo(t);
    apply({ from: f, to: t });
  }

  const pct = Number(commissionPct);
  const commissionInvalid = admin && commissionPct.trim() !== "" && (!Number.isFinite(pct) || pct <= 0 || pct > 100);
  const commissionOn = admin && !commissionInvalid && commissionPct.trim() !== "";
  const commission = (collected: number) => Math.round((collected * pct) / 100);

  const rangeLabel = useMemo(() => {
    if (!data) return "";
    if (!data.range.from && !data.range.to) return data.range.scope === "today" ? `Today · ${clinicDay()}` : "All dates";
    const first = data.range.from ? clinicDay(new Date(data.range.from)) : "…";
    if (data.range.scope === "today") return `Today · ${first}`;
    const last = data.range.to ? clinicDay(new Date(data.range.to)) : "…";
    return `${first} → ${last}`;
  }, [data]);

  function csvRangeSlug(): string {
    if (!data) return clinicDay();
    if (data.range.scope === "today") return `today_${clinicDay()}`;
    const first = data.range.from ? clinicDay(new Date(data.range.from)) : "start";
    const last = data.range.to ? clinicDay(new Date(data.range.to)) : "end";
    return `${first}_${last}${data.truncated ? "-truncated" : ""}`;
  }

  function exportCases() {
    if (!data || error) return;
    if (data.truncated) {
      toast.warning("Exported the first 5,000 cases only. Narrow the date range for complete totals.");
    }
    downloadCsv(`accounting-${csvRangeSlug()}.csv`, [
      [
        "Date",
        "Patient",
        "Patient ID",
        "Modality",
        "Exam",
        "Referring doctor",
        "Price",
        "Discount",
        "Net",
        "Paid",
        "Balance due",
        "Payment",
        "Source",
        "Status",
      ],
      ...data.cases.map((c) => [
        formatDateTime(c.createdAt),
        c.patientName,
        c.patientCode,
        c.modality,
        c.studyDescription?.trim() || c.bodyPart,
        c.referringDoctor,
        c.price,
        c.discount,
        c.finalPrice,
        c.paidAmount,
        c.remainingBalance,
        c.paymentStatus,
        c.source === "DICOM_PUSH" ? "DICOM PUSH" : "ZIP",
        c.status === "PENDING" ? "PENDING" : "SIGNED & LOCKED",
      ]),
    ]);
  }

  function exportReferrals() {
    if (!data || error) return;
    if (data.truncated) {
      toast.warning("Exported referrals for the first 5,000 cases only. Narrow the date range for complete totals.");
    }
    downloadCsv(`referrals-${csvRangeSlug()}.csv`, [
      [
        "Referring doctor",
        "Cases",
        "Gross",
        "Discount",
        "Net revenue",
        "Net collected",
        "Balance due",
        ...(commissionOn ? [`Commission ${pct}% of collected`] : []),
      ],
      ...data.byReferringDoctor.map((r) => [
        r.referringDoctor,
        r.cases,
        r.grossAmount,
        r.totalDiscount,
        r.netRevenue,
        r.netCollected,
        r.remainingBalance,
        ...(commissionOn ? [commission(r.netCollected)] : []),
      ]),
    ]);
  }

  const s = data?.summary;
  const referrals = data?.byReferringDoctor ?? [];
  const refreshing = loading && (data !== null || tick > 0);

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {admin
            ? "Revenue, referring-doctor referrals and unpaid cases for any period."
            : "Cases registered during today's shift."}
          {rangeLabel && <span className="ms-1 font-medium text-slate-700 dark:text-slate-300">{rangeLabel}</span>}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTick((n) => n + 1)}
            disabled={refreshing}
            aria-label="Refresh"
            title="Refresh"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <RefreshCw size={16} aria-hidden="true" className={refreshing ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            onClick={exportCases}
            disabled={!data || data.cases.length === 0 || Boolean(error)}
            className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-3 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download size={15} />
            Export CSV
          </button>
        </div>
      </div>

      {admin && (
        <form
          className={`${card} space-y-3 p-3 sm:p-4`}
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
            <Field label="From">
              <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
            </Field>
            <Field label="To">
              <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Modality">
              <select value={modality} onChange={(e) => setModality(e.target.value as Modality | "")} className={inputCls}>
                <option value="">All</option>
                {MODALITY_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Payment">
              <select
                value={paymentStatus}
                onChange={(e) => setPaymentStatus(e.target.value as PaymentFilter)}
                className={inputCls}
              >
                <option value="">All</option>
                <option value="OUTSTANDING">Balance due (unpaid + partial)</option>
                {PAYMENT_OPTIONS.map((p) => (
                  <option key={p} value={p}>
                    {p.charAt(0) + p.slice(1).toLowerCase()}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Referring doctor" className="col-span-2 md:col-span-1">
              <input
                value={referringDoctor}
                onChange={(e) => setReferringDoctor(e.target.value)}
                placeholder="Exact name"
                className={inputCls}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={dateOrderInvalid}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              Apply filters
            </button>
            <button
              type="button"
              disabled={dateOrderInvalid}
              onClick={() => {
                setPaymentStatus("OUTSTANDING");
                apply({ paymentStatus: "OUTSTANDING" });
              }}
              className="rounded-md bg-red-50 px-3 py-1.5 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/20"
            >
              Balance due only
            </button>
            <div className="inline-flex flex-wrap items-center rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-800/80">
              {(
                [
                  ["Today", 0],
                  ["7 days", 6],
                  ["30 days", 29],
                  ["This month", "month"],
                ] as const
              ).map(([label, v]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => preset(v)}
                  className="rounded-md px-2.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-white hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {dateOrderInvalid && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              From date cannot be after To date.
            </p>
          )}
        </form>
      )}

      {error && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-500/10 dark:text-red-300">
          {error}
          {data ? " (Showing previous results below; CSV export disabled until resolved.)" : ""}
        </p>
      )}
      {data?.truncated && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          List truncated. Narrow the date range for exact totals.
        </p>
      )}

      {!data && loading && (
        <>
          <div className={kpiGrid} aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className={`${card} space-y-2 p-3 sm:p-4`}>
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-5 w-3/4" />
              </div>
            ))}
          </div>
          <Section title="By modality">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                <TableSkeleton columns={7} rows={3} label="Loading accounting summary…" />
              </tbody>
            </table>
          </Section>
        </>
      )}

      {s && data && (
        <>
          <div className={kpiGrid}>
            <Kpi label="Total cases" value={s.totalCases.toLocaleString("en-US")} />
            <Kpi label="Gross" value={formatIqd(s.grossAmount)} />
            <Kpi label="Discounts" value={formatIqd(s.totalDiscount)} tone="text-amber-600 dark:text-amber-400" />
            <Kpi label="Net revenue" value={formatIqd(s.netRevenue)} />
            <Kpi label="Paid" value={formatIqd(s.paidAmount)} tone="text-emerald-600 dark:text-emerald-400" />
            <Kpi label="Balance due" value={formatIqd(s.remainingBalance)} tone="text-red-600 dark:text-red-400" />
          </div>

          <Section title="By modality">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={th}>Modality</th>
                    <th className={thR}>Cases</th>
                    <th className={thR}>Gross</th>
                    <th className={thR}>Discount</th>
                    <th className={thR}>Net</th>
                    <th className={thR}>Paid</th>
                    <th className={thR}>Balance due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {data.byModality.map((m) => (
                    <tr key={m.modality}>
                      <td className={`${td} font-medium`}>{m.modality}</td>
                      <td className={tdR}>{m.cases}</td>
                      <td className={tdR}>{formatIqd(m.grossAmount)}</td>
                      <td className={tdR}>{formatIqd(m.totalDiscount)}</td>
                      <td className={tdR}>{formatIqd(m.netRevenue)}</td>
                      <td className={tdR}>{formatIqd(m.paidAmount)}</td>
                      <td className={tdR}>{formatIqd(m.remainingBalance)}</td>
                    </tr>
                  ))}
                  {data.byModality.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                        No cases in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Section>

          <Section
            title="Referring doctors"
            action={
              <div className="flex items-center gap-2">
                {admin && (
                  <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    Commission
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      inputMode="decimal"
                      value={commissionPct}
                      onChange={(e) => setCommissionPct(e.target.value)}
                      placeholder="0"
                      aria-label="Commission percent"
                      aria-invalid={commissionInvalid}
                      className={`w-16 rounded-md border bg-white px-2 py-1 text-end text-sm dark:bg-slate-950 ${
                        commissionInvalid ? "border-red-500" : "border-slate-300 dark:border-slate-700"
                      }`}
                    />
                    %
                  </label>
                )}
                {commissionInvalid && (
                  <span role="alert" className="text-xs text-red-600 dark:text-red-400">
                    0–100% only
                  </span>
                )}
                {admin && (
                  <button
                    type="button"
                    onClick={exportReferrals}
                    disabled={referrals.length === 0 || Boolean(error)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <Download size={13} />
                    CSV
                  </button>
                )}
              </div>
            }
          >
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={th}>Referring doctor</th>
                    <th className={thR}>Cases</th>
                    <th className={thR}>Gross</th>
                    <th className={thR}>Discount</th>
                    <th className={thR}>Net collected</th>
                    <th className={thR}>Balance due</th>
                    {commissionOn && <th className={thR}>Commission {pct}%</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {referrals.map((r) => (
                    <tr key={r.referringDoctor}>
                      <td className={`${td} font-medium`}>
                        {admin ? (
                          <button
                            type="button"
                            title="Show only this doctor's cases"
                            onClick={() => {
                              setReferringDoctor(r.referringDoctor);
                              apply({ referringDoctor: r.referringDoctor });
                            }}
                            className="text-start hover:text-sky-600 hover:underline dark:hover:text-sky-400"
                          >
                            {r.referringDoctor}
                          </button>
                        ) : (
                          r.referringDoctor
                        )}
                      </td>
                      <td className={tdR}>{r.cases}</td>
                      <td className={tdR}>{formatIqd(r.grossAmount)}</td>
                      <td className={tdR}>{formatIqd(r.totalDiscount)}</td>
                      <td className={`${tdR} text-emerald-700 dark:text-emerald-400`}>{formatIqd(r.netCollected)}</td>
                      <td className={`${tdR} ${r.remainingBalance > 0 ? "text-red-600 dark:text-red-400" : ""}`}>
                        {formatIqd(r.remainingBalance)}
                      </td>
                      {commissionOn && <td className={`${tdR} font-semibold`}>{formatIqd(commission(r.netCollected))}</td>}
                    </tr>
                  ))}
                  {referrals.length === 0 && (
                    <tr>
                      <td colSpan={commissionOn ? 7 : 6} className="px-3 py-6 text-center text-slate-500">
                        No cases in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {commissionOn && (
              <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                Commission is calculated on the amount collected. Not stored.
              </p>
            )}
          </Section>

          <Section title={`Cases (${data.cases.length.toLocaleString("en-US")}${data.truncated ? "+ truncated" : ""})`}>
            <div className="max-h-[28rem] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>Patient</th>
                    <th className={th}>Exam</th>
                    <th className={th}>Referred by</th>
                    <th className={thR}>Price</th>
                    <th className={thR}>Discount</th>
                    <th className={thR}>Net</th>
                    <th className={thR}>Paid</th>
                    <th className={thR}>Balance due</th>
                    <th className={th}>Payment</th>
                    <th className={th}>Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {data.cases.slice(0, ROW_LIMIT).map((c) => (
                    <tr key={c.id}>
                      <td className={`${td} num text-slate-500 dark:text-slate-400`}>{formatDateTime(c.createdAt)}</td>
                      <td className={`${td} font-medium`}>{c.patientName}</td>
                      <td className={td}>
                        {c.modality} · {c.studyDescription?.trim() || c.bodyPart}
                      </td>
                      <td className={td}>{c.referringDoctor?.trim() || "—"}</td>
                      <td className={tdR}>{formatIqd(c.price)}</td>
                      <td className={tdR}>{formatIqd(c.discount)}</td>
                      <td className={`${tdR} font-medium`}>{formatIqd(c.finalPrice)}</td>
                      <td className={`${tdR} text-emerald-700 dark:text-emerald-400`}>{formatIqd(c.paidAmount)}</td>
                      <td className={`${tdR} ${c.remainingBalance > 0 ? "font-medium text-red-600 dark:text-red-400" : ""}`}>
                        {formatIqd(c.remainingBalance)}
                      </td>
                      <td className={td}>
                        <PaymentBadge status={c.paymentStatus} />
                      </td>
                      <td className={td}>
                        <SourceBadge source={c.source} />
                      </td>
                    </tr>
                  ))}
                  {data.cases.length === 0 && (
                    <tr>
                      <td colSpan={11} className="px-3 py-6 text-center text-slate-500">
                        No studies.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {data.cases.length > ROW_LIMIT && (
              <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                Showing the first {ROW_LIMIT} of {data.cases.length.toLocaleString("en-US")}. Export CSV for the full list.
              </p>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
