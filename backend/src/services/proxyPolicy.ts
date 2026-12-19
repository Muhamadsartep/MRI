/**
 * What a signed-in user may ask Orthanc for through the viewer proxy (`/ohif`, `/dicom-web`, `/wado`).
 *
 * Orthanc has no authentication of its own and a full REST API (delete patients, reset the server, change
 * modalities...) one path away from these prefixes, so the proxy must stay strictly inside them:
 *  - the request target must be an origin-form path made of ordinary URL characters (no absolute URLs, backslashes,
 *    control characters);
 *  - no path segment may be `.` or `..`, empty, or contain an encoded slash / backslash / NUL once decoded, because
 *    Orthanc (civetweb) normalises those and `/ohif/../studies/<id>` would reach the REST API;
 *  - the viewer only reads: GET and HEAD. The one write it can legitimately make is DICOMweb STOW-RS (saving a
 *    structured report from the viewer), which is limited to radiologists and administrators and to the STOW path.
 *    Everything else (DELETE, PUT, PATCH, other POSTs) is refused, so reception cannot delete or alter studies behind
 *    the RIS rules that protect finalized cases.
 */

export type ProxyVerdict =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 405; message: string; allow?: string };

const PATH_CHARS = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
const READ_METHODS = new Set(["GET", "HEAD"]);
const STOW_ROLES = new Set(["DOCTOR", "ADMIN"]);
const STOW_PATH = /^\/dicom-web\/studies(?:\/[0-9]+(?:\.[0-9]+)*)?\/?$/;

/** Reasons a path cannot be trusted, or null when every segment is plain. */
function pathProblem(path: string): string | null {
  if (!PATH_CHARS.test(path)) return "unsupported characters in the path";
  const segments = path.split("/").slice(1);
  for (const [index, segment] of segments.entries()) {
    const last = index === segments.length - 1;
    if (segment === "" && !last) return "empty path segment";
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return "malformed percent-encoding";
    }
    if (decoded === "." || decoded === "..") return "relative path segment";
    // eslint-disable-next-line no-control-regex
    if (/[/\\\u0000-\u001f\u007f]/.test(decoded)) return "encoded separator or control character in the path";
  }
  return null;
}

/**
 * @param method  HTTP method of the incoming request
 * @param rawUrl  `req.url` exactly as received (path + query, not normalised)
 * @param role    role of the signed-in user
 */
export function checkProxyRequest(method: string, rawUrl: string, role: string): ProxyVerdict {
  if (!rawUrl.startsWith("/")) return { ok: false, status: 400, message: "Invalid request target." };
  const queryAt = rawUrl.indexOf("?");
  const path = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt);
  const problem = pathProblem(path);
  if (problem) return { ok: false, status: 400, message: `Invalid viewer path: ${problem}.` };

  const verb = method.toUpperCase();
  if (READ_METHODS.has(verb)) return { ok: true };
  if (verb === "POST" && STOW_PATH.test(path)) {
    if (STOW_ROLES.has(role)) return { ok: true };
    return { ok: false, status: 403, message: "You do not have permission to store studies through the viewer." };
  }
  return { ok: false, status: 405, message: "The imaging viewer is read-only.", allow: "GET, HEAD" };
}
