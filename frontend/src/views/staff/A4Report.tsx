import { BadgeCheck } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useBranding } from "../../branding/BrandingContext";
import { BuiltInFooterLine, BuiltInHeader, LetterheadFrame, usesImageLetterhead, type LetterheadSettings } from "../../components/Letterhead";
import { ReportBody } from "../../components/ReportBody";
import { formatAgeGender, formatDateTime, splitDoctorName } from "../../lib/format";
import type { CaseRecord } from "../../types/case";

function Cell({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[8.5px] font-semibold tracking-wider text-slate-500 uppercase">{label}</dt>
      <dd className={`mt-0.5 text-[11.5px] font-medium break-words text-slate-900 ${mono ? "num" : ""}`}>{value}</dd>
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <h3 className="mb-1.5 text-[9.5px] font-semibold tracking-[0.14em] text-slate-500 uppercase">{children}</h3>;
}

/**
 * A4 letterhead report. Deliberately uses fixed light colours (no `dark:` variants)
 * so it looks identical on screen in dark mode and on paper.
 *
 * Two layouts: the built-in clinic header (default), or - when an admin selected "Uploaded Hospital Header & Footer" -
 * the uploaded header/footer images, repeated on every printed page (see components/Letterhead.tsx). An image that is
 * missing or fails to load falls back to the built-in header/footer.
 */
export function A4Report({ caseRecord: c }: { caseRecord: CaseRecord }) {
  const { branding } = useBranding();
  return (
    <ReportSheet
      branding={branding}
      report={c}
      accession={c.patientCode?.trim() || c.id.slice(-8).toUpperCase()}
      qrValue={c.reportToken ? `${window.location.origin}/report/${c.reportToken}` : null}
    />
  );
}

type SheetReport = Pick<CaseRecord,
  "patientName" | "patientAge" | "patientGender" | "patientCode" | "bodyPart" | "studyDescription" |
  "createdAt" | "lockedAt" | "clinicalNotes" | "referringDoctor" | "reportText" | "doctorName"
> & {
  modality: string;
  signer?: Pick<NonNullable<CaseRecord["signer"]>, "fullName" | "medicalTitle" | "signatureUrl"> | null;
  addendums?: Pick<NonNullable<CaseRecord["addendums"]>[number], "createdAt" | "text" | "doctorName">[];
};

/** One print layout for staff and public reports; does not need a branding or auth provider. */
export function ReportSheet({ branding, report: c, accession, qrValue }: {
  branding: LetterheadSettings;
  report: SheetReport;
  accession: string;
  qrValue: string | null;
}) {
  const imageLetterhead = usesImageLetterhead(branding);

  // The signing radiologist: the linked account when known (current name, medical title, signature image),
  // otherwise the name typed at signing time.
  const signerFull = c.signer?.fullName ?? c.doctorName;
  const signerParts = splitDoctorName(signerFull);
  const signerTitle = c.signer?.medicalTitle?.trim() || signerParts.title;
  const signatureUrl = c.signer?.signatureUrl ?? null;

  const addendums = c.addendums ?? [];
  const history = c.clinicalNotes?.trim() ?? "";
  const finalized = c.lockedAt !== null;

  const accessionBlock = (
    <div className="shrink-0 text-right">
      <p className="text-[9px] font-semibold tracking-[0.14em] text-slate-500 uppercase">Accession no.</p>
      <p className="num text-[15px] leading-tight font-bold text-slate-900">{accession}</p>
    </div>
  );

  const content = (
    <>
      {/* Title */}
      <div className={`${imageLetterhead ? "" : "mt-4 "}flex items-baseline justify-between gap-4`}>
        <h2 className="text-[15px] font-bold tracking-wide text-slate-800 uppercase">
          Radiology Report · {c.modality}
        </h2>
        <span className="text-[11px] text-slate-500">
          {finalized ? "Final report" : "Preliminary"} · {c.bodyPart}
        </span>
      </div>

      {/* Patient & accession box */}
      <dl className="mt-2.5 grid grid-cols-4 gap-x-5 gap-y-2.5 rounded-md border border-slate-300 bg-slate-50 px-4 py-3">
        <div className="col-span-2">
          <Cell label="Patient name" value={c.patientName} />
        </div>
        <Cell label="Age / Gender" value={formatAgeGender(c)} />
        <Cell label="Patient ID" value={c.patientCode?.trim() || "—"} mono />
        <Cell label="Accession no." value={accession} mono />
        <Cell label="Modality" value={c.modality} />
        <div className="col-span-2">
          <Cell label="Examination" value={c.studyDescription?.trim() || `${c.modality} ${c.bodyPart}`} />
        </div>
        <Cell label="Exam date" value={formatDateTime(c.createdAt)} mono />
        <div className="col-span-2">
          <Cell label="Referring physician" value={c.referringDoctor?.trim() || "—"} />
        </div>
        <Cell label="Report finalized" value={c.lockedAt ? formatDateTime(c.lockedAt) : "—"} mono />
      </dl>

      {/* Clinical history */}
      {history && (
        <section className="mt-4 min-w-0 break-inside-avoid">
          <SectionTitle>Clinical history</SectionTitle>
          <p className="rounded-md border border-slate-200 px-3 py-2 text-[11.5px] leading-[1.55] whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-slate-800">
            {history}
          </p>
        </section>
      )}

      {/* Report body */}
      <section className="mt-5 min-w-0 flex-1">
        <SectionTitle>Report</SectionTitle>
        <ReportBody text={c.reportText?.trim() || "No report text."} className="text-[12.5px] leading-[1.65] text-slate-900" />
      </section>

      {/* Addenda added after sign-off, oldest first */}
      {addendums.length > 0 && (
        <section className="mt-6 min-w-0">
          <SectionTitle>Addenda (added after sign-off)</SectionTitle>
          <ol className="space-y-3">
            {addendums.map((a, i) => (
              <li key={`${a.createdAt}-${i}`} className="min-w-0 break-inside-avoid border-l-2 border-sky-700 pl-3">
                <p className="text-[9.5px] font-semibold text-slate-600">
                  Addendum {i + 1} · <span className="num">{formatDateTime(a.createdAt)}</span> ·{" "}
                  {splitDoctorName(a.doctorName).name}
                </p>
                <p className="mt-0.5 text-[12px] leading-[1.6] whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-slate-900">{a.text}</p>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Signature block + QR verification */}
      <footer className="mt-8 break-inside-avoid border-t border-slate-300 pt-4">
        <div className="flex items-end justify-between gap-6">
          <div className="flex items-center gap-3">
            {qrValue && (
              <>
                <div className="rounded-sm border border-slate-300 bg-white p-1.5">
                  <QRCodeSVG value={qrValue} size={96} level="Q" marginSize={0} fgColor="#0f172a" bgColor="#ffffff" />
                </div>
                <div className="max-w-[125px]">
                  <p className="text-[10px] font-semibold text-slate-700">Scan to verify this report</p>
                  <p className="mt-0.5 text-[8.5px] leading-snug text-slate-500">
                    Opens the original signed report{addendums.length > 0 ? " and its addenda" : ""} online.
                  </p>
                </div>
              </>
            )}
          </div>

          <div className="flex items-end gap-4">
            <div className="w-[240px] text-center">
              <div className="flex h-[24mm] items-end justify-center">
                {signatureUrl ? (
                  <img
                    src={signatureUrl}
                    alt={`Signature of ${signerParts.name}`}
                    className="max-h-[24mm] max-w-full object-contain"
                  />
                ) : (
                  <p
                    className="pb-1 text-[21px] leading-tight text-sky-900"
                    style={{ fontFamily: '"Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive' }}
                  >
                    {signerParts.name}
                  </p>
                )}
              </div>
              <div className="border-t border-slate-400 pt-1.5">
                <p className="text-[11.5px] font-semibold text-slate-900">{signerParts.name}</p>
                {signerTitle && <p className="text-[10px] text-slate-600">{signerTitle}</p>}
                <p className="mt-0.5 text-[8.5px] tracking-wide text-slate-500 uppercase">
                  Digitally signed{c.lockedAt ? <> · <span className="num">{formatDateTime(c.lockedAt)}</span></> : null}
                </p>
              </div>
            </div>

            {/* Without an uploaded stamp the sheet carries the generic verified seal. */}
            {!signatureUrl && (
              <div
                className="flex h-[88px] w-[88px] shrink-0 -rotate-12 flex-col items-center justify-center rounded-full border-[3px] border-double border-sky-700 text-sky-700"
                aria-label="Verified official stamp"
              >
                <BadgeCheck size={22} strokeWidth={2.25} />
                <span className="mt-0.5 text-[11px] leading-none font-extrabold tracking-wider">VERIFIED</span>
                <span className="mt-1 text-[7.5px] leading-none font-semibold tracking-widest">OFFICIAL STAMP</span>
              </div>
            )}
          </div>
        </div>
        <p className="mt-3 text-center text-[8.5px] text-slate-400">
          This is an electronically generated report and is valid without a handwritten signature. Any change after
          sign-off is recorded as a signed addendum.
        </p>
      </footer>
    </>
  );

  if (imageLetterhead) {
    return (
      <article className="bg-white text-slate-900">
        <LetterheadFrame
          settings={branding}
          variant="sheet"
          headerFallback={
            <div className="px-[16mm] pt-[8mm]">
              <BuiltInHeader clinic={branding} right={accessionBlock} />
              <div className="mt-3 h-[2px] bg-sky-700" />
              <div className="mt-[2px] h-px bg-slate-300" />
            </div>
          }
          footerFallback={<BuiltInFooterLine clinic={branding} />}
        >
          <div className="flex flex-col px-[16mm]">{content}</div>
        </LetterheadFrame>
      </article>
    );
  }

  return (
    <article className="a4-page bg-white text-slate-900">
      {/* Letterhead */}
      <BuiltInHeader clinic={branding} right={accessionBlock} />
      <div className="mt-3 h-[2px] bg-sky-700" />
      <div className="mt-[2px] h-px bg-slate-300" />
      {content}
    </article>
  );
}
