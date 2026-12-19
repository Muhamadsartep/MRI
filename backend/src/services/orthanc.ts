import axios, { isAxiosError } from "axios";
import { createReadStream } from "node:fs";
import { pipeline, Transform, type Readable } from "node:stream";
import { config } from "../config.js";
import { HttpError } from "../errors.js";
import { isOrthancId } from "./ids.js";

interface OrthancInstanceResult {
  ID: string;
  ParentStudy: string;
  ParentSeries?: string;
  ParentPatient?: string;
  Status?: string;
}

interface OrthancStudy {
  ID: string;
  MainDicomTags: { StudyInstanceUID?: string; StudyDescription?: string };
}

export interface UploadedStudy {
  orthancStudyId: string;
  studyInstanceUid: string;
  studyDescription: string | null;
  seriesCount: number | null;
  instanceCount: number | null;
}

/**
 * Every Orthanc call is bounded. Small calls (lookups, statistics) get a hard wall-clock deadline of
 * `ORTHANC_METADATA_TIMEOUT_MS`; the big ZIP upload gets `ORTHANC_TRANSFER_TIMEOUT_MS`. `timeout` covers a connection
 * that stalls, the abort signal covers a server that trickles bytes forever.
 */
function deadline(ms: number): { timeout: number; signal: AbortSignal } {
  return { timeout: ms, signal: AbortSignal.timeout(ms) };
}

/** Shared client: even a call added later without its own timeout can never wait forever. */
const orthancHttp = axios.create({ timeout: config.orthancMetadataTimeoutMs, maxRedirects: 0 });

/** Network failures that mean "Orthanc is not there" (as opposed to "Orthanc answered with an error"). */
const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "EPIPE", "EAI_AGAIN", "ERR_SOCKET_CLOSED",
]);

/** A human-readable, secret-free reason; the Orthanc URL is operator information and stays out of client messages. */
function describeError(err: unknown): string {
  if (isAxiosError(err)) {
    if (err.response) {
      const body: unknown = err.response.data;
      const detail =
        typeof body === "string" ? body : body && typeof body === "object" ? JSON.stringify(body) : "";
      return `Orthanc responded with HTTP ${err.response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`;
    }
    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT" || err.code === "ERR_CANCELED") {
      return "Orthanc did not respond in time (timed out)";
    }
    if (err.code && UNREACHABLE_CODES.has(err.code)) return `Orthanc is unreachable (${err.code})`;
    return `Orthanc request failed${err.code ? ` (${err.code})` : ""}`;
  }
  // An AbortSignal.timeout() that fired before axios could wrap it.
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return "Orthanc did not respond in time (timed out)";
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * axios only enforces its timeout until the response headers arrive. A study archive that starts and then stalls (an
 * Orthanc that hangs mid-ZIP) would hold the download, its socket and the browser's connection forever, so the
 * body gets its own idle watchdog: no bytes for `idleMs` while the stream is flowing ⇒ it is destroyed with an error
 * (the pipeline in the route then aborts the response). Time spent paused by a slow client does not count.
 */
export function destroyWhenIdle(source: Readable, idleMs: number): Readable {
  let timer: NodeJS.Timeout | undefined;
  // A pass-through (not a 'data' listener on `source`, which would start the flow before the route pipes it).
  const watched = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      arm();
      callback(null, chunk);
    },
  });
  function arm(): void {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (watched.destroyed) return;
      if (watched.readableFlowing !== true) {
        arm(); // not consumed yet or paused by a slow client: that is not a stalled Orthanc
        return;
      }
      watched.destroy(new Error(`Orthanc stopped sending data for ${Math.round(idleMs / 1000)} s (timed out)`));
    }, idleMs);
    timer.unref();
  }
  pipeline(source, watched, () => clearTimeout(timer)); // errors/close on either side tear down both
  arm();
  return watched;
}

/**
 * Orthanc ids go straight into REST paths (`/studies/<id>/archive`, `DELETE /studies/<id>`). They come from the database,
 * which is filled by Orthanc itself or by the webhook, but nothing but a real id (five groups of eight hex digits) may
 * ever be interpolated: `..` or an encoded slash would otherwise address another Orthanc resource.
 */
function orthancStudyPath(orthancStudyId: string): string {
  if (!isOrthancId(orthancStudyId)) throw new HttpError(404, "The imaging study reference of this case is not valid.");
  return `${config.orthancUrl}/studies/${orthancStudyId}`;
}

