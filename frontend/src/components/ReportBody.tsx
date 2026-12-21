import { isHtmlReport, sanitizeReportHtml } from "../lib/reportFormat";

interface ReportBodyProps {
  text: string;
  /** Tailwind text size / leading classes for the body text. */
  className?: string;
  /** Surface contrast: light for A4 print & public QR, dark for reading-room previews. */
  tone?: "light" | "dark";
}

/** "FINDINGS:", "IMPRESSION: Normal study" – an ALL-CAPS label ending in a colon starts a new section. */
const SECTION = /^([A-Z][A-Z0-9 &/()'-]{2,40}):(?:\s+(.*))?$/;

/**
 * Renders a radiology report identically across A4 Print, Print Preview, Public QR, and Prior Studies.
 * - Sanitizes rich-text HTML via DOMPurify allowlist (`p, br, strong, em, u, ul, ol, li, h3, h4`).
 * - Preserves full backwards compatibility with legacy plain-text reports and ALL-CAPS section headings.
 */
export function ReportBody({ text, className = "", tone = "light" }: ReportBodyProps) {
  const toneClass = tone === "dark" ? "report-prose--dark text-slate-300" : "report-prose--light text-slate-900";

  if (isHtmlReport(text)) {
    const cleanHtml = sanitizeReportHtml(text);
    return (
      <div
        className={`report-prose ${toneClass} min-w-0 max-w-full break-words [overflow-wrap:anywhere] ${className}`}
        dangerouslySetInnerHTML={{ __html: cleanHtml }}
      />
    );
  }

  const lines = text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  const headingColor = tone === "dark" ? "text-slate-100" : "text-slate-900";

  return (
    <div className={`report-prose ${toneClass} min-w-0 max-w-full break-words [overflow-wrap:anywhere] ${className}`}>
      {lines.map((line, i) => {
        if (line.trim() === "") return <div key={i} className="h-[0.7em]" aria-hidden />;
        const m = SECTION.exec(line.trim());
        if (m) {
          return (
            <p key={i} className={`${i === 0 ? "" : "mt-[0.35em]"} break-words [overflow-wrap:anywhere]`}>
              <span className={`font-bold tracking-wide ${headingColor}`}>{m[1]}:</span>
              {m[2] ? <span className="whitespace-pre-wrap"> {m[2]}</span> : null}
            </p>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {line}
          </p>
        );
      })}
    </div>
  );
}
