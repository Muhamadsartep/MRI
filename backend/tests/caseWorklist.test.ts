import assert from "node:assert/strict";
import test from "node:test";
import { caseWorklistQuery } from "../src/caseWorklist.js";

const midnight = new Date("2026-12-17T21:00:00.000Z"); // December 18, 00:00 in Baghdad.
const range = (from: string, to: string) => ({
  AND: [{ createdAt: { gte: new Date(from), lt: new Date(to) } }],
});

test("Baghdad presets are bounded calendar days, including across UTC midnight", () => {
  const query = (datePreset?: string) => caseWorklistQuery({ datePreset, tzOffset: datePreset ? "0" : undefined }, undefined, midnight);
  assert.deepEqual(query().where, range("2026-12-17T21:00:00Z", "2026-12-18T21:00:00Z"));
  assert.deepEqual(query("today").where, query().where);
  assert.deepEqual(query("yesterday").where, range("2026-12-16T21:00:00Z", "2026-12-17T21:00:00Z"));
  assert.deepEqual(query("7days").where, range("2026-12-11T21:00:00Z", "2026-12-18T21:00:00Z"));
  assert.deepEqual(query("all").where, {});
});

test("inclusive Baghdad ranges override presets and ignore the legacy offset", () => {
  const query = caseWorklistQuery({ datePreset: "all", from: "2026-12-12", to: "2026-12-12", tzOffset: "120" });
  assert.deepEqual(query.where, range("2026-12-11T21:00:00Z", "2026-12-12T21:00:00Z"));
  assert.deepEqual(caseWorklistQuery({ to: "2026-12-12" }).where, {
    AND: [{ createdAt: { gte: undefined, lt: new Date("2026-12-12T21:00:00Z") } }],
  });
  assert.throws(() => caseWorklistQuery({ from: "2026-12-23", to: "2026-12-12" }));
  assert.throws(() => caseWorklistQuery({ from: "2026-02-29" }));
});

test("legacy dates and explicitly zoned timestamps remain supported", () => {
  const legacy = caseWorklistQuery({ date: "2026-12-12", tzOffset: "120" });
  assert.deepEqual(legacy.where, range("2026-12-12T02:00:00Z", "2026-12-13T02:00:00Z"));
  const iso = caseWorklistQuery({ from: "2026-12-12T00:00:00+03:00", to: "2026-12-13T00:00:00+03:00" });
  assert.deepEqual(iso.where, range("2026-12-11T21:00:00Z", "2026-12-12T21:00:00Z"));
  assert.throws(() => caseWorklistQuery({ from: "2026-12-12T00:00:00Z", to: "2026-12-12" }));
  assert.throws(() => caseWorklistQuery({ datePreset: "all", from: "2026-12-12T00:00:00Z" }));
  assert.deepEqual(caseWorklistQuery({ allDates: "true" }).where, {});
});

test("search is included in the tab-count filter, and doctor scope cannot widen access", () => {
  const user = { id: "doctor-1", role: "DOCTOR" };
  const query = caseWorklistQuery({ datePreset: "all", search: " abc28XYZ ", status: "REPORTED,PRINTED" }, user);
  assert.deepEqual(query.statusCountsWhere, {
    AND: [
      { OR: [{ assignedDoctorId: user.id }, { assignedDoctorId: null }] },
      { OR: [
        { patientName: { contains: "abc28XYZ", mode: "insensitive" } },
        { patientCode: { contains: "abc28XYZ", mode: "insensitive" } },
        { patientPhone: { contains: "abc28XYZ" } },
        { referringDoctor: { contains: "abc28XYZ", mode: "insensitive" } },
        { OR: [{ patientCode: null }, { patientCode: "" }], id: { endsWith: "abc28XYZ", mode: "insensitive" } },
      ] },
    ],
  });
  assert.deepEqual(query.where, { AND: [query.statusCountsWhere, { status: { in: ["REPORTED", "PRINTED"] } }] });
  assert.deepEqual(caseWorklistQuery({ datePreset: "all", scope: "mine" }, user).where, { AND: [{ assignedDoctorId: user.id }] });
  assert.deepEqual(caseWorklistQuery({ datePreset: "all", scope: "mine" }, { ...user, role: "ADMIN" }).where, {});
  const phone = caseWorklistQuery({ search: "0770 (123) 4567" });
  assert.match(JSON.stringify(phone.where), /"patientPhone":\{"contains":"07701234567"\}/);
  const literal = caseWorklistQuery({ search: "A%_" });
  assert.ok(JSON.stringify(literal.where).includes(JSON.stringify("A\\%\\_")));
});

test("modern page sizes clamp, old explicit limits work, and sorts have deterministic ties", () => {
  const defaults = caseWorklistQuery({});
  assert.equal(defaults.page, 1);
  assert.equal(defaults.pageSize, 25);
  assert.deepEqual(defaults.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.equal(caseWorklistQuery({ pageSize: "-3" }).pageSize, 10);
  assert.equal(caseWorklistQuery({ pageSize: "200", limit: "1" }).pageSize, 100);
  assert.equal(caseWorklistQuery({ allDates: "true", limit: "1" }).pageSize, 1);
  assert.equal(caseWorklistQuery({ allDates: "true", limit: "500" }).pageSize, 100);
  assert.deepEqual(caseWorklistQuery({ sortBy: "receivedAt", sortDir: "asc" }).orderBy, [{ createdAt: "asc" }, { id: "asc" }]);
  for (const [sortBy, field] of [["patientName", "patientName"], ["priority", "urgency"], ["reportStatus", "status"], ["billingStatus", "paymentStatus"]] as const) {
    assert.deepEqual(caseWorklistQuery({ sortBy, sortOrder: "asc" }).orderBy, [{ [field]: "asc" }, { createdAt: "desc" }, { id: "desc" }]);
  }
  assert.throws(() => caseWorklistQuery({ sortBy: "doctorName" }));
  assert.throws(() => caseWorklistQuery({ page: "0" }));
});

test("lightweight views are opt-in and retain filter and pagination semantics", () => {
  const query = { datePreset: "7days", search: "Knee", status: "REPORTED", page: "3" };
  const defaults = caseWorklistQuery(query, undefined, midnight);
  assert.equal(defaults.view, undefined);
  for (const view of ["summary", "counts"]) {
    assert.deepEqual(caseWorklistQuery({ ...query, view }, undefined, midnight), { ...defaults, view });
  }
  assert.throws(() => caseWorklistQuery({ view: "unsupported" }));
});
