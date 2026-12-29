import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, getErrorMessage } from "../lib/api";

export type LetterheadMode = "default" | "image";

/** Allowed printed heights of the uploaded letterhead images (mm); mirrors the backend clamp. */
export const HEADER_MM = { min: 15, max: 60, default: 30 } as const;
export const FOOTER_MM = { min: 10, max: 45, default: 22 } as const;

export interface Branding {
  clinicName: string;
  subtitle: string;
  address: string;
  phone: string;
  /** Base64 data URL, or null to use the placeholder icon. */
  logoDataUrl: string | null;
  /** "default" = built-in clinic header; "image" = the uploaded hospital header and footer images. */
  letterheadMode: LetterheadMode;
  headerHeightMm: number;
  footerHeightMm: number;
  /** Read-only, set by the server (cache-busted `?v=` URL). Changed only through upload/remove, never saved via PUT. */
  headerImageUrl: string | null;
  footerImageUrl: string | null;
}

export const DEFAULT_BRANDING: Branding = {
  clinicName: "Diagnostic MRI & CT Center",
  subtitle: "Advanced MRI & CT Diagnostic Center",
  address: "Medical District, Erbil, Iraq",
  phone: "+964 750 000 0000",
  logoDataUrl: null,
  letterheadMode: "default",
  headerHeightMm: HEADER_MM.default,
  footerHeightMm: FOOTER_MM.default,
  headerImageUrl: null,
  footerImageUrl: null,
};

export type LetterheadKind = "header" | "footer";

/** Server payload: the branding plus when an admin last saved it (null = still the defaults). */
interface BrandingResponse extends Branding {
  updatedAt: string | null;
}

export type SaveState = "idle" | "saving" | "saved" | "error";

/** Last server value, only used to avoid a flash of default branding while the request is in flight. */
const CACHE_KEY = "branding.cache";
/** Where branding lived before it moved to the server (per device). Read once, for the import offer. */
const LEGACY_KEY = "branding";
const SAVE_DEBOUNCE_MS = 600;

function parseBranding(raw: string | null): Branding | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Record<keyof Branding, unknown>>;
    if (!p || typeof p !== "object") return null;
    const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
    const mm = (v: unknown, r: { min: number; max: number; default: number }) =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : r.default;
    const url = (v: unknown) => (typeof v === "string" && v.startsWith("/api/public/branding/") ? v : null);
    return {
      clinicName: str(p.clinicName, DEFAULT_BRANDING.clinicName),
      subtitle: str(p.subtitle, DEFAULT_BRANDING.subtitle),
      address: str(p.address, DEFAULT_BRANDING.address),
      phone: str(p.phone, DEFAULT_BRANDING.phone),
      logoDataUrl: typeof p.logoDataUrl === "string" ? p.logoDataUrl : null,
      letterheadMode: p.letterheadMode === "image" ? "image" : "default",
      headerHeightMm: mm(p.headerHeightMm, HEADER_MM),
      footerHeightMm: mm(p.footerHeightMm, FOOTER_MM),
      headerImageUrl: url(p.headerImageUrl),
      footerImageUrl: url(p.footerImageUrl),
    };
  } catch {
    return null;
  }
}

