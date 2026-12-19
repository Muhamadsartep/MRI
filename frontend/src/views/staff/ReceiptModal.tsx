import { Printer } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useBranding } from "../../branding/BrandingContext";
import { initials } from "../../branding/ClinicMark";
import { Modal } from "../../components/Modal";
import { formatIqd } from "../../components/PricingFields";
import { formatAgeGender, formatDateTime } from "../../lib/format";
import type { CaseSummary, PaymentStatus } from "../../types/case";

const STATUS_LABEL: Record<PaymentStatus, string> = {
  PAID: "PAID",
  UNPAID: "UNPAID",
  PARTIAL: "PARTIALLY PAID",
};

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${strong ? "text-[13px] font-bold" : "text-[11px]"}`}>
      <dt className="text-slate-600">{label}</dt>
      {/* IDs, amounts and timestamps are set in the tabular mono face so columns line up */}
      <dd className={`text-right text-slate-900 ${/^[#−\-+\d]/.test(value) ? "num" : ""}`}>{value}</dd>
    </div>
  );
}

/** Compact payment receipt. Fixed light colours so screen and paper match. */
function Receipt({ caseRecord: c }: { caseRecord: CaseSummary }) {
  const { branding } = useBranding();
  const clinicName = branding.clinicName.trim() || "Diagnostic Center";
  const contact = [branding.address.trim(), branding.phone.trim()].filter(Boolean);
  const link = c.reportToken ? `${window.location.origin}/report/${c.reportToken}` : null;
  const receiptNo = c.id.slice(-8).toUpperCase();
  const exam = [c.modality, c.studyDescription?.trim() || c.bodyPart].filter(Boolean).join(" · ");
  const paid = c.paymentStatus === "PAID";
  // Exact amounts: the server keeps paidAmount in step with the payment status (PARTIAL = anything in between).
  const collected = Math.min(Math.max(c.paidAmount, 0), c.finalPrice);
  const balance = c.finalPrice - collected;

  return (
    <article className="receipt-page bg-white text-slate-900">
      <header className="text-center">
        {branding.logoDataUrl ? (
          <img src={branding.logoDataUrl} alt="" className="mx-auto h-12 w-12 object-contain" />
        ) : (
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg bg-sky-700 text-base font-bold text-white">
            {initials(clinicName)}
          </div>
        )}
        <h1 className="mt-1.5 text-[14px] leading-tight font-bold">{clinicName}</h1>
        {branding.subtitle.trim() && <p className="text-[10px] font-medium text-sky-700">{branding.subtitle}</p>}
        {contact.map((line) => (
          <p key={line} className="text-[9.5px] text-slate-500">
            {line}
          </p>
        ))}
      </header>

      <div className="my-2.5 border-t border-dashed border-slate-400" />
      <h2 className="text-center text-[11px] font-bold tracking-[0.18em] uppercase">Payment Receipt</h2>
      <dl className="mt-2 space-y-0.5">
        <Row label="Receipt no." value={`#${receiptNo}`} />
        <Row label="Registered" value={formatDateTime(c.createdAt)} />
        <Row label="Printed" value={formatDateTime(new Date().toISOString())} />
      </dl>

      <div className="my-2.5 border-t border-dashed border-slate-400" />
      <dl className="space-y-0.5">
        <Row label="Patient" value={c.patientName} />
        {c.patientCode && <Row label="Accession / ID" value={c.patientCode} />}
        <Row label="Age / Sex" value={formatAgeGender(c)} />
        <Row label="Exam" value={exam} />
        {c.referringDoctor?.trim() && <Row label="Referring Physician" value={c.referringDoctor} />}
      </dl>

      <div className="my-2.5 border-t border-dashed border-slate-400" />
      <dl className="space-y-1">
        <Row label="Price" value={formatIqd(c.price)} />
        {c.discount > 0 && <Row label="Discount" value={`− ${formatIqd(c.discount)}`} />}
        <Row label="Total" value={formatIqd(c.finalPrice)} strong />
        <Row label="Paid" value={formatIqd(collected)} />
        <Row label="Balance due" value={formatIqd(balance)} strong />
      </dl>

      <div
        className={`mt-3 rounded-md border-2 py-1.5 text-center text-[13px] font-extrabold tracking-widest ${
          paid
            ? "border-emerald-600 text-emerald-700"
            : c.paymentStatus === "PARTIAL"
              ? "border-amber-500 text-amber-700"
              : "border-red-500 text-red-600"
        }`}
      >
        {STATUS_LABEL[c.paymentStatus]}
      </div>
      {!paid && balance > 0 && (
        <p className="mt-1 text-center text-[9.5px] text-slate-500">
          Balance due: {formatIqd(balance)}
        </p>
      )}

      {link && (
        <div className="mt-3 flex flex-col items-center gap-1 border-t border-dashed border-slate-400 pt-3">
          <QRCodeSVG value={link} size={84} level="M" marginSize={0} fgColor="#0f172a" bgColor="#ffffff" />
          <p className="text-center text-[9.5px] leading-snug text-slate-500">
            Scan to view the finalized report.
          </p>
        </div>
      )}
      <p className="mt-3 text-center text-[10px] text-slate-500">Thank you for choosing {clinicName}.</p>
    </article>
  );
}

interface ReceiptModalProps {
  caseRecord: CaseSummary;
  onClose: () => void;
}

export function ReceiptModal({ caseRecord, onClose }: ReceiptModalProps) {
  // The report sheet is A4; a receipt prints on whatever paper the cashier picks
  // (A4/A5 or a thermal roll), so release the page size while this modal is open.
  useEffect(() => {
    const style = document.createElement("style");
    style.textContent = "@media print { @page { size: auto; margin: 6mm; } }";
    document.head.appendChild(style);
    return () => {
      style.remove();
    };
  }, []);

  return (
    <>
      <Modal
        title="Payment receipt"
        onClose={onClose}
        widthClass="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
            >
              <Printer size={16} />
              Print Receipt
            </button>
          </>
        }
      >
        <div className="flex justify-center rounded-lg bg-slate-200 p-4 dark:bg-slate-950">
          <div className="ring-1 ring-slate-300">
            <Receipt caseRecord={caseRecord} />
          </div>
        </div>
      </Modal>

      {createPortal(
        <div className="print-root">
          <Receipt caseRecord={caseRecord} />
        </div>,
        document.body,
      )}
    </>
  );
}
