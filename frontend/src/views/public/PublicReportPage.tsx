import { isAxiosError } from "axios";
import { BadgeCheck, Printer, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { useParams } from "react-router-dom";
import { initials } from "../../branding/ClinicMark";
import { BuiltInFooterLine, LetterheadFrame, usesImageLetterhead } from "../../components/Letterhead";
import { BlockSkeleton } from "../../components/Loading";
import { ReportBody } from "../../components/ReportBody";
import { fetchPublicReport, type PublicReport } from "../../lib/api";
import { formatAgeGender, splitDoctorName } from "../../lib/format";
import { ReportSheet } from "../staff/A4Report";

type State =
  | { kind: "loading" }
  | { kind: "ready"; report: PublicReport }
  | { kind: "missing" }
  | { kind: "error"; message: string };

const dateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "long", timeStyle: "short" });

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className={`mt-0.5 text-sm font-medium break-words text-slate-900 ${mono ? "num" : ""}`}>{value}</dd>
    </div>
  );
}

/** Public, read-only page behind the QR code on a printed report. No sign-in, no prices, no images. */
export function PublicReportPage() {
  const { token = "" } = useParams();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setState({ kind: "loading" });
    fetchPublicReport(token, { signal: request.signal })
      .then((report) => {
        if (!request.signal.aborted) setState({ kind: "ready", report });
      })
      .catch((err: unknown) => {
        if (request.signal.aborted) return;
        if (isAxiosError(err) && err.response?.status === 404) setState({ kind: "missing" });
        else if (isAxiosError(err) && err.response?.status === 429)
          setState({ kind: "error", message: "Too many requests. Try again in a minute." });
        else setState({ kind: "error", message: "The report could not be loaded." });
      });
    return () => request.abort();
  }, [token, attempt]);

  // Patients open this from a phone camera: keep it out of search engines, and always light.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, []);

  if (state.kind === "loading") {
    return (
      <div className="min-h-dvh bg-slate-100 px-4 py-8">
        <BlockSkeleton label="Loading report…" lines={7} className="mx-auto max-w-3xl rounded-lg bg-white p-6 ring-1 ring-slate-200" />
      </div>
    );
  }

  if (state.kind !== "ready") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-100 p-6">
        <div className="max-w-sm rounded-lg bg-white p-6 text-center ring-1 ring-slate-200">
          <ShieldAlert className="mx-auto text-amber-500" size={36} />
          <h1 className="mt-3 text-lg font-semibold text-slate-900">
            {state.kind === "missing" ? "Report not found" : "Unable to load report"}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {state.kind === "missing"
              ? "Invalid link, or the report is not finalized yet."
              : state.message}
          </p>
          {state.kind === "error" && (
            <button type="button" className="mt-4 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-hover" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  const { report: r } = state;
  const b = r.branding;
  const imageLetterhead = usesImageLetterhead(b);
  const signerParts = splitDoctorName(r.signer?.fullName ?? r.signedBy);
  const signerTitle = r.signer?.medicalTitle?.trim() || signerParts.title;
  const signatureUrl = r.signer?.signatureUrl ?? null;
  const contact = [b.address.trim(), b.phone.trim()].filter(Boolean).join("  ·  ");
  const verifyUrl = `${window.location.origin}/report/${encodeURIComponent(token)}`;
  const history = r.clinicalHistory?.trim() ?? "";

  /** Clinic header: the default letterhead, and the fallback when an uploaded header image is missing. */
  const builtInHeader = (
    <header className="flex items-center gap-3 border-b border-slate-200 p-4 sm:p-6 print:px-[16mm]">
      {b.logoDataUrl ? (
        <img src={b.logoDataUrl} alt="" className="h-14 w-14 shrink-0 object-contain" />
      ) : (
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-sky-700 text-lg font-bold text-white">
          {initials(b.clinicName)}
        </div>
      )}
      <div className="min-w-0">
        <h1 className="text-lg leading-tight font-bold tracking-tight sm:text-xl">{b.clinicName}</h1>
        {b.subtitle.trim() && <p className="text-xs font-medium text-sky-700 sm:text-sm">{b.subtitle}</p>}
        {contact && <p className="mt-0.5 text-[11px] text-slate-500">{contact}</p>}
      </div>
    </header>
  );

  const body = (
    <div className="space-y-5 p-4 sm:p-6 print:px-[16mm] print:py-[4mm]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-sm font-semibold text-emerald-700">
          <BadgeCheck size={16} />
          Finalized report
        </span>
        <span className="num text-xs text-slate-500">{dateTime(r.lockedAt)}</span>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200">
        <Meta label="Patient" value={r.patientName} />
        <Meta label="Age / Sex" value={formatAgeGender({ patientAge: r.patientAge, patientGender: r.patientSex })} />
        <Meta label="Accession no." value={r.accession} mono />
        {r.patientCode && <Meta label="Patient ID" value={r.patientCode} mono />}
        <Meta label="Modality" value={r.modality} />
        <Meta label="Examination" value={r.studyDescription?.trim() || `${r.modality} ${r.bodyPart}`} />
        <Meta label="Exam date" value={dateTime(r.createdAt)} mono />
        {r.referringDoctor?.trim() && <Meta label="Referring physician" value={r.referringDoctor} />}
      </dl>

      {history && (
        <section className="min-w-0">
          <h2 className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase">Clinical history</h2>
          <p className="rounded-md border border-slate-200 px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-slate-800">
            {history}
          </p>
        </section>
      )}

      <section className="min-w-0">
        <h2 className="mb-1.5 text-xs font-semibold tracking-wide text-slate-500 uppercase">Report</h2>
        <ReportBody text={r.reportText} className="text-[15px] leading-relaxed" />
      </section>

      {r.addendums.length > 0 && (
        <section className="min-w-0">
          <h2 className="mb-2 text-xs font-semibold tracking-wide text-slate-500 uppercase">
            Addenda ({r.addendums.length})
          </h2>
          <ol className="space-y-3">
            {r.addendums.map((a, i) => (
              <li key={`${a.createdAt}-${i}`} className="min-w-0 break-inside-avoid border-l-2 border-sky-600 pl-3">
                <p className="text-xs font-semibold text-slate-600">
                  Addendum {i + 1} · <span className="num">{dateTime(a.createdAt)}</span> · {splitDoctorName(a.doctorName).name}
                </p>
                <p className="mt-0.5 text-[15px] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{a.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      <footer className="flex flex-wrap items-end justify-between gap-5 border-t border-slate-200 pt-4 break-inside-avoid">
        <div className="min-w-[200px]">
          {signatureUrl && (
            <img
              src={signatureUrl}
              alt={`Signature of ${signerParts.name}`}
              className="mb-1 max-h-24 max-w-[240px] object-contain object-left"
            />
          )}
          <p className="text-sm font-semibold">{signerParts.name}</p>
          {signerTitle && <p className="text-xs text-slate-600">{signerTitle}</p>}
          <p className="mt-0.5 text-[11px] tracking-wide text-slate-500 uppercase">
            Electronically signed · <span className="num">{dateTime(r.lockedAt)}</span>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="rounded-sm border border-slate-300 bg-white p-1.5">
            <QRCodeSVG value={verifyUrl} size={88} level="Q" marginSize={0} fgColor="#0f172a" bgColor="#ffffff" />
          </div>
          <p className="max-w-[110px] text-[10.5px] leading-snug text-slate-500">
            Verification code for this report. Scan to open this page again.
          </p>
        </div>
      </footer>
    </div>
  );

  return (
    <div className="min-h-dvh bg-slate-100 text-slate-900 print:bg-white">
      <div className="mx-auto w-full max-w-2xl px-3 py-4 sm:px-6 sm:py-8 print:max-w-none print:p-0">
        <article className="overflow-hidden rounded-lg bg-white ring-1 ring-slate-200 print:overflow-visible print:rounded-none print:shadow-none print:ring-0">
          {imageLetterhead ? (
            // Screen layout flows on phones; the separate portal below prints the shared A4 sheet.
            <LetterheadFrame
              settings={b}
              variant="page"
              headerFallback={builtInHeader}
              footerFallback={<BuiltInFooterLine clinic={b} />}
            >
              {body}
            </LetterheadFrame>
          ) : (
            <>
              {builtInHeader}
              {body}
            </>
          )}
        </article>

        <div className="mt-4 flex flex-col items-center gap-3 print:hidden">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-md bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"
          >
            <Printer size={15} />
            Print / PDF
          </button>
          <p className="max-w-md text-center text-[11px] text-slate-500">
            Issued by {b.clinicName}. If this differs from your printed copy, contact the center.
          </p>
        </div>
      </div>
      {createPortal(
        <div className="print-root">
          <ReportSheet
            branding={b}
            report={{
              ...r,
              patientGender: r.patientSex,
              clinicalNotes: r.clinicalHistory,
              doctorName: r.signedBy,
            }}
            accession={r.accession}
            qrValue={verifyUrl}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}
