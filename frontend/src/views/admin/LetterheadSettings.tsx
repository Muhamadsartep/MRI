import { ImagePlus, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import {
  FOOTER_MM,
  HEADER_MM,
  useBranding,
  type LetterheadKind,
  type LetterheadMode,
} from "../../branding/BrandingContext";
import { useConfirm } from "../../components/ConfirmDialog";
import { BuiltInFooterLine, BuiltInHeader, LetterheadFrame, usesImageLetterhead } from "../../components/Letterhead";
import { ButtonSpinner } from "../../components/Loading";
import { getErrorMessage } from "../../lib/api";

const MAX_BYTES = 3 * 1024 * 1024;
const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];

const KIND_INFO: Record<LetterheadKind, { label: string; hint: string; range: { min: number; max: number; default: number } }> = {
  header: { label: "Header image", hint: "2480 × 350 px / 210 × 30 mm, 300 DPI", range: HEADER_MM },
  footer: { label: "Footer image", hint: "2480 × 260 px / 210 × 22 mm, 300 DPI", range: FOOTER_MM },
};

const MODES: { id: LetterheadMode; label: string; description: string }[] = [
  { id: "default", label: "Built-in Clinic Header", description: "Logo, clinic name and contact line from the fields above." },
  { id: "image", label: "Uploaded Hospital Header & Footer", description: "Your own letterhead artwork on every page." },
];

