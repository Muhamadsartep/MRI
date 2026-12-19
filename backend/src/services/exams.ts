import type { ExamCatalog } from "../generated/prisma/client.js";
import { PRICE_BY_MODALITY, type Modality } from "../domain.js";
import { prisma } from "../db.js";

const squash = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Finds the active catalog exam that best matches a DICOM StudyDescription for the given modality.
 * Matching is case-insensitive and partial in both directions ("MRI BRAIN W/O CONTRAST" matches the
 * catalog entry "MRI Brain"; "Brain" matches "MRI Brain"). The most specific (longest) matching name wins.
 */
export async function matchExam(
  studyDescription: string | null | undefined,
  modality: Modality,
): Promise<ExamCatalog | null> {
  const description = squash(studyDescription ?? "");
  if (description.length < 3) return null;

  const candidates = await prisma.examCatalog.findMany({ where: { active: true, modality } });
  let best: { exam: ExamCatalog; score: number } | null = null;
  for (const exam of candidates) {
    const name = squash(exam.name);
    if (name.length === 0) continue;
    let score = 0;
    if (name === description) score = 1000 + name.length;
    else if (description.includes(name) || name.includes(description)) score = Math.min(name.length, description.length);
    if (score > 0 && (!best || score > best.score)) best = { exam, score };
  }
  return best?.exam ?? null;
}

/** The catalog price when an exam is known, else the modality default (IQD, whole numbers). */
export function examPrice(exam: ExamCatalog | null, modality: Modality): number {
  return Math.round(exam ? exam.defaultPrice : PRICE_BY_MODALITY[modality]);
}
