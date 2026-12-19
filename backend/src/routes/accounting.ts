import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../auth.js";
import { getShowShiftSummaryToStaff } from "../branding.js";
import { calendarDay, dayRange } from "../clinicDay.js";
import { prisma } from "../db.js";
import { modalitySchema, normalizeName, paymentStatusSchema } from "../domain.js";
import type { Prisma } from "../generated/prisma/client.js";

interface AccountingRow {
  doctorName: string;
  mriCount: number;
  ctCount: number;
  xrayCount: number;
  totalCases: number;
  totalAmount: number;
}

export const accountingRouter: Router = Router();

// Doctor payouts: admin only. (Each route here carries its own role check; the router itself is not guarded.)
accountingRouter.get("/", requireRole("ADMIN"), async (_req, res) => {
  const groups = await prisma.case.groupBy({
    by: ["doctorName", "modality"],
    where: { status: { in: ["REPORTED", "PRINTED"] }, doctorName: { not: null } },
    _count: { _all: true },
    _sum: { price: true },
  });

  const byDoctor = new Map<string, AccountingRow>();
  for (const g of groups) {
    if (g.doctorName === null) continue;
    const row =
      byDoctor.get(g.doctorName) ??
      ({ doctorName: g.doctorName, mriCount: 0, ctCount: 0, xrayCount: 0, totalCases: 0, totalAmount: 0 } satisfies AccountingRow);

    if (g.modality === "MRI") row.mriCount += g._count._all;
    else if (g.modality === "CT") row.ctCount += g._count._all;
    else if (g.modality === "XRAY") row.xrayCount += g._count._all;
    row.totalCases += g._count._all;
    row.totalAmount += g._sum.price ?? 0;
    byDoctor.set(g.doctorName, row);
  }

  const rows = [...byDoctor.values()].sort((a, b) => b.totalAmount - a.totalAmount);
  res.json(rows);
});

// ── Clinic accounting summary (money in, referring doctors) ────────────────────────────────────────

const emptyToUndefined = (v: unknown): unknown => (typeof v === "string" && v.trim() === "" ? undefined : v);
const dayString = z.preprocess(emptyToUndefined, z.iso.date().optional());

const summaryQuerySchema = z.object({
  from: dayString,
  to: dayString,
  modality: z.preprocess(emptyToUndefined, modalitySchema.optional()),
  referringDoctor: z.preprocess(emptyToUndefined, z.string().trim().max(200).optional()),
  /** A status, or OUTSTANDING = still owes money (UNPAID + PARTIAL). */
  paymentStatus: z.preprocess(emptyToUndefined, z.union([paymentStatusSchema, z.literal("OUTSTANDING")]).optional()),
});

const NO_REFERRER = "— No referring doctor —";

interface Totals {
  cases: number;
  gross: number;
  discount: number;
  net: number;
  /** Money actually collected (paid in full or in part). */
  collected: number;
  /** net - collected: what patients still owe. */
  balance: number;
}

const emptyTotals = (): Totals => ({ cases: 0, gross: 0, discount: 0, net: 0, collected: 0, balance: 0 });

/** Collected amount of one case, never outside 0..finalPrice even if a row is inconsistent. */
function collectedOf(c: { finalPrice: number; paidAmount: number }): number {
  return Math.min(Math.max(c.paidAmount, 0), c.finalPrice);
}

function addTo(t: Totals, c: { price: number; discount: number; finalPrice: number; paidAmount: number }): void {
  const paid = collectedOf(c);
  t.cases += 1;
  t.gross += c.price;
  t.discount += c.discount;
  t.net += c.finalPrice;
  t.collected += paid;
  t.balance += c.finalPrice - paid;
}

const MAX_SUMMARY_CASES = 5000;

/**
 * Revenue summary over exam dates. ADMIN picks any range and filters; STAFF only ever sees today's shift
 * (their date parameters are ignored), with the same optional filters.
 */
