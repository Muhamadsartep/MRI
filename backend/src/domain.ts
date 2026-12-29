import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Case } from "./generated/prisma/client.js";

export const MODALITIES = ["MRI", "CT", "XRAY"] as const;
export const URGENCIES = ["ROUTINE", "STAT"] as const;
export const STATUSES = ["PENDING", "REPORTED", "PRINTED"] as const;
export const PAYMENT_STATUSES = ["PAID", "UNPAID", "PARTIAL"] as const;

export const ROLES = ["STAFF", "DOCTOR", "ADMIN"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export type Modality = (typeof MODALITIES)[number];
export type Urgency = (typeof URGENCIES)[number];
export type CaseStatus = (typeof STATUSES)[number];

/** Default price per study in IQD. */
export const PRICE_BY_MODALITY: Record<Modality, number> = {
  MRI: 25000,
  CT: 15000,
  XRAY: 5000,
};

export const modalitySchema = z.enum(MODALITIES);
export const urgencySchema = z.enum(URGENCIES);
export const statusSchema = z.enum(STATUSES);
export const paymentStatusSchema = z.enum(PAYMENT_STATUSES);

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * The amount collected for a case, kept consistent with its payment status:
 * PAID => everything, UNPAID => nothing, PARTIAL => the requested amount clamped to 0..finalPrice.
 */
export function resolvePaidAmount(status: PaymentStatus, finalPrice: number, requested: number | null | undefined): number {
  const cappedFinal = Math.max(Math.round(finalPrice), 0);
  if (status === "PAID") return cappedFinal;
  if (status === "UNPAID") return 0;
  const wanted = typeof requested === "number" && Number.isFinite(requested) ? requested : 0;
  return Math.min(Math.max(Math.round(wanted), 0), cappedFinal);
}

export type CaseWithUrl = Case & { ohifUrl: string | null };

/**
 * Always a same-origin relative path: the server proxies /ohif to Orthanc, so the link works on
 * localhost and behind a public tunnel alike. It is derived from the stored StudyInstanceUID on
 * every read, so rows created before this change get the relative form too (nothing is stored).
 */
export function buildOhifUrl(studyInstanceUid: string | null): string | null {
  if (!studyInstanceUid) return null;
  return `/ohif/viewer?StudyInstanceUIDs=${encodeURIComponent(studyInstanceUid)}`;
}

/**
 * DICOM person names look like "Family^Given^Middle^Prefix^Suffix" (optionally with "=" separated
 * ideographic / phonetic groups). Turns that into "Family Given Middle Prefix Suffix"; plain names and
 * empty values pass through unchanged (empty becomes "").
 */
export function cleanDicomName(value: string | null | undefined): string {
  if (!value) return "";
  const alphabetic = value.split("=")[0] ?? "";
  return alphabetic.replace(/\^+/g, " ").replace(/\s+/g, " ").trim();
}

/** Lower-cases and collapses whitespace so "  ALI  Hassan " equals "ali hassan". */
export function normalizeName(value: string | null | undefined): string {
  return cleanDicomName(value).toLowerCase();
}

/** Keeps only digits and a leading "+", so "0770 123-4567" and "07701234567" compare equal. */
export function normalizePhone(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D+/g, "");
  return digits === "" ? "" : `${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

/** Maps a DICOM Modality code (or one of our own labels) to a RIS modality; null when unsupported. */
export function mapDicomModality(code: string | null | undefined): Modality | null {
  switch ((code ?? "").trim().toUpperCase()) {
    case "MR":
    case "MRI":
      return "MRI";
    case "CT":
      return "CT";
    case "CR":
    case "DX":
    case "XRAY":
      return "XRAY";
    default:
      return null;
  }
}

/** The columns of a `User` needed to show a signature/stamp (select these when loading `Case.signedBy`). */
export interface SignerUser {
  id: string;
  fullName: string;
  medicalTitle: string | null;
  signaturePath: string | null;
}

/** What clients get about the radiologist who signed a report. Never contains the stored file name. */
export interface CaseSigner {
  id: string;
  fullName: string;
  medicalTitle: string | null;
  /** Same-origin image URL (login required; cache-busted with `?v=`); null when no signature was uploaded. */
  signatureUrl: string | null;
}

/** `/api/public/signatures/:userId?v=<version>`; the version changes whenever a new image is uploaded. */
export function signatureUrlFor(userId: string, signaturePath: string | null): string | null {
  if (!signaturePath) return null;
  const version = signaturePath.replace(/\.[A-Za-z0-9]+$/, "");
  return `/api/public/signatures/${encodeURIComponent(userId)}?v=${encodeURIComponent(version)}`;
}

export function signerFrom(user: SignerUser | null | undefined): CaseSigner | null {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.fullName,
    medicalTitle: user.medicalTitle,
    signatureUrl: signatureUrlFor(user.id, user.signaturePath),
  };
}

/** Adds the derived viewer URL and (when the case was loaded with `signedBy`) the `signer` block. */
export function withOhifUrl<T extends Case & { signedBy?: SignerUser | null }>(
  c: T,
): Omit<T, "signedBy"> & { ohifUrl: string | null; signer: CaseSigner | null } {
  const { signedBy, ...rest } = c;
  return { ...rest, ohifUrl: buildOhifUrl(c.studyInstanceUid), signer: signerFrom(signedBy) };
}

/** 192 random bits as URL-safe base64 (32 chars): the unguessable key behind a public report QR code. */
export function newReportToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Tokens are generated by `newReportToken` (or the migration backfill: hex): reject anything else early. */
export function isPlausibleReportToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{20,128}$/.test(value);
}