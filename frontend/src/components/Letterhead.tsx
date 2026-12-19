import { useState, type CSSProperties, type ReactNode } from "react";
import { initials } from "../branding/ClinicMark";

/** The letterhead part of the clinic branding (see BrandingContext / the public report payload). */
export interface LetterheadSettings extends ClinicIdentity {
  letterheadMode: "default" | "image";
  headerImageUrl: string | null;
  footerImageUrl: string | null;
  headerHeightMm: number;
  footerHeightMm: number;
}

/** True when the uploaded hospital header/footer should be used (images may still be missing: see the fallbacks). */
export function usesImageLetterhead(s: LetterheadSettings): boolean {
  return s.letterheadMode === "image";
}

interface SpacerTableProps {
  children: ReactNode;
}

/**
 * thead/tfoot spacers: the browser repeats them on every printed page, so the content flow always leaves room for the
 * letterhead bands (which are `position: fixed` in print and therefore also repeat). On screen they collapse to zero.
 */
function SpacerTable({ children }: SpacerTableProps) {
  return (
    <table className="lh-table" role="presentation">
      <thead>
        <tr>
          <td>
            <div className="lh-spacer lh-spacer-h" />
          </td>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>{children}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td>
            <div className="lh-spacer lh-spacer-f" />
          </td>
        </tr>
      </tfoot>
    </table>
  );
}

interface LetterheadFrameProps {
  settings: LetterheadSettings;
  /**
   * `sheet`: a fixed 210 mm wide A4 sheet whose header/footer are pinned to its top/bottom edge (print view and
   * previews). `page`: a responsive page (public report) where the bands sit above/below the content on screen.
   */
  variant: "sheet" | "page";
  /** Shown in the header band while no header image is uploaded or when it fails to load. */
  headerFallback: ReactNode;
  footerFallback: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * Hospital letterhead around a report: the uploaded header image on top and footer image at the bottom, on every
 * printed page. Images are never stretched (`object-fit: contain`); a missing or broken image falls back to the
 * built-in header/footer, so the report can always be printed.
 */
export function LetterheadFrame({ settings, variant, headerFallback, footerFallback, className = "", children }: LetterheadFrameProps) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const headerUrl = settings.headerImageUrl && !failed.includes(settings.headerImageUrl) ? settings.headerImageUrl : null;
  const footerUrl = settings.footerImageUrl && !failed.includes(settings.footerImageUrl) ? settings.footerImageUrl : null;
  const h = settings.headerHeightMm;
  const f = settings.footerHeightMm;
  const fail = (url: string) => setFailed((prev) => (prev.includes(url) ? prev : [...prev, url]));

  const style = { "--lh-h": `${h}mm`, "--lh-f": `${f}mm`, "--lh-gap": "4mm" } as CSSProperties;
  // On a responsive page the band follows the image's printed proportions (210 mm × height); in print, and on the
  // fixed-size sheet, the height comes from the CSS variables instead.
  const bandStyle = (mm: number, url: string | null): CSSProperties | undefined =>
    variant === "page" && url ? { aspectRatio: `210 / ${mm}` } : undefined;

  return (
    <div className={`lh-root lh-${variant} ${className}`} style={style}>
      <div className="lh-band lh-header" style={bandStyle(h, headerUrl)} data-has-image={headerUrl ? "true" : "false"}>
        {headerUrl ? <img src={headerUrl} alt="" draggable={false} onError={() => fail(headerUrl)} /> : headerFallback}
      </div>
      <SpacerTable>{children}</SpacerTable>
      <div className="lh-band lh-footer" style={bandStyle(f, footerUrl)} data-has-image={footerUrl ? "true" : "false"}>
        {footerUrl ? <img src={footerUrl} alt="" draggable={false} onError={() => fail(footerUrl)} /> : footerFallback}
      </div>
    </div>
  );
}

// ── Built-in header / footer (also used as the fallback inside the bands) ─────────────────────────────

interface ClinicIdentity {
  clinicName: string;
  subtitle: string;
  address: string;
  phone: string;
  logoDataUrl: string | null;
}

/** Logo + clinic name block of the A4 letterhead. `right` is an optional right-aligned block (e.g. accession no.). */
export function BuiltInHeader({ clinic, right }: { clinic: ClinicIdentity; right?: ReactNode }) {
  const name = clinic.clinicName.trim() || "Diagnostic Center";
  const contact = [clinic.address.trim(), clinic.phone.trim()].filter(Boolean).join("  ·  ");
  return (
    <header className="flex items-center gap-4">
      {clinic.logoDataUrl ? (
        <img src={clinic.logoDataUrl} alt="" className="h-16 w-16 shrink-0 object-contain" />
      ) : (
        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-sky-700 text-xl font-bold text-white">
          {initials(name)}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900">{name}</h1>
        {clinic.subtitle.trim() && <p className="text-[12px] font-medium text-sky-700">{clinic.subtitle}</p>}
        {contact && <p className="mt-0.5 text-[10.5px] text-slate-500">{contact}</p>}
      </div>
      {right}
    </header>
  );
}

/** One quiet line (name · address · phone) used when no footer image is available. */
export function BuiltInFooterLine({ clinic }: { clinic: ClinicIdentity }) {
  const line = [clinic.clinicName.trim(), clinic.address.trim(), clinic.phone.trim()].filter(Boolean).join("  ·  ");
  return (
    <div className="flex h-full items-end justify-center px-[16mm] pb-[6mm]">
      <p className="w-full border-t border-slate-300 pt-1.5 text-center text-[9px] text-slate-500">{line}</p>
    </div>
  );
}
