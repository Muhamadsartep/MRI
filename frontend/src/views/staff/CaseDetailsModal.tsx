import { Save } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useCurrentUser } from "../../auth/AuthContext";
import { AssignedDoctorField } from "../../components/AssignedDoctorField";
import { SourceBadge } from "../../components/Badges";
import { CaseAttachments } from "../../components/CaseAttachments";
import { ButtonSpinner } from "../../components/Loading";
import { Modal } from "../../components/Modal";
import {
  Field,
  inputCls,
  paidAmountInvalid,
  parseMoney,
  PricingFields,
  pricingInvalid,
} from "../../components/PricingFields";
import { useToast } from "../../components/Toast";
import { useExamCatalog } from "../../hooks/useExamCatalog";
import { getErrorMessage, updateCase, type UpdateCaseInput } from "../../lib/api";
import type { CaseRecord, CaseSummary, PaymentStatus } from "../../types/case";

interface CaseDetailsModalProps {
  caseRecord: CaseSummary;
  onClose: () => void;
  onSaved: (updated: CaseRecord) => void;
  onAttachmentsChanged?: (count: number) => void;
}

function caseSnapshotKey(c: CaseSummary): string {
  return JSON.stringify([
    c.status,
    c.lockedAt,
    c.patientCode ?? "",
    c.patientPhone ?? "",
    c.referringDoctor ?? "",
    c.assignedDoctorId ?? "",
    c.examCatalogId ?? "",
    c.price,
    c.discount,
    c.paymentStatus,
    c.paidAmount,
  ]);
}

