interface ReportBodyProps {
  text: string;
  /** Tailwind text size / leading classes for the body text. */
  className?: string;
}

/** "FINDINGS:", "IMPRESSION: Normal study" – an ALL-CAPS label ending in a colon starts a new section. */
const SECTION = /^([A-Z][A-Z0-9 &/()'-]{2,40}):(?:\s+(.*))?$/;

/**
 * Renders a plain-text radiology report with its section headings (TECHNIQUE, FINDINGS, IMPRESSION, ...) set in
 * bold small caps and everything else untouched (line breaks and indentation are preserved).
 * Pure presentation: the stored report text is never altered.
 */
export function ReportBody({ text, className = "" }: ReportBodyProps) {
  const lines = text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  return (
    <div className={className}>
      {lines.map((line, i) => {
        if (line.trim() === "") return <div key={i} className="h-[0.7em]" aria-hidden />;
        const m = SECTION.exec(line.trim());
        if (m) {
          return (
            <p key={i} className={i === 0 ? "" : "mt-[0.35em]"}>
              <span className="font-bold tracking-wide text-slate-900">{m[1]}:</span>
              {m[2] ? <span className="whitespace-pre-wrap"> {m[2]}</span> : null}
            </p>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap">
            {line}
          </p>
        );
      })}
    </div>
  );
}
