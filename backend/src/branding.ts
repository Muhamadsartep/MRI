import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { config } from "./config.js";
import {
  isSafeLetterheadName,
  removeLetterheadFile,
  storeLetterhead,
  type LetterheadExt,
  type LetterheadKind,
} from "./services/letterhead.js";

/** Max size of a stored logo data URL (base64 text). The JSON body limit is 2 MB as well. */
const MAX_LOGO_CHARS = 1_900_000;

/** Allowed printed height of the uploaded header / footer images (mm). Values outside are clamped, not rejected. */
export const HEADER_MM = { min: 15, max: 60, default: 30 } as const;
export const FOOTER_MM = { min: 10, max: 45, default: 22 } as const;

type MmRange = { readonly min: number; readonly max: number };
const clampMm = (v: number, r: MmRange): number => Math.min(r.max, Math.max(r.min, Math.round(v * 10) / 10));

const LETTERHEAD_MODES = ["default", "image"] as const;
export type LetterheadMode = (typeof LETTERHEAD_MODES)[number];

const baseFields = {
  clinicName: z.string().trim().min(1, "clinicName is required").max(200),
  subtitle: z.string().trim().max(300),
  address: z.string().trim().max(300),
  phone: z.string().trim().max(100),
  /** Base64 data URL of the logo image, or null to use the placeholder icon. */
  logoDataUrl: z
    .string()
    .max(MAX_LOGO_CHARS, "Logo is too large")
    .regex(/^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/, "Logo must be a base64 image data URL")
    .nullable(),
};

/**
 * Body of `PUT /api/branding`. The letterhead settings are optional: when absent the stored value is kept (older
 * clients that do not know them stay compatible). The image files themselves are only changed through the
 * `/api/admin/branding/header|footer` endpoints, never through this body.
 */
export const brandingSchema = z.object({
  ...baseFields,
  letterheadMode: z.enum(LETTERHEAD_MODES).optional(),
  headerHeightMm: z.number().transform((v) => clampMm(v, HEADER_MM)).optional(),
  footerHeightMm: z.number().transform((v) => clampMm(v, FOOTER_MM)).optional(),
});

export type Branding = z.infer<typeof brandingSchema>;

export const DEFAULT_BRANDING = {
  clinicName: "Diagnostic MRI & CT Center",
  subtitle: "Advanced MRI & CT Diagnostic Center",
  address: "Medical District, Erbil, Iraq",
  phone: "+964 750 000 0000",
  logoDataUrl: null,
} as const;

/** What `branding.json` holds. Lenient on read: a bad letterhead field falls back to its default instead of failing. */
const storedSchema = z.object({
  ...baseFields,
  showShiftSummaryToStaff: z.boolean().default(true),
  updatedAt: z.string().nullable().catch(null),
  letterheadMode: z.enum(LETTERHEAD_MODES).catch("default"),
  headerImagePath: z
    .string()
    .refine((n) => isSafeLetterheadName(n, "header"))
    .nullable()
    .catch(null),
  footerImagePath: z
    .string()
    .refine((n) => isSafeLetterheadName(n, "footer"))
    .nullable()
    .catch(null),
  headerHeightMm: z.number().transform((v) => clampMm(v, HEADER_MM)).catch(HEADER_MM.default),
  footerHeightMm: z.number().transform((v) => clampMm(v, FOOTER_MM)).catch(FOOTER_MM.default),
  headerUpdatedAt: z.string().nullable().catch(null),
  footerUpdatedAt: z.string().nullable().catch(null),
});

/** The full stored record, INCLUDING the internal image file names (never sent to clients as-is). */
export type StoredBranding = z.infer<typeof storedSchema>;

const DEFAULT_STORED: StoredBranding = {
  ...DEFAULT_BRANDING,
  showShiftSummaryToStaff: true,
  updatedAt: null,
  letterheadMode: "default",
  headerImagePath: null,
  footerImagePath: null,
  headerHeightMm: HEADER_MM.default,
  footerHeightMm: FOOTER_MM.default,
  headerUpdatedAt: null,
  footerUpdatedAt: null,
};

/** `branding.json` lives in DATA_DIR (default: ./data, next to where the backend is started). */
const brandingFile = path.join(config.dataDir, "branding.json");

async function readStoredBranding(): Promise<StoredBranding> {
  let contents: string;
  try {
    contents = await readFile(brandingFile, "utf8");
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") {
      return { ...DEFAULT_STORED };
    }
    throw err;
  }
  const parsed = storedSchema.safeParse(JSON.parse(contents));
  if (!parsed.success) throw new Error("Invalid stored branding settings", { cause: parsed.error });
  return parsed.data;
}

export async function readBranding(): Promise<StoredBranding> {
  try {
    return await readStoredBranding();
  } catch {
    // Keep public branding available even if its file cannot be read.
    return { ...DEFAULT_STORED };
  }
}

export async function getShowShiftSummaryToStaff(): Promise<boolean> {
  // An absent/legacy file defaults to true; a read error must not grant staff access.
  return (await readStoredBranding()).showShiftSummaryToStaff;
}

