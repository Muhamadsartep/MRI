import { Building2 } from "lucide-react";
import { useBranding } from "./BrandingContext";

/** Clinic logo from branding settings, or a dashed placeholder when none is set. */
export function ClinicLogo({ className = "h-9 w-9", iconSize = 18 }: { className?: string; iconSize?: number }) {
  const { branding } = useBranding();

  if (branding.logoDataUrl) {
    return <img src={branding.logoDataUrl} alt={`${branding.clinicName} logo`} className={`${className} object-contain`} />;
  }
  return (
    <div
      className={`${className} flex items-center justify-center rounded-lg border border-dashed border-slate-300 text-slate-400 dark:border-slate-600 dark:text-slate-500`}
      title="Clinic logo placeholder (set one in Admin → Branding)"
    >
      <Building2 size={iconSize} aria-hidden />
    </div>
  );
}
