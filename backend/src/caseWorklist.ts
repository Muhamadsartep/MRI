import { z } from "zod";
import { calendarDay, dayRange } from "./clinicDay.js";
import { normalizePhone, statusSchema } from "./domain.js";
import { HttpError } from "./errors.js";
import type { Prisma } from "./generated/prisma/client.js";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const dayString = z.iso.date();
const dateBound = z.union([dayString, z.iso.datetime({ offset: true })]);
const integer = z.preprocess(emptyToUndefined, z.union([
  z.string().regex(/^[+-]?\d+$/).transform(Number),
  z.number(),
]).pipe(z.number().int()).optional());
const sortFields = {
  receivedAt: "createdAt",
  createdAt: "createdAt",
  patientName: "patientName",
  priority: "urgency",
  reportStatus: "status",
  billingStatus: "paymentStatus",
} as const satisfies Record<string, keyof Prisma.CaseOrderByWithRelationInput>;

const listQuerySchema = z.object({
  status: z.preprocess(
    (v) => (typeof v === "string" && v.trim() !== "" ? v.split(",").map((s) => s.trim()) : emptyToUndefined(v)),
    z.array(statusSchema).min(1).optional(),
  ),
  datePreset: z.preprocess(emptyToUndefined, z.enum(["today", "yesterday", "7days", "all"]).optional()),
  from: z.preprocess(emptyToUndefined, dateBound.optional()),
  to: z.preprocess(emptyToUndefined, dateBound.optional()),
  date: z.preprocess(emptyToUndefined, dayString.optional()),
  tzOffset: integer.refine((v) => v === undefined || (v >= -840 && v <= 840), "Offset must be between -840 and 840"),
  allDates: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).optional()),
  scope: z.preprocess(emptyToUndefined, z.enum(["mine", "all"]).default("all")),
  page: integer.refine((v) => v === undefined || v >= 1, "Page must be at least 1"),
  pageSize: integer,
  limit: integer.refine((v) => v === undefined || (v >= 1 && v <= 500), "Limit must be between 1 and 500"),
  view: z.enum(["summary", "counts"]).optional(),
  search: z.string().trim().max(200).optional(),
  sortBy: z.preprocess(emptyToUndefined, z.enum(Object.keys(sortFields) as (keyof typeof sortFields)[]).default("createdAt")),
  sortDir: z.preprocess(emptyToUndefined, z.enum(["asc", "desc"]).optional()),
  sortOrder: z.preprocess(emptyToUndefined, z.enum(["asc", "desc"]).optional()),
});

function createdAtFilter(q: z.infer<typeof listQuerySchema>, now: Date): Prisma.DateTimeFilter | undefined {
  if (q.from || q.to) {
    const calendar = (q.from === undefined || dayString.safeParse(q.from).success)
      && (q.to === undefined || dayString.safeParse(q.to).success);
    if (!calendar && (q.datePreset || (q.from?.length === 10) || (q.to?.length === 10))) {
      throw new HttpError(400, "Use Baghdad dates (YYYY-MM-DD) for both bounds, or legacy ISO timestamps without datePreset.");
    }
    const gte = q.from ? (calendar ? dayRange(q.from).gte : new Date(q.from)) : undefined;
    const lt = q.to ? (calendar ? dayRange(q.to).lt : new Date(q.to)) : undefined;
    if (gte && lt && gte >= lt) throw new HttpError(400, "The start date must be before the end of the range.");
    return { gte, lt };
  }
  if (q.datePreset) {
    if (q.datePreset === "all") return undefined;
    const day = dayRange(calendarDay(now));
    const dayMs = 86_400_000;
    if (q.datePreset === "yesterday") return { gte: new Date(+day.gte - dayMs), lt: day.gte };
    if (q.datePreset === "7days") return { gte: new Date(+day.gte - 6 * dayMs), lt: day.lt };
    return day;
  }
  if (q.allDates === "true") return undefined;
  return dayRange(q.date ?? calendarDay(now, q.tzOffset), q.tzOffset);
}

/** Prisma's PostgreSQL contains/endsWith use LIKE; punctuation is literal search text. */
const escapeLike = (input: string) => input.replace(/[\\%_]/g, "\\$&");

function searchFilter(search: string): Prisma.CaseWhereInput {
  const contains = { contains: escapeLike(search), mode: "insensitive" } as const;
  const name = { ...contains, contains: escapeLike(search.replace(/\s+/g, " ")) };
  const phone = /^[+\d().\s-]+$/.test(search) ? normalizePhone(search) : "";

  const or: Prisma.CaseWhereInput[] = [
    { patientName: name },
    { patientCode: contains },
    { patientPhone: { contains: escapeLike(phone || search) } },
    { referringDoctor: name },
  ];
  // When there is no patient code, A4 displays the final eight characters of the case ID.
  if (/^[A-Za-z0-9]{8}$/.test(search)) {
    or.push({
      OR: [{ patientCode: null }, { patientCode: "" }],
      id: { endsWith: search, mode: "insensitive" },
    });
  }
  return { OR: or };
}

export function caseWorklistQuery(query: unknown, user?: { id: string; role: string }, now = new Date()) {
  const q = listQuerySchema.parse(query);
  const and: Prisma.CaseWhereInput[] = [];
  const createdAt = createdAtFilter(q, now);
  if (createdAt) and.push({ createdAt });
  if (user?.role === "DOCTOR") {
    and.push(q.scope === "mine"
      ? { assignedDoctorId: user.id }
      : { OR: [{ assignedDoctorId: user.id }, { assignedDoctorId: null }] });
  }
  if (q.search) and.push(searchFilter(q.search));

  // tab counts honor date, scope and search, but ignore the current status filter.
  const statusCountsWhere: Prisma.CaseWhereInput = and.length > 0 ? { AND: and } : {};
  const where: Prisma.CaseWhereInput = q.status
    ? { AND: [statusCountsWhere, { status: { in: q.status } }] }
    : statusCountsWhere;
  const sortedBy = sortFields[q.sortBy];
  const dir = q.sortDir ?? q.sortOrder ?? "desc";
  const orderBy: Prisma.CaseOrderByWithRelationInput[] = sortedBy === "createdAt"
    ? [{ createdAt: dir }, { id: dir }]
    : [{ [sortedBy]: dir }, { createdAt: "desc" }, { id: "desc" }];

  return {
    where, statusCountsWhere, status: q.status, orderBy, view: q.view,
    page: q.page ?? 1,
    pageSize: q.pageSize === undefined ? Math.min(100, q.limit ?? 25) : Math.min(100, Math.max(10, q.pageSize)),
  };
}
