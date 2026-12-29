import { CloudUpload, FileArchive, Paperclip, X } from "lucide-react";
import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { AssignedDoctorField } from "../../components/AssignedDoctorField";
import { Modal } from "../../components/Modal";
import {
  DEFAULT_PRICE,
  Field,
  inputCls,
  paidAmountInvalid,
  parseMoney,
  PricingFields,
  pricingInvalid,
} from "../../components/PricingFields";
import { useExamCatalog } from "../../hooks/useExamCatalog";
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS_PER_CASE,
  attachmentFileError,
  formatAttachmentSize,
  type UploadCaseWithAttachmentsInput,
} from "../../lib/attachments";
import { MODALITIES, URGENCIES, type Modality, type PaymentStatus, type Urgency } from "../../types/case";

const MAX_ZIP_BYTES = 500 * 1024 * 1024;
const GENDERS = ["Male", "Female", "Other"] as const;
const BODY_PART_SUGGESTIONS = [
  "Brain",
  "Cervical Spine",
  "Thoracic Spine",
  "Lumbar Spine",
  "Chest",
  "Abdomen",
  "Pelvis",
  "Knee",
  "Shoulder",
  "Sinuses",
];

function Segmented<T extends string>({
  options,
  value,
  onChange,
  activeClass,
  label,
}: {
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  activeClass: (v: T) => string;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex h-9 items-center rounded-lg bg-slate-100/80 p-0.5 dark:bg-slate-900 dark:ring-1 dark:ring-slate-800"
    >
      {options.map((opt) => {
        const active = opt === value;
        return (
          <button
            key={opt}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt)}
            className={`h-8 flex-1 rounded-md px-3 text-xs font-medium transition-colors ${
              active
                ? activeClass(opt)
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
            }`}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

interface UploadModalProps {
  onClose: () => void;
  /** Hands the form to the background upload queue; the parent closes the modal right after. */
  onSubmit: (input: UploadCaseWithAttachmentsInput) => void;
}

/** Pure form: it never talks to the server, so closing it can never cancel an upload. */
export function UploadModal({ onClose, onSubmit }: UploadModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [attachmentErrors, setAttachmentErrors] = useState<{ file: string; message: string }[]>([]);
  const [draggingAttachments, setDraggingAttachments] = useState(false);
  const [patientName, setPatientName] = useState("");
  const [patientAge, setPatientAge] = useState("");
  const [patientGender, setPatientGender] = useState<string>("");
  const [modality, setModality] = useState<Modality>("MRI");
  const [bodyPart, setBodyPart] = useState("");
  const [urgency, setUrgency] = useState<Urgency>("ROUTINE");
  const [clinicalNotes, setClinicalNotes] = useState("");
  const [referringDoctor, setReferringDoctor] = useState("");
  const [patientCode, setPatientCode] = useState("");
  const [patientPhone, setPatientPhone] = useState("");
  const [examId, setExamId] = useState("");
  const [assignedDoctorId, setAssignedDoctorId] = useState("");
  const [price, setPrice] = useState(String(DEFAULT_PRICE.MRI));
  const [priceEdited, setPriceEdited] = useState(false);
  const [discount, setDiscount] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>("PAID");
  const [paidAmount, setPaidAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { exams } = useExamCatalog();

  function changeModality(next: Modality) {
    setModality(next);
    setExamId(""); // exams belong to one modality
    if (!priceEdited) setPrice(String(DEFAULT_PRICE[next]));
  }

  function pickFile(candidate: File | undefined) {
    if (!candidate) return;
    if (!candidate.name.toLowerCase().endsWith(".zip")) {
      setError("Only .zip files containing DICOM images are accepted.");
      return;
    }
    if (candidate.size === 0) {
      setError("The selected .zip file is empty.");
      return;
    }
    if (candidate.size > MAX_ZIP_BYTES) {
      setError("ZIP archive exceeds the 500 MB upload limit.");
      return;
    }
    setError(null);
    setFile(candidate);
  }

  function onDrop(e: DragEvent<HTMLButtonElement>) {
    e.preventDefault();
    setDragging(false);
    pickFile(e.dataTransfer.files[0]);
  }

  function pickAttachments(files: FileList) {
    if (!files.length) return;
    const selected = [...attachmentFiles];
    const errors: typeof attachmentErrors = [];
    for (const candidate of files) {
      const isDuplicate = selected.some(
        (existing) =>
          existing.name === candidate.name &&
          existing.size === candidate.size &&
          existing.lastModified === candidate.lastModified,
      );
      const message = isDuplicate
        ? "Already selected for upload."
        : attachmentFileError(candidate) ??
          (selected.length >= MAX_ATTACHMENTS_PER_CASE ? "The study can have up to 10 attachments." : null);
      if (message) errors.push({ file: candidate.name, message });
      else selected.push(candidate);
    }
    setAttachmentFiles(selected);
    setAttachmentErrors(errors);
  }

  const ageNumber = patientAge.trim() === "" ? undefined : Number(patientAge);
  const ageInvalid = ageNumber !== undefined && (!Number.isInteger(ageNumber) || ageNumber < 0 || ageNumber > 130);
  const canSubmit =
    file !== null &&
    patientName.trim() !== "" &&
    bodyPart.trim() !== "" &&
    !ageInvalid &&
    !pricingInvalid(price, discount) &&
    !paidAmountInvalid(paymentStatus, paidAmount, price, discount);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file || !canSubmit) return;
    onSubmit({
      file,
      attachmentFiles,
      patientName: patientName.trim(),
      patientAge: ageNumber,
      patientGender: patientGender || undefined,
      modality,
      bodyPart: bodyPart.trim(),
      urgency,
      clinicalNotes: clinicalNotes.trim() || undefined,
      referringDoctor: referringDoctor.trim() || undefined,
      patientCode: patientCode.trim() || undefined,
      patientPhone: patientPhone.trim() || undefined,
      examCatalogId: examId || undefined,
      assignedDoctorId: assignedDoctorId || undefined,
      price: parseMoney(price),
      discount: parseMoney(discount),
      paymentStatus,
      paidAmount: paymentStatus === "PARTIAL" ? (parseMoney(paidAmount) ?? 0) : undefined,
    });
  }

  return (
    <Modal
      title="New study"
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
            form="upload-form"
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CloudUpload size={16} />
            Upload case
          </button>
        </>
      }
    >
      <form id="upload-form" onSubmit={handleSubmit} className="space-y-4">
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => {
            pickFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        {/* Drop zone */}
        <button
          type="button"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => inputRef.current?.click()}
          className={`flex w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed px-4 py-5 text-center transition-colors ${
            dragging
              ? "border-sky-500 bg-sky-50 dark:bg-sky-500/10"
              : "border-slate-300 hover:border-slate-400 hover:bg-slate-50/50 dark:border-slate-700 dark:hover:border-slate-500 dark:hover:bg-slate-800/30"
          }`}
        >
          {file ? (
            <>
              <FileArchive size={28} className="text-sky-500" />
              <p className="max-w-full text-sm font-medium break-all">{file.name}</p>
              <p className="text-xs text-slate-500">
                {formatBytes(file.size)} · Click or drop to replace
              </p>
            </>
          ) : (
            <>
              <CloudUpload size={28} className="text-slate-400" />
              <p className="text-sm font-medium">Drag &amp; drop a DICOM .zip here</p>
              <p className="text-xs text-slate-500">or click to browse (up to 500 MB)</p>
            </>
          )}
        </button>

        <div className="space-y-1.5">
          <input
            ref={attachmentInputRef}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) pickAttachments(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => attachmentInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDraggingAttachments(true);
            }}
            onDragLeave={() => setDraggingAttachments(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDraggingAttachments(false);
              pickAttachments(e.dataTransfer.files);
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg border border-dashed px-3 py-2 text-start transition-colors ${
              draggingAttachments
                ? "border-sky-500 bg-sky-50 dark:bg-sky-500/10"
                : "border-slate-300/90 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/50"
            }`}
          >
            <Paperclip size={16} className="shrink-0 text-slate-400 dark:text-slate-500" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                Attach referral or prior files (optional)
              </span>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                PNG, JPG, WebP, PDF · up to 10 files, 10 MiB each
              </span>
            </span>
          </button>
          {attachmentFiles.length > 0 && (
            <ul className="space-y-0.5">
              {attachmentFiles.map((attachment, index) => (
                <li key={`${attachment.name}:${index}`} className="flex items-center gap-2 ps-2 text-xs">
                  <span className="min-w-0 flex-1 truncate" title={attachment.name}>{attachment.name}</span>
                  <span className="shrink-0 text-slate-500">{formatAttachmentSize(attachment.size)}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${attachment.name} from upload`}
                    onClick={() => {
                      setAttachmentFiles((files) => files.filter((_, i) => i !== index));
                      setAttachmentErrors([]);
                    }}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {attachmentErrors.length > 0 && (
            <ul role="alert" className="space-y-0.5 break-words text-xs text-red-700 dark:text-red-300">
              {attachmentErrors.map(({ file: name, message }, index) => (
                <li key={index}>{name}: {message}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Field label="Patient name *" className="sm:col-span-3">
            <input
              className={inputCls}
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              autoFocus
              required
            />
          </Field>
          <Field label="Age" className="sm:col-span-1">
            <input
              className={`${inputCls} ${ageInvalid ? "border-red-500" : ""}`}
              type="number"
              min={0}
              max={130}
              value={patientAge}
              onChange={(e) => setPatientAge(e.target.value)}
            />
            {ageInvalid && (
              <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                0–130 only.
              </p>
            )}
          </Field>
          <Field label="Gender" className="sm:col-span-2">
            <select className={inputCls} value={patientGender} onChange={(e) => setPatientGender(e.target.value)}>
              <option value="">—</option>
              {GENDERS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </Field>

          <div className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Modality *</span>
            <Segmented
              label="Modality"
              options={MODALITIES}
              value={modality}
              onChange={changeModality}
              activeClass={() => "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100"}
            />
          </div>
          <Field label="Body part *" className="sm:col-span-2">
            <input
              className={inputCls}
              list="body-part-options"
              value={bodyPart}
              onChange={(e) => setBodyPart(e.target.value)}
              placeholder="e.g. Brain"
              required
            />
            <datalist id="body-part-options">
              {BODY_PART_SUGGESTIONS.map((b) => (
                <option key={b} value={b} />
              ))}
            </datalist>
          </Field>
          <div className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Urgency</span>
            <Segmented
              label="Urgency"
              options={URGENCIES}
              value={urgency}
              onChange={setUrgency}
              activeClass={(v) =>
                v === "STAT"
                  ? "bg-red-600 text-white shadow-xs"
                  : "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100"
              }
            />
          </div>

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
            modality={modality}
            exams={exams}
            examId={examId}
            onExamChange={(id, suggested) => {
              setExamId(id);
              setPrice(String(suggested));
              setPriceEdited(false);
            }}
            price={price}
            onPriceChange={(v) => {
              setPrice(v);
              setPriceEdited(true);
            }}
            discount={discount}
            onDiscountChange={setDiscount}
            paymentStatus={paymentStatus}
            onPaymentStatusChange={setPaymentStatus}
            paidAmount={paidAmount}
            onPaidAmountChange={setPaidAmount}
          />

          <Field label="Clinical notes" className="sm:col-span-6">
            <textarea
              className={`${inputCls} resize-none`}
              rows={3}
              value={clinicalNotes}
              onChange={(e) => setClinicalNotes(e.target.value)}
              placeholder="Clinical history"
            />
          </Field>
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
    </Modal>
  );
}
