import type { CaseRecord } from "../types/case";

export function formatDateTime(iso: string): string {
  return formatStamp(iso);
}

/** Fixed-width local timestamp for tables and logs: "2026-12-16 14:32". Pair with the `num` class. */
export function formatStamp(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Accession / ID shown in worklists: the patient code when there is one, otherwise a short case reference. */
export function accessionOf(c: Pick<CaseRecord, "id" | "patientCode">): string {
  return c.patientCode?.trim() || c.id.slice(-8).toUpperCase();
}

export function formatAgeGender(c: Pick<CaseRecord, "patientAge" | "patientGender">): string {
  const parts: string[] = [];
  if (c.patientAge !== null) parts.push(`${c.patientAge}y`);
  if (c.patientGender) parts.push(c.patientGender);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function formatIQD(amount: number): string {
  return `${amount.toLocaleString("en-US")} IQD`;
}

/** "Dr. Karwan Ahmed - Consultant Radiologist" -> { name, title }. */
export function splitDoctorName(full: string | null): { name: string; title: string } {
  if (!full) return { name: "—", title: "" };
  const [name, ...rest] = full.split(/\s+[-–—]\s+/);
  return { name: (name ?? full).trim(), title: rest.join(" - ").trim() };
}

/** Compact relative time, e.g. "5m ago", "3h ago", "2d ago". */
export function timeAgo(iso: string): string {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