accountingRouter.get("/summary", requireRole("STAFF", "ADMIN"), async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const isAdmin = req.user?.role === "ADMIN";
  if (!isAdmin && !(await getShowShiftSummaryToStaff())) {
    res.status(403).json({ error: "Shift Summary access is disabled for Reception / Staff." });
    return;
  }

  const q = summaryQuerySchema.parse(req.query);
  const today = dayRange(calendarDay(new Date()));
  const fromDate = isAdmin ? (q.from ? dayRange(q.from).gte : null) : today.gte;
  const toExclusive = isAdmin ? (q.to ? dayRange(q.to).lt : null) : today.lt;
  if (fromDate && toExclusive && fromDate >= toExclusive) {
    res.status(400).json({ error: "'from' must not be after 'to'." });
    return;
  }

  const where: Prisma.CaseWhereInput = {
    ...(fromDate || toExclusive
      ? { createdAt: { ...(fromDate ? { gte: fromDate } : {}), ...(toExclusive ? { lt: toExclusive } : {}) } }
      : {}),
    ...(q.modality ? { modality: q.modality } : {}),
    ...(q.paymentStatus === "OUTSTANDING"
      ? { paymentStatus: { in: ["UNPAID", "PARTIAL"] } }
      : q.paymentStatus
        ? { paymentStatus: q.paymentStatus }
        : {}),
    ...(q.referringDoctor ? { referringDoctor: { equals: q.referringDoctor, mode: "insensitive" as const } } : {}),
  };

  const rows = await prisma.case.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: MAX_SUMMARY_CASES + 1,
    select: {
      id: true,
      patientName: true,
      patientCode: true,
      modality: true,
      bodyPart: true,
      studyDescription: true,
      referringDoctor: true,
      status: true,
      source: true,
      price: true,
      discount: true,
      finalPrice: true,
      paymentStatus: true,
      paidAmount: true,
      createdAt: true,
    },
  });
  const truncated = rows.length > MAX_SUMMARY_CASES;
  const cases = (truncated ? rows.slice(0, MAX_SUMMARY_CASES) : rows).map((c) => ({
    ...c,
    paidAmount: collectedOf(c),
    remainingBalance: c.finalPrice - collectedOf(c),
  }));

  const totals = emptyTotals();
  const byModality = new Map<string, Totals>();
  const byReferrer = new Map<string, Totals & { referringDoctor: string }>();
  for (const c of cases) {
    addTo(totals, c);
    addTo(byModality.get(c.modality) ?? byModality.set(c.modality, emptyTotals()).get(c.modality)!, c);

    const key = normalizeName(c.referringDoctor) || "";
    let r = byReferrer.get(key);
    if (!r) {
      r = { ...emptyTotals(), referringDoctor: key === "" ? NO_REFERRER : (c.referringDoctor ?? "").trim().replace(/\s+/g, " ") };
      byReferrer.set(key, r);
    }
    addTo(r, c);
  }

  res.json({
    range: {
      from: fromDate ? fromDate.toISOString() : null,
      to: toExclusive ? new Date(toExclusive.getTime() - 1).toISOString() : null,
      scope: isAdmin ? "custom" : "today",
    },
    truncated,
    summary: {
      totalCases: totals.cases,
      grossAmount: totals.gross,
      totalDiscount: totals.discount,
      netRevenue: totals.net,
      /** Exact money collected, including the paid part of PARTIAL cases. */
      paidAmount: totals.collected,
      /** netRevenue - paidAmount. */
      remainingBalance: totals.balance,
    },
    byModality: [...byModality.entries()]
      .map(([modality, t]) => ({
        modality,
        cases: t.cases,
        grossAmount: t.gross,
        totalDiscount: t.discount,
        netRevenue: t.net,
        paidAmount: t.collected,
        remainingBalance: t.balance,
      }))
      .sort((a, b) => b.netRevenue - a.netRevenue),
    byReferringDoctor: [...byReferrer.values()]
      .map((t) => ({
        referringDoctor: t.referringDoctor,
        cases: t.cases,
        grossAmount: t.gross,
        totalDiscount: t.discount,
        netRevenue: t.net,
        netCollected: t.collected,
        remainingBalance: t.balance,
      }))
      .sort((a, b) => b.cases - a.cases || a.referringDoctor.localeCompare(b.referringDoctor)),
    cases,
  });
});