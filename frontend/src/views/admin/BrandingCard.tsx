import { ImagePlus, RotateCcw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { ClinicLogo } from "../../branding/ClinicLogo";
import { fileToLogoDataUrl, useBranding } from "../../branding/BrandingContext";
import { LetterheadSettings } from "./LetterheadSettings";

const inputCls =
  "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 dark:border-slate-700 dark:bg-slate-950";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
      {children}
    </label>
  );
}

export function BrandingCard() {
  const { branding, updateBranding, resetBranding, saveState, saveError, legacyBranding, importLegacyBranding } =
    useBranding();
  const fileRef = useRef<HTMLInputElement>(null);
  const [logoError, setLogoError] = useState<string | null>(null);

  async function onLogoPicked(file: File | undefined) {
    if (!file) return;
    try {
      updateBranding({ logoDataUrl: await fileToLogoDataUrl(file) });
      setLogoError(null);
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : "Could not load that image.");
    }
  }

  return (
    <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold">Clinic branding</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Used on the login page, top bar and report letterhead.
          </p>
          <p
            role="status"
            className={`mt-1 text-xs ${saveState === "error" ? "text-red-600 dark:text-red-400" : "text-slate-500 dark:text-slate-400"}`}
          >
            {saveState === "saving" && "Saving…"}
            {saveState === "saved" && "All changes saved"}
            {saveState === "error" && `Could not save: ${saveError ?? "unknown error"}`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            resetBranding();
            setLogoError(null);
          }}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <RotateCcw size={13} />
          Reset
        </button>
      </div>

      <div className="space-y-4 p-4">
        {legacyBranding && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            <span>
              Branding saved in this browser (“{legacyBranding.clinicName}”) hasn&rsquo;t been uploaded to the server yet.
            </span>
            <button
              type="button"
              onClick={importLegacyBranding}
              className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 font-semibold text-white hover:bg-amber-500"
            >
              Import &amp; save
            </button>
          </div>
        )}

        {/* Logo */}
        <div className="flex items-center gap-4">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700">
            <ClinicLogo className="h-full w-full" iconSize={28} />
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
              >
                <ImagePlus size={14} />
                {branding.logoDataUrl ? "Replace logo" : "Upload logo"}
              </button>
              {branding.logoDataUrl && (
                <button
                  type="button"
                  onClick={() => updateBranding({ logoDataUrl: null })}
                  className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                void onLogoPicked(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
        </div>
        {logoError && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {logoError}
          </p>
        )}

        <Field label="Clinic name">
          <input
            className={inputCls}
            value={branding.clinicName}
            onChange={(e) => updateBranding({ clinicName: e.target.value })}
          />
        </Field>
        <Field label="Subtitle">
          <input
            className={inputCls}
            value={branding.subtitle}
            onChange={(e) => updateBranding({ subtitle: e.target.value })}
          />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Address">
            <input
              className={inputCls}
              value={branding.address}
              onChange={(e) => updateBranding({ address: e.target.value })}
            />
          </Field>
          <Field label="Phone">
            <input
              className={inputCls}
              value={branding.phone}
              onChange={(e) => updateBranding({ phone: e.target.value })}
            />
          </Field>
        </div>

        <LetterheadSettings />
      </div>
    </section>
  );
}