async function writeStored(stored: StoredBranding): Promise<void> {
  await mkdir(path.dirname(brandingFile), { recursive: true });
  // Write to a temp file and rename so a crash never leaves a half-written branding.json.
  const tmp = `${brandingFile}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(stored, null, 2), "utf8");
  await rename(tmp, brandingFile);
}

/**
 * Every read-modify-write of branding.json goes through this queue, so text edits, image uploads and
 * private settings changes cannot overwrite each other.
 */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/** Returns the previous value for the audit log. Private changes leave the public branding timestamp alone. */
export function setShowShiftSummaryToStaff(showShiftSummaryToStaff: boolean): Promise<boolean> {
  return exclusive(async () => {
    const current = await readStoredBranding();
    if (current.showShiftSummaryToStaff !== showShiftSummaryToStaff) {
      await writeStored({ ...current, showShiftSummaryToStaff });
    }
    return current.showShiftSummaryToStaff;
  });
}

/** Saves the text/logo fields and the letterhead settings; images and their versions are left untouched. */
export function writeBranding(input: Branding): Promise<StoredBranding> {
  return exclusive(async () => {
    const current = await readStoredBranding();
    const stored: StoredBranding = {
      ...current,
      clinicName: input.clinicName,
      subtitle: input.subtitle,
      address: input.address,
      phone: input.phone,
      logoDataUrl: input.logoDataUrl,
      letterheadMode: input.letterheadMode ?? current.letterheadMode,
      headerHeightMm: input.headerHeightMm ?? current.headerHeightMm,
      footerHeightMm: input.footerHeightMm ?? current.footerHeightMm,
      updatedAt: new Date().toISOString(),
    };
    await writeStored(stored);
    return stored;
  });
}

/** Stores a new header/footer image, points branding.json at it and deletes the previous file. */
export function replaceLetterheadImage(kind: LetterheadKind, buf: Buffer, ext: LetterheadExt): Promise<StoredBranding> {
  return exclusive(async () => {
    const current = await readStoredBranding();
    const previous = kind === "header" ? current.headerImagePath : current.footerImagePath;
    const name = await storeLetterhead(kind, buf, ext);
    const now = new Date().toISOString();
    const stored: StoredBranding =
      kind === "header"
        ? { ...current, headerImagePath: name, headerUpdatedAt: now, updatedAt: now }
        : { ...current, footerImagePath: name, footerUpdatedAt: now, updatedAt: now };
    try {
      await writeStored(stored);
    } catch (err) {
      await removeLetterheadFile(name);
      throw err;
    }
    if (previous && previous !== name) await removeLetterheadFile(previous);
    return stored;
  });
}

/** Detaches and deletes the header/footer image. The mode is kept: the built-in layout fills the gap. */
export function clearLetterheadImage(kind: LetterheadKind): Promise<{ stored: StoredBranding; hadImage: boolean }> {
  return exclusive(async () => {
    const current = await readStoredBranding();
    const previous = kind === "header" ? current.headerImagePath : current.footerImagePath;
    if (!previous) return { stored: current, hadImage: false };
    const now = new Date().toISOString();
    const stored: StoredBranding =
      kind === "header"
        ? { ...current, headerImagePath: null, headerUpdatedAt: null, updatedAt: now }
        : { ...current, footerImagePath: null, footerUpdatedAt: null, updatedAt: now };
    await writeStored(stored);
    await removeLetterheadFile(previous);
    return { stored, hadImage: true };
  });
}

// ── Public shape ─────────────────────────────────────────────────────────────────────────────────────

export interface PublicBranding {
  clinicName: string;
  subtitle: string;
  address: string;
  phone: string;
  logoDataUrl: string | null;
  letterheadMode: LetterheadMode;
  headerHeightMm: number;
  footerHeightMm: number;
  /** `/api/public/branding/header?v=<ms>` or null. The `v` value changes with every upload (cache busting). */
  headerImageUrl: string | null;
  footerImageUrl: string | null;
  headerUpdatedAt: string | null;
  footerUpdatedAt: string | null;
}

/** The version token used in `?v=`: the upload time in epoch milliseconds. */
export function letterheadVersion(updatedAt: string | null): string | null {
  if (!updatedAt) return null;
  const ms = Date.parse(updatedAt);
  return Number.isFinite(ms) ? String(ms) : null;
}

function imageUrl(kind: LetterheadKind, path: string | null, updatedAt: string | null): string | null {
  if (!path) return null;
  const v = letterheadVersion(updatedAt);
  return `/api/public/branding/${kind}${v ? `?v=${v}` : ""}`;
}

/** Everything a browser may know about the branding: file names stay on the server. */
export function toPublicBranding(s: StoredBranding): PublicBranding {
  return {
    clinicName: s.clinicName,
    subtitle: s.subtitle,
    address: s.address,
    phone: s.phone,
    logoDataUrl: s.logoDataUrl,
    letterheadMode: s.letterheadMode,
    headerHeightMm: s.headerHeightMm,
    footerHeightMm: s.footerHeightMm,
    headerImageUrl: imageUrl("header", s.headerImagePath, s.headerUpdatedAt),
    footerImageUrl: imageUrl("footer", s.footerImagePath, s.footerUpdatedAt),
    headerUpdatedAt: s.headerUpdatedAt,
    footerUpdatedAt: s.footerUpdatedAt,
  };
}