function readStored(key: string): Branding | null {
  try {
    return parseBranding(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function sameBranding(a: Branding, b: Branding): boolean {
  return (
    a.clinicName === b.clinicName &&
    a.subtitle === b.subtitle &&
    a.address === b.address &&
    a.phone === b.phone &&
    a.logoDataUrl === b.logoDataUrl
  );
}

function pickBranding(r: Branding): Branding {
  return {
    clinicName: r.clinicName,
    subtitle: r.subtitle,
    address: r.address,
    phone: r.phone,
    logoDataUrl: r.logoDataUrl,
    letterheadMode: r.letterheadMode,
    headerHeightMm: r.headerHeightMm,
    footerHeightMm: r.footerHeightMm,
    headerImageUrl: r.headerImageUrl,
    footerImageUrl: r.footerImageUrl,
  };
}

interface BrandingContextValue {
  branding: Branding;
  /** Applies the change immediately and saves it to the server shortly after (admins only). */
  updateBranding: (patch: Partial<Branding>) => void;
  resetBranding: () => void;
  /** Uploads a letterhead header/footer image right away (not debounced). Rejects with a readable error. */
  uploadLetterhead: (kind: LetterheadKind, file: File) => Promise<void>;
  removeLetterhead: (kind: LetterheadKind) => Promise<void>;
  saveState: SaveState;
  saveError: string | null;
  /** Branding that an older version stored in this browser, offered once if the server has none. */
  legacyBranding: Branding | null;
  importLegacyBranding: () => void;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

export function useBranding(): BrandingContextValue {
  const ctx = useContext(BrandingContext);
  if (!ctx) throw new Error("useBranding must be used inside <BrandingProvider>");
  return ctx;
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<Branding>(() => readStored(CACHE_KEY) ?? DEFAULT_BRANDING);
  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [legacy, setLegacy] = useState<Branding | null>(() => {
    const l = readStored(LEGACY_KEY);
    return l && !sameBranding(l, DEFAULT_BRANDING) ? l : null;
  });
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  const latest = useRef(branding);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load the clinic branding from the server (public endpoint, so the login page can show it).
  useEffect(() => {
    let cancelled = false;
    api
      .get<BrandingResponse>("/api/branding", { silent: true })
      .then((res) => {
        if (cancelled || dirty.current) return; // never clobber an edit made while loading
        const next = pickBranding(res.data);
        latest.current = next;
        setBranding(next);
        setServerConfigured(res.data.updatedAt !== null);
      })
      .catch(() => {
        // Server unreachable: keep showing the cached/default branding.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(branding));
    } catch (err) {
      console.warn("Could not cache branding (storage full?)", err);
    }
    document.title = `${branding.clinicName.trim() || DEFAULT_BRANDING.clinicName} – RIS`;
  }, [branding]);

  const save = useCallback(async () => {
    timer.current = null;
    const toSave = latest.current;
    setSaveState("saving");
    try {
      // The image URLs belong to the server (upload/remove endpoints); everything else is saved here.
      const { headerImageUrl: _h, footerImageUrl: _f, ...body } = toSave;
      await api.put("/api/branding", body, { silent: true });
      if (latest.current === toSave) dirty.current = false;
      setServerConfigured(true);
      setLegacy(null);
      try {
        localStorage.removeItem(LEGACY_KEY);
      } catch {
        // ignore
      }
      setSaveError(null);
      setSaveState("saved");
    } catch (err) {
      setSaveError(getErrorMessage(err));
      setSaveState("error");
    }
  }, []);

  const apply = useCallback(
    (next: Branding) => {
      latest.current = next;
      dirty.current = true;
      setBranding(next);
      setSaveState("saving");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_DEBOUNCE_MS);
    },
    [save],
  );

  useEffect(() => {
    if (saveState !== "saving") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saveState]);

  const updateBranding = useCallback((patch: Partial<Branding>) => apply({ ...latest.current, ...patch }), [apply]);
  // Reset restores the text/logo/mode defaults; uploaded letterhead images stay (remove them explicitly).
  const resetBranding = useCallback(
    () =>
      apply({
        ...DEFAULT_BRANDING,
        headerImageUrl: latest.current.headerImageUrl,
        footerImageUrl: latest.current.footerImageUrl,
      }),
    [apply],
  );

  /** Merges only the server-owned image URLs of a letterhead response into the current (possibly unsaved) state. */
  const adoptImageUrls = useCallback((r: Pick<Branding, "headerImageUrl" | "footerImageUrl">) => {
    const next = { ...latest.current, headerImageUrl: r.headerImageUrl, footerImageUrl: r.footerImageUrl };
    latest.current = next;
    setBranding(next);
    setServerConfigured(true);
  }, []);

  const uploadLetterhead = useCallback(
    async (kind: LetterheadKind, file: File) => {
      const form = new FormData();
      form.append("file", file);
      const res = await api.post<BrandingResponse>(`/api/admin/branding/${kind}`, form, { timeout: 60_000 });
      adoptImageUrls(res.data);
    },
    [adoptImageUrls],
  );

  const removeLetterhead = useCallback(
    async (kind: LetterheadKind) => {
      const res = await api.delete<BrandingResponse>(`/api/admin/branding/${kind}`);
      adoptImageUrls(res.data);
    },
    [adoptImageUrls],
  );
  const importLegacyBranding = useCallback(() => {
    if (legacy) {
      apply({ ...legacy, headerImageUrl: latest.current.headerImageUrl, footerImageUrl: latest.current.footerImageUrl });
    }
  }, [apply, legacy]);

  const value = useMemo<BrandingContextValue>(
    () => ({
      branding,
      updateBranding,
      resetBranding,
      uploadLetterhead,
      removeLetterhead,
      saveState,
      saveError,
      // Only offer the import once we know the server really has nothing saved.
      legacyBranding: serverConfigured === false ? legacy : null,
      importLegacyBranding,
    }),
    [
      branding,
      updateBranding,
      resetBranding,
      uploadLetterhead,
      removeLetterhead,
      saveState,
      saveError,
      serverConfigured,
      legacy,
      importLegacyBranding,
    ],
  );

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

const MAX_LOGO_PX = 512;
const MAX_LOGO_CHARS = 1_900_000;

/** Reads an image file and returns a (downscaled) base64 PNG data URL. */
export function fileToLogoDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith("image/")) {
      reject(new Error("Please choose an image file (PNG, JPG, SVG…)."));
      return;
    }
    const resolveChecked = (dataUrl: string) => {
      if (dataUrl.length > MAX_LOGO_CHARS) {
        reject(new Error("Logo image is too large (max ~1.4 MB). Choose a smaller image."));
        return;
      }
      resolve(dataUrl);
    };
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the image file."));
    reader.onload = () => {
      const original = reader.result;
      if (typeof original !== "string") {
        reject(new Error("Could not read the image file."));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error("That file is not a valid image."));
      img.onload = () => {
        const { naturalWidth: w, naturalHeight: h } = img;
        if (w === 0 || h === 0) {
          resolveChecked(original); // e.g. SVG without intrinsic size: keep as-is
          return;
        }
        const scale = Math.min(1, MAX_LOGO_PX / Math.max(w, h));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolveChecked(original);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolveChecked(canvas.toDataURL("image/png"));
      };
      img.src = original;
    };
    reader.readAsDataURL(file);
  });
}
