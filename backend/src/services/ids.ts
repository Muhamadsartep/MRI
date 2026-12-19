import { HttpError } from "../errors.js";

/**
 * Identifiers in URLs (case, user and attachment ids are cuid / UUID values) are checked before they reach the database
 * or a file path: letters, digits, `_` and `-`, at most 64 characters. Anything else cannot be a real id, so it is
 * refused instead of being passed on (a NUL byte, for example, would make PostgreSQL fail with a 500).
 */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isPlausibleId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/** The id itself, or an `HttpError(status, message)` when it is not shaped like one. */
export function requireId(value: unknown, message: string, status = 400): string {
  if (!isPlausibleId(value)) throw new HttpError(status, message);
  return value;
}

/**
 * An Orthanc resource id: five groups of eight hex digits (`8a7e5b2c-1f0d3e4a-...`). It is interpolated into the
 * Orthanc REST path (`/studies/<id>/archive`), so nothing else - `..`, `/`, `?` - may ever pass.
 */
const ORTHANC_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{8}){4}$/;

export function isOrthancId(value: unknown): value is string {
  return typeof value === "string" && ORTHANC_ID_PATTERN.test(value);
}

/** DICOM UIDs are digits and dots, at most 64 characters. */
const DICOM_UID_PATTERN = /^[0-9]+(?:\.[0-9]+)*$/;

export function isDicomUid(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && DICOM_UID_PATTERN.test(value);
}