/** Staff corrections for a case: billing (exam, price, discount, payment) and patient identifiers. */
export function CaseDetailsModal({ caseRecord: c, onClose, onSaved, onAttachmentsChanged }: CaseDetailsModalProps) {
  const toast = useToast();
  const { role } = useCurrentUser();
  const { exams } = useExamCatalog();

  const [examId, setExamId] = useState(c.examCatalogId ?? "");
  const [assignedDoctorId, setAssignedDoctorId] = useState(c.assignedDoctorId ?? "");
  const [price, setPrice] = useState(String(c.price));
  const [discount, setDiscount] = useState(c.discount ? String(c.discount) : "");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>(c.paymentStatus);
  const [paidAmount, setPaidAmount] = useState(c.paymentStatus === "PARTIAL" ? String(c.paidAmount) : "");
  const [referringDoctor, setReferringDoctor] = useState(c.referringDoctor ?? "");
  const [patientCode, setPatientCode] = useState(c.patientCode ?? "");
  const [patientPhone, setPatientPhone] = useState(c.patientPhone ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [baselineKey, setBaselineKey] = useState(() => caseSnapshotKey(c));

  const currentKey = caseSnapshotKey(c);
  const updatedInBackground = !saving && currentKey !== baselineKey;
  const invalid = pricingInvalid(price, discount) || paidAmountInvalid(paymentStatus, paidAmount, price, discount);

  function reloadFromCase() {
    setExamId(c.examCatalogId ?? "");
    setAssignedDoctorId(c.assignedDoctorId ?? "");
    setPrice(String(c.price));
    setDiscount(c.discount ? String(c.discount) : "");
    setPaymentStatus(c.paymentStatus);
    setPaidAmount(c.paymentStatus === "PARTIAL" ? String(c.paidAmount) : "");
    setReferringDoctor(c.referringDoctor ?? "");
    setPatientCode(c.patientCode ?? "");
    setPatientPhone(c.patientPhone ?? "");
    setError(null);
    setBaselineKey(currentKey);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (invalid || saving) return;

    const input: UpdateCaseInput = {};
    const priceNum = parseMoney(price) ?? c.price;
    const discountNum = parseMoney(discount) ?? 0;
    if ((examId || null) !== c.examCatalogId) input.examCatalogId = examId || null;
    if (priceNum !== c.price) input.price = priceNum;
    if (discountNum !== c.discount) input.discount = discountNum;
    if (paymentStatus !== c.paymentStatus) input.paymentStatus = paymentStatus;
    if (paymentStatus === "PARTIAL") {
      const paidNum = parseMoney(paidAmount) ?? 0;
      if (paymentStatus !== c.paymentStatus || paidNum !== c.paidAmount) input.paidAmount = paidNum;
    }
    if (referringDoctor.trim() !== (c.referringDoctor ?? "")) input.referringDoctor = referringDoctor.trim() || null;
    if (patientCode.trim() !== (c.patientCode ?? "")) input.patientCode = patientCode.trim() || null;
    if (patientPhone.trim() !== (c.patientPhone ?? "")) input.patientPhone = patientPhone.trim() || null;
    if ((assignedDoctorId || null) !== c.assignedDoctorId) input.assignedDoctorId = assignedDoctorId || null;

    if (Object.keys(input).length === 0) {
      onClose();
      return;
    }
    // Changing the exam without touching the price lets the server apply the exam's catalog price, which the
    // form already proposed in `price`; sending both keeps the two in agreement.
    if (input.examCatalogId !== undefined && input.price === undefined) input.price = priceNum;

    setSaving(true);
    setError(null);
    try {
      const updated = await updateCase(c.id, input);
      setBaselineKey(caseSnapshotKey(updated));
      onSaved(updated);
      toast.success(`${updated.patientName}: saved`);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`Study details · ${c.patientName}`}
      onClose={onClose}
      widthClass="max-w-2xl"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="case-details-form"
            disabled={invalid || saving}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? <ButtonSpinner /> : <Save size={16} />}
            {saving ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <form id="case-details-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {updatedInBackground && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/60 dark:text-amber-100"
          >
            <span>This case was updated in the background — reload or save to overwrite.</span>
            <button
              type="button"
              onClick={reloadFromCase}
              className="font-semibold underline hover:text-amber-950 dark:hover:text-white"
            >
              Reload
            </button>
          </div>
        )}
        <div className="rounded-lg bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-800/60">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="font-medium text-slate-900 dark:text-slate-100">
              {c.modality} · {c.bodyPart}
            </span>
            <SourceBadge source={c.source} />
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {c.studyDescription ?? "No study description"}
            {c.seriesCount !== null && ` · ${c.seriesCount} series`}
            {c.instanceCount !== null && ` · ${c.instanceCount} images`}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Field label="Patient ID / code" className="sm:col-span-2">
            <input
              className={inputCls}
              value={patientCode}
              onChange={(e) => setPatientCode(e.target.value)}
            />
          </Field>
          <Field label="Phone" className="sm:col-span-2">
            <input
              className={inputCls}
              type="tel"
              value={patientPhone}
              onChange={(e) => setPatientPhone(e.target.value)}
            />
          </Field>
          <Field label="Referring doctor" className="sm:col-span-2">
            <input
              className={inputCls}
              value={referringDoctor}
              onChange={(e) => setReferringDoctor(e.target.value)}
            />
          </Field>

          <AssignedDoctorField value={assignedDoctorId} onChange={setAssignedDoctorId} className="sm:col-span-3" />

          <PricingFields
            modality={c.modality}
            exams={exams}
            examId={examId}
            onExamChange={(id, suggested) => {
              setExamId(id);
              setPrice(String(suggested));
            }}
            price={price}
            onPriceChange={setPrice}
            discount={discount}
            onDiscountChange={setDiscount}
            paymentStatus={paymentStatus}
            onPaymentStatusChange={setPaymentStatus}
            paidAmount={paidAmount}
            onPaidAmountChange={setPaidAmount}
          />
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-lg border border-red-200/80 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
          >
            {error}
          </p>
        )}
      </form>
      <div className="mt-4 min-w-0 border-t border-slate-200/80 pt-4 dark:border-slate-800">
        <CaseAttachments
          key={c.id}
          caseId={c.id}
          attachmentCount={c.attachmentCount}
          canUpload={role === "STAFF" || role === "ADMIN"}
          canDelete={role === "ADMIN" || (role === "STAFF" && c.status === "PENDING" && c.lockedAt === null)}
          onAttachmentsChanged={(count) => {
            if (count !== c.attachmentCount) onAttachmentsChanged?.(count);
          }}
        />
      </div>
    </Modal>
  );
}