/** A clean 502 for the client; the operator-side detail (including the Orthanc URL) goes to the server log only. */
function upstreamError(action: string, err: unknown): HttpError {
  const reason = describeError(err);
  console.error(`[orthanc] failed to ${action} ${config.orthancUrl}: ${reason}`);
  return new HttpError(502, `Failed to ${action} Orthanc. ${reason}`);
}

/**
 * Opens a streaming download of a whole study as a ZIP archive (DICOM files + DICOMDIR).
 * Resolves before any body bytes are read so the caller can still send a proper JSON error.
 * Orthanc failures are surfaced as 404 (study missing) or 502 (anything else).
 */
export async function openStudyArchive(orthancStudyId: string): Promise<Readable> {
  const studyUrl = orthancStudyPath(orthancStudyId); // a malformed reference is a 404, not an Orthanc failure
  let res;
  try {
    res = await orthancHttp.get<Readable>(
      `${studyUrl}/archive`,
      {
        responseType: "stream",
        // Idle limit, not a total one: a download may take minutes, but a stalled Orthanc is cut off.
        timeout: Math.min(config.orthancTransferTimeoutMs, 60_000),
        validateStatus: () => true, // inspect the status ourselves: error bodies are streams here
      },
    );
  } catch (err) {
    throw upstreamError("download from", err);
  }

  if (res.status >= 200 && res.status < 300) {
    return destroyWhenIdle(res.data, Math.min(config.orthancTransferTimeoutMs, 60_000));
  }

  res.data.destroy();
  if (res.status === 404) {
    throw new HttpError(404, "The imaging study no longer exists in Orthanc.");
  }
  throw new HttpError(502, `Failed to download from Orthanc. Orthanc responded with HTTP ${res.status}`);
}

/**
 * Best-effort removal of a whole study from Orthanc. Never throws: the case row is already gone, and a
 * leftover study is harmless (an already-missing study counts as deleted). Returns whether it is gone.
 */
export async function deleteStudyFromOrthanc(orthancStudyId: string): Promise<boolean> {
  try {
    await orthancHttp.delete(orthancStudyPath(orthancStudyId), {
      ...deadline(Math.min(config.orthancTransferTimeoutMs, 30_000)),
      validateStatus: (s) => (s >= 200 && s < 300) || s === 404,
    });
    return true;
  } catch (err) {
    console.error(`[orthanc] could not delete study ${orthancStudyId}: ${describeError(err)}`);
    return false;
  }
}

/**
 * Streams a ZIP file of DICOM instances to Orthanc and resolves the resulting study.
 * Any Orthanc failure is surfaced as a 502 Bad Gateway.
 */
export async function uploadZipToOrthanc(filePath: string, sizeBytes: number): Promise<UploadedStudy> {
  let instances: OrthancInstanceResult[];
  const body = createReadStream(filePath);
  try {
    const res = await orthancHttp.post<OrthancInstanceResult[]>(
      `${config.orthancUrl}/instances`,
      body,
      {
        headers: { "Content-Type": "application/zip", "Content-Length": sizeBytes },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        ...deadline(config.orthancTransferTimeoutMs),
      },
    );
    instances = res.data;
  } catch (err) {
    throw upstreamError("upload to", err);
  } finally {
    // Release the file handle on every path so the caller can delete the temporary ZIP (Windows locks open files).
    body.destroy();
  }

  const first = Array.isArray(instances) ? instances[0] : undefined;
  if (!first?.ParentStudy) {
    throw new HttpError(
      502,
      "Orthanc accepted the upload but returned no DICOM instances. Is the ZIP full of valid DICOM files?",
    );
  }

  try {
    const studyUrl = orthancStudyPath(first.ParentStudy);
    const { data } = await orthancHttp.get<OrthancStudy>(studyUrl, {
      ...deadline(config.orthancMetadataTimeoutMs),
    });
    const studyInstanceUid = data.MainDicomTags.StudyInstanceUID;
    if (!studyInstanceUid) {
      throw new HttpError(502, "Orthanc study has no StudyInstanceUID tag.");
    }
    const stats = await orthancHttp
      .get<{ CountSeries?: number; CountInstances?: number }>(
        `${studyUrl}/statistics`,
        { ...deadline(config.orthancMetadataTimeoutMs) },
      )
      .then((r) => r.data)
      .catch(() => null); // counts are informational: never fail an upload because of them
    return {
      orthancStudyId: first.ParentStudy,
      studyInstanceUid,
      studyDescription: data.MainDicomTags.StudyDescription?.trim() || null,
      seriesCount: stats?.CountSeries ?? null,
      instanceCount: stats?.CountInstances ?? null,
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw upstreamError("read study from", err);
  }
}
