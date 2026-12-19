// Pure unit tests (no database, no server) for the id validators and the viewer-proxy request policy.
//   node --test tests/accessControl.unit.test.mjs        (after `npm run build`)
import assert from "node:assert/strict";
import test from "node:test";
import { isOrthancId, isPlausibleId, requireId } from "../dist/services/ids.js";
import { checkProxyRequest } from "../dist/services/proxyPolicy.js";

const verdict = (method, url, role = "DOCTOR") => checkProxyRequest(method, url, role);

test("record ids: only short URL-safe tokens pass; anything else is rejected before it reaches Prisma", () => {
  for (const good of ["cmabc123def456", "a", "A_b-9", "x".repeat(64)]) assert.equal(isPlausibleId(good), true, good);
  for (const bad of ["", "x".repeat(65), "../etc", "a/b", "a\\b", "a b", "a\u0000b", "a%00b", "a.b", "über", 7, null, undefined, ["a"]]) {
    assert.equal(isPlausibleId(bad), false, String(bad));
  }
  assert.equal(requireId("abc", "bad"), "abc");
  assert.throws(() => requireId("../x", "Invalid id"), (e) => e.status === 400 && e.message === "Invalid id");
  assert.throws(() => requireId("a\u0000b", "Gone", 404), (e) => e.status === 404 && e.message === "Gone");
});

test("Orthanc ids: exactly five 8-hex groups, nothing that could be a path", () => {
  assert.equal(isOrthancId("aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee"), true);
  assert.equal(isOrthancId("01234567-89abcdef-01234567-89abcdef-01234567"), true);
  for (const bad of [
    "", "study-1", "../patients", "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee/../..",
    "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee?x=1", "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd", "AAAAAAAA-BBBBBBBB-CCCCCCCC-DDDDDDDD-EEEEEEEE",
    "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee\n", "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee%2f..", null, 12,
  ]) assert.equal(isOrthancId(bad), false, String(bad));
});

test("viewer proxy: ordinary viewer / DICOMweb / WADO reads are allowed", () => {
  for (const url of [
    "/ohif/viewer?StudyInstanceUIDs=1.2.840.1", "/ohif/", "/ohif/app-config.js", "/ohif/assets/index-abc123.js",
    "/dicom-web/studies", "/dicom-web/studies/1.2.3/series/4.5/instances/6.7/frames/1", "/dicom-web/studies?limit=10&offset=0",
    "/wado?requestType=WADO&studyUID=1.2.3", "/ohif/some%20file.png", "/ohif/a..b/c.js",
  ]) {
    assert.equal(verdict("GET", url).ok, true, url);
    assert.equal(verdict("HEAD", url).ok, true, `HEAD ${url}`);
  }
});

test("viewer proxy: path traversal and Orthanc path injection are refused with 400", () => {
  const evil = [
    "/ohif/../studies/aaaaaaaa-bbbbbbbb-cccccccc-dddddddd-eeeeeeee", "/ohif/..", "/dicom-web/../patients", "/wado/../instances",
    "/ohif/./x", "/ohif/%2e%2e/studies", "/ohif/%2E%2E/studies", "/ohif/.%2e/studies", "/ohif/%2e/x",
    "/ohif/..%2fstudies", "/ohif/..%2Fstudies", "/ohif/a%2fb", "/ohif/a%5cb", "/ohif/a\\b", "/ohif/..\\studies",
    "/ohif/a%00b", "/ohif/a%0ab", "/ohif/a%0db", "/ohif/%zz", "/ohif/%", "/ohif//studies", "/ohif/a//b",
    "http://orthanc:8042/system", "//orthanc/system", "ohif/viewer", "/ohif/a b", "/ohif/a\tb", "/ohif/a\u0000b",
    "/ohif/\u00e9", "/ohif/<script>", "/ohif/a|b", "/ohif/a{b}", '/ohif/a"b',
  ];
  for (const url of evil) {
    const v = verdict("GET", url);
    assert.equal(v.ok, false, `should refuse ${JSON.stringify(url)}`);
    assert.equal(v.status, 400, JSON.stringify(url));
  }
  // The same holds for every method, and a bad path wins over a bad method.
  assert.equal(verdict("DELETE", "/ohif/../studies/x").status, 400);
});

test("viewer proxy: read-only. DELETE/PUT/PATCH/other POSTs are 405 for every role", () => {
  for (const role of ["ADMIN", "DOCTOR", "STAFF"]) {
    for (const method of ["DELETE", "PUT", "PATCH", "OPTIONS", "TRACE"]) {
      const v = verdict(method, "/dicom-web/studies/1.2.3", role);
      assert.equal(v.ok, false, `${role} ${method}`);
      assert.equal(v.status, 405);
      assert.equal(v.allow, "GET, HEAD");
    }
    for (const url of ["/ohif/viewer", "/wado", "/dicom-web/studies/1.2.3/series", "/dicom-web/studies/abc", "/dicom-web/studies/1.2.3/delete"]) {
      assert.equal(verdict("POST", url, role).status, 405, `${role} POST ${url}`);
    }
  }
  assert.equal(verdict("DELETE", "/dicom-web/studies/1.2.3", "ADMIN").status, 405, "not even an administrator can delete through the viewer");
});

test("viewer proxy: STOW-RS (POST /dicom-web/studies) only for DOCTOR and ADMIN", () => {
  for (const url of ["/dicom-web/studies", "/dicom-web/studies/", "/dicom-web/studies/1.2.840.113619.2.1"]) {
    assert.equal(verdict("POST", url, "DOCTOR").ok, true, url);
    assert.equal(verdict("POST", url, "ADMIN").ok, true, url);
    const staff = verdict("POST", url, "STAFF");
    assert.equal(staff.ok, false, url);
    assert.equal(staff.status, 403, url);
    assert.equal(verdict("POST", url, "").status, 403, "unknown role");
  }
  for (const url of ["/dicom-web/studies/1.2.3/series", "/dicom-web/studies/abc", "/dicom-web/studies/1.2.3/instances", "/wado", "/ohif/x"]) {
    const v = verdict("POST", url, "DOCTOR");
    assert.equal(v.ok, false, url);
    assert.equal(v.status, 405, url);
  }
});
