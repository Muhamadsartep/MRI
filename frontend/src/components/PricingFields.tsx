import type { ExamCatalogItem, Modality, PaymentStatus } from "../types/case";

export const DEFAULT_PRICE: Record<Modality, number> = { MRI: 25000, CT: 15000, XRAY: 5000 };
export const PAYMENT_STATUSES: readonly PaymentStatus[] = ["PAID", "PARTIAL", "UNPAID"];

export const inputCls =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 dark:border-slate-700 dark:bg-slate-950";

const iqd = new Intl.NumberFormat("en-US");
export const formatIqd = (n: number) => `${iqd.format(Math.round(n))} IQD`;

/** "" -> undefined; otherwise the parsed whole IQD integer (NaN when non-numeric or fractional). */
export function parseMoney(v: string): number | undefined {
  if (v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isInteger(n) ? n : Number.NaN;
}

export function Field({
  label,
  children,
  className = "",
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
      {children}
    </label>
  );
}

interface PricingFieldsProps {
  modality: Modality;
  exams: ExamCatalogItem[];
  examId: string;
  /** Called with the new exam id ("" = none) and the price that should now be proposed. */
  onExamChange: (examId: string, suggestedPrice: number) => void;
  price: string;
  onPriceChange: (v: string) => void;
  discount: string;
  onDiscountChange: (v: string) => void;
  paymentStatus: PaymentStatus;
  onPaymentStatusChange: (v: PaymentStatus) => void;
  /** Amount collected so far; only asked for (and sent) when the payment is PARTIAL. */
  paidAmount: string;
  onPaidAmountChange: (v: string) => void;
}

/** Exam picker + price / discount / final price / payment status, shared by upload and case editing. */
export function PricingFields(p: PricingFieldsProps) {
  const options = p.exams.filter((e) => e.modality === p.modality);
  const price = parseMoney(p.price);
  const discount = parseMoney(p.discount) ?? 0;
  const priceMissing = price === undefined;
  const priceBad = price !== undefined && (!Number.isInteger(price) || price < 0);
  const discountBad = !Number.isInteger(discount) || discount < 0 || (price !== undefined && !priceBad && discount > price);
  const finalPrice = price !== undefined && !priceBad && !discountBad ? price - discount : null;
  const paidNum = parseMoney(p.paidAmount) ?? 0;
  const paidBad = paidAmountInvalid(p.paymentStatus, p.paidAmount, p.price, p.discount);
  const balance = finalPrice !== null && !paidBad ? finalPrice - paidNum : null;

  const pricingError = priceMissing
    ? "Price is required."
    : priceBad
      ? "Price must be a whole IQD amount (0 or greater)."
      : discountBad
        ? (price !== undefined && !priceBad && discount > price
            ? "Discount cannot exceed price."
            : "Discount must be a whole IQD amount (0 or greater).")
        : null;
  const paidError = paidBad
    ? (finalPrice !== null && Number.isInteger(paidNum) && paidNum >= 0 && paidNum > finalPrice
        ? "Amount paid cannot exceed the final price."
        : "Amount paid must be a whole IQD amount (0 or greater).")
    : null;

  return (
    <>
      <Field label="Exam (price list)" className="sm:col-span-6">
        <select
          className={inputCls}
          value={p.examId}
          onChange={(e) => {
            const exam = options.find((x) => x.id === e.target.value);
            p.onExamChange(e.target.value, exam ? exam.defaultPrice : DEFAULT_PRICE[p.modality]);
          }}
        >
          <option value="">— No exam selected (default {p.modality} price) —</option>
          {options.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name} · {formatIqd(e.defaultPrice)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Price (IQD)" className="sm:col-span-2">
        <input
          className={`${inputCls} ${priceMissing || priceBad ? "border-red-500" : ""}`}
          type="number"
          min={0}
          step={250}
          inputMode="numeric"
          value={p.price}
          onChange={(e) => p.onPriceChange(e.target.value)}
        />
      </Field>
      <Field label="Discount (IQD)" className="sm:col-span-2">
        <input
          className={`${inputCls} ${discountBad ? "border-red-500" : ""}`}
          type="number"
          min={0}
          step={250}
          inputMode="numeric"
          value={p.discount}
          onChange={(e) => p.onDiscountChange(e.target.value)}
          placeholder="0"
        />
      </Field>
      <div className="sm:col-span-2">
        <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Final price</span>
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold tabular-nums dark:border-slate-800 dark:bg-slate-900">
          {finalPrice === null ? "—" : formatIqd(finalPrice)}
        </div>
      </div>
      {pricingError && (
        <p role="alert" className="-mt-2 text-xs text-red-600 sm:col-span-6 dark:text-red-400">
          {pricingError}
        </p>
      )}
      <div className="sm:col-span-6">
        <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Payment</span>
        <div role="radiogroup" aria-label="Payment status" className="flex rounded-md bg-slate-100 p-1 dark:bg-slate-800">
          {PAYMENT_STATUSES.map((s) => {
            const active = s === p.paymentStatus;
            return (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => p.onPaymentStatusChange(s)}
                className={`flex-1 rounded px-3 py-1.5 text-sm font-medium transition-colors ${
                  active
                    ? s === "UNPAID"
                      ? "bg-red-600 text-white"
                      : s === "PARTIAL"
                        ? "bg-amber-500 text-white"
                        : "bg-emerald-600 text-white"
                    : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                }`}
              >
                {s}
              </button>
            );
          })}
        </div>
      </div>
      {p.paymentStatus === "PARTIAL" && (
        <>
          <Field label="Amount paid so far (IQD)" className="sm:col-span-3">
            <input
              className={`${inputCls} ${paidBad ? "border-red-500" : ""}`}
              type="number"
              min={0}
              max={finalPrice ?? undefined}
              step={250}
              inputMode="numeric"
              value={p.paidAmount}
              onChange={(e) => p.onPaidAmountChange(e.target.value)}
              placeholder="0"
            />
          </Field>
          <div className="sm:col-span-3">
            <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Balance due</span>
            <div
              className={`rounded-md border px-3 py-2 text-sm font-semibold tabular-nums ${
                paidBad
                  ? "border-red-300 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300"
                  : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
              }`}
            >
              {balance === null ? "—" : formatIqd(balance)}
            </div>
          </div>
          {paidError && (
            <p role="alert" className="-mt-2 text-xs text-red-600 sm:col-span-6 dark:text-red-400">
              {paidError}
            </p>
          )}
        </>
      )}
    </>
  );
}

/** True when a PARTIAL payment's paid amount is negative, non-integer, or more than the final price. */
export function paidAmountInvalid(status: PaymentStatus, paid: string, price: string, discount: string): boolean {
  if (status !== "PARTIAL") return false;
  const paidNum = parseMoney(paid) ?? 0;
  if (!Number.isInteger(paidNum) || paidNum < 0) return true;
  const priceNum = parseMoney(price);
  const discountNum = parseMoney(discount) ?? 0;
  if (priceNum === undefined || !Number.isInteger(priceNum) || !Number.isInteger(discountNum)) return false; // pricing itself is flagged elsewhere
  return paidNum > priceNum - discountNum;
}

/** True when the entered price/discount pair would be rejected by the server. */
export function pricingInvalid(price: string, discount: string): boolean {
  const p = parseMoney(price);
  const d = parseMoney(discount) ?? 0;
  if (p === undefined || !Number.isInteger(p) || p < 0) return true;
  return !Number.isInteger(d) || d < 0 || d > p;
}