/** One upload / replace / remove box. Changes are saved immediately (an upload is a separate request). */
function ImageBox({ kind }: { kind: LetterheadKind }) {
  const { branding, uploadLetterhead, removeLetterhead } = useBranding();
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const info = KIND_INFO[kind];
  const url = kind === "header" ? branding.headerImageUrl : branding.footerImageUrl;
  const heightMm = kind === "header" ? branding.headerHeightMm : branding.footerHeightMm;

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!ACCEPTED.includes(file.type)) {
      setError("Choose a PNG, JPG or WebP image.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(`The image is ${(file.size / 1048576).toFixed(1)} MB; the limit is 3 MB.`);
      return;
    }
    setBusy(true);
    try {
      await uploadLetterhead(kind, file);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    const ok = await confirm({
      title: `Remove ${info.label.toLowerCase()}?`,
      message: `Printed reports will use the built-in ${kind} until a new image is uploaded.`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await removeLetterhead(kind);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{info.label}</h4>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
          >
            {busy ? <ButtonSpinner /> : <ImagePlus size={14} />}
            {url ? "Replace" : "Upload"}
          </button>
          {url && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void remove()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Trash2 size={14} />
              Remove
            </button>
          )}
        </div>
      </div>
      <input
        ref={input}
        type="file"
        accept={ACCEPTED.join(",")}
        className="sr-only"
        tabIndex={-1}
        aria-label={info.label}
        onChange={(e) => void pick(e.target.files?.[0])}
      />
      {/* Shown at the printed proportions (210 mm × the chosen height) on white paper. */}
      <div
        className="flex w-full items-center justify-center overflow-hidden rounded-md border border-dashed border-slate-300 bg-white dark:border-slate-600"
        style={{ aspectRatio: `210 / ${heightMm}` }}
      >
        {url ? (
          <img src={url} alt={`${info.label} preview`} className="h-full w-full object-contain" />
        ) : (
          <span className="px-2 text-center text-xs text-slate-400">No {kind} image uploaded</span>
        )}
      </div>
      <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
        Recommended <span className="num">{info.hint}</span>. PNG, JPG or WebP, up to 3 MB.
      </p>
      {error && (
        <p role="alert" className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

/** Millimetre input + slider. The number is committed on blur/Enter so typing "45" never snaps at "4". */
function MmControl({
  label,
  value,
  range,
  onChange,
}: {
  label: string;
  value: number;
  range: { min: number; max: number };
  onChange: (mm: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  function commit() {
    if (draft === null) return;
    const n = Number(draft);
    setDraft(null);
    if (draft.trim() !== "" && Number.isFinite(n)) onChange(Math.min(range.max, Math.max(range.min, Math.round(n * 10) / 10)));
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</label>
        <input
          type="number"
          inputMode="decimal"
          min={range.min}
          max={range.max}
          step={1}
          value={draft ?? value}
          aria-label={label}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
          className="num w-20 rounded-md border border-slate-300 bg-white px-2 py-1 text-right text-sm outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 dark:border-slate-700 dark:bg-slate-950"
        />
      </div>
      <input
        type="range"
        min={range.min}
        max={range.max}
        step={1}
        value={value}
        aria-label={`${label} slider`}
        onChange={(e) => {
          setDraft(null);
          onChange(Number(e.target.value));
        }}
        className="w-full accent-sky-600"
      />
      <p className="num text-[11px] text-slate-400">
        {range.min}–{range.max} mm
      </p>
    </div>
  );
}

const A4_PX = 794; // 210 mm at 96 dpi

/** Sample report content, so the admin can judge how the letterhead frames real text and the signature zone. */
function SampleReport() {
  const bar = (w: string) => <div className="h-[7px] rounded-full bg-slate-200" style={{ width: w }} />;
  return (
    <div className="flex flex-col px-[16mm] text-slate-900">
      <div className="flex items-baseline justify-between">
        <p className="text-[15px] font-bold tracking-wide text-slate-800 uppercase">Radiology Report · MRI</p>
        <p className="text-[11px] text-slate-500">Final report · Brain</p>
      </div>
      <div className="mt-2.5 grid grid-cols-4 gap-3 rounded-md border border-slate-300 bg-slate-50 px-4 py-3">
        {["Patient name", "Age / Gender", "Patient ID", "Accession no."].map((l) => (
          <div key={l} className="space-y-1">
            <p className="text-[8.5px] font-semibold tracking-wider text-slate-500 uppercase">{l}</p>
            {bar("80%")}
          </div>
        ))}
      </div>
      <p className="mt-5 text-[9.5px] font-semibold tracking-[0.14em] text-slate-500 uppercase">Report</p>
      <div className="mt-2 space-y-[9px]">
        {["100%", "96%", "99%", "92%", "100%", "70%", "100%", "97%", "88%", "100%", "94%", "55%"].map((w, i) => (
          <div key={i}>{bar(w)}</div>
        ))}
      </div>
      <div className="mt-8 flex items-end justify-between border-t border-slate-300 pt-4">
        <div className="flex h-[24mm] w-[24mm] items-center justify-center border border-slate-300 text-[8px] text-slate-400">QR</div>
        <div className="w-[240px] text-center">
          <div className="flex h-[24mm] items-center justify-center rounded border border-dashed border-slate-400 text-[10px] text-slate-400">
            Signature / stamp zone
          </div>
          <div className="border-t border-slate-400 pt-1.5 text-[11.5px] font-semibold">Dr. Radiologist Name</div>
        </div>
      </div>
    </div>
  );
}

/** Scaled A4 sheet using the real letterhead component, so what you see here is what is printed. */
function LivePreview() {
  const { branding } = useBranding();
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const measure = () => setScale(Math.min(1, el.clientWidth / A4_PX));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const image = usesImageLetterhead(branding);
  const sheetHeight = (297 / 25.4) * 96;
  return (
    <div>
      <div ref={outer} className="mx-auto w-full max-w-[460px]" style={{ height: sheetHeight * scale }}>
        <div
          className="origin-top-left overflow-hidden bg-white shadow-sm ring-1 ring-slate-300"
          style={{ width: "210mm", height: "297mm", transform: `scale(${scale})` }}
          aria-label="A4 letterhead preview"
        >
          {image ? (
            <LetterheadFrame
              settings={branding}
              variant="sheet"
              headerFallback={
                <div className="px-[16mm] pt-[8mm]">
                  <BuiltInHeader clinic={branding} />
                </div>
              }
              footerFallback={<BuiltInFooterLine clinic={branding} />}
            >
              <SampleReport />
            </LetterheadFrame>
          ) : (
            <div className="px-[16mm] py-[14mm]">
              <BuiltInHeader clinic={branding} />
              <div className="mt-3 h-[2px] bg-sky-700" />
              <div className="mt-[2px] mb-4 h-px bg-slate-300" />
              <SampleReport />
            </div>
          )}
        </div>
      </div>
      <p className="mt-2 text-center text-xs text-slate-500 dark:text-slate-400">
        Live A4 preview with sample text, the signature zone and the QR code.
      </p>
    </div>
  );
}

/** Admin: choose the report letterhead (built-in vs uploaded hospital header/footer) and check how it fits. */
export function LetterheadSettings() {
  const { branding, updateBranding } = useBranding();
  const imageMode = usesImageLetterhead(branding);
  const missing = [!branding.headerImageUrl && "header", !branding.footerImageUrl && "footer"].filter(Boolean);

  return (
    <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
      <div>
        <h3 className="text-sm font-semibold">Report letterhead</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Used on the printed A4 report and the public QR report page. The compact payment receipt always keeps the
          simple text + logo layout.
        </p>
      </div>

      <div role="radiogroup" aria-label="Letterhead mode" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {MODES.map((m) => {
          const active = branding.letterheadMode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => updateBranding({ letterheadMode: m.id })}
              className={`rounded-lg border p-3 text-left transition-colors ${
                active
                  ? "border-sky-500 bg-sky-50 ring-1 ring-sky-500 dark:bg-sky-500/10"
                  : "border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
              }`}
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full border ${active ? "border-sky-600" : "border-slate-400"}`}
                >
                  {active && <span className="h-2 w-2 rounded-full bg-sky-600" />}
                </span>
                {m.label}
              </span>
              <span className="mt-1 block pl-6 text-xs text-slate-500 dark:text-slate-400">{m.description}</span>
            </button>
          );
        })}
      </div>

      {imageMode && missing.length > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          No {missing.join(" or ")} image uploaded yet: the built-in {missing.join(" / ")} is printed in its place.
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
        <div className="space-y-4">
          <ImageBox kind="header" />
          <ImageBox kind="footer" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <MmControl
              label="Header Height (mm)"
              value={branding.headerHeightMm}
              range={HEADER_MM}
              onChange={(mm) => updateBranding({ headerHeightMm: mm })}
            />
            <MmControl
              label="Footer Height (mm)"
              value={branding.footerHeightMm}
              range={FOOTER_MM}
              onChange={(mm) => updateBranding({ footerHeightMm: mm })}
            />
          </div>
          {!imageMode && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Images and heights are stored now but only used when &ldquo;Uploaded Hospital Header &amp; Footer&rdquo; is selected.
            </p>
          )}
        </div>
        <LivePreview />
      </div>
    </div>
  );
}
