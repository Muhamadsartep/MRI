import { useBranding } from "./BrandingContext";

/** Up to two initials from the clinic name, e.g. "Nour Diagnostic Imaging" -> "ND". */
export function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z0-9]/.test(w))
    .map((w) => w.charAt(0).toUpperCase())
    .slice(0, 2)
    .join("");
  return letters || "MC";
}

/**
 * Clinic logo from branding, or a solid blue monogram when no logo is set.
 * Sized by the caller via `className` (e.g. "h-7 w-7 rounded-md").
 */
export function ClinicMark({ className = "h-8 w-8", textClass = "text-xs" }: { className?: string; textClass?: string }) {
  const { branding } = useBranding();

  if (branding.logoDataUrl) {
    return <img src={branding.logoDataUrl} alt="" className={`${className} object-contain`} />;
  }
  return (
    <div className={`${className} ${textClass} flex items-center justify-center bg-sky-700 font-bold text-white`}>
      {initials(branding.clinicName.trim() || "Diagnostic Center")}
    </div>
  );
}
