import type { ErrorRequestHandler, RequestHandler } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { formatError } from "./services/safeLog.js";

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** HTTP 429 with a `Retry-After` header (whole seconds), so clients and proxies know when to come back. */
export class RateLimitError extends HttpError {
  constructor(message: string, public readonly retryAfterSec: number) {
    super(429, message);
    this.name = "RateLimitError";
  }
}

/** True for a Prisma unique-constraint violation (P2002), e.g. two requests creating the same study at once. */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === "P2002";
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
};

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, next) => {
  // The response already started (e.g. a download failed mid-stream): a JSON body is impossible. Log it and let
  // Express close the connection instead of throwing "headers already sent" from inside the error handler.
  if (res.headersSent) {
    console.error(`[error] ${req.method} ${req.path} failed after the response started: ${formatError(err)}`);
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    if (err instanceof RateLimitError) res.setHeader("Retry-After", String(err.retryAfterSec));
    res.status(err.status).json({ error: err.message, details: err.details });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: "Validation failed",
      details: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
    return;
  }
  if (err instanceof multer.MulterError) {
    const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    res.status(status).json({ error: `Upload error: ${err.message}` });
    return;
  }
  // body-parser errors (malformed JSON, payload too large…) carry a 4xx status.
  if (typeof err === "object" && err !== null && "status" in err && "type" in err) {
    const { status } = err as { status: unknown };
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(status).json({ error: err instanceof Error ? err.message : "Bad request" });
      return;
    }
  }
  // A path parameter with broken percent-encoding (`/api/cases/%`): the client's mistake, not a server fault.
  if (err instanceof URIError) {
    res.status(400).json({ error: "Malformed URL" });
    return;
  }
  // A client that hung up mid-upload (multer: "Request aborted") is routine, not a server fault.
  if (err instanceof Error && err.message === "Request aborted") {
    if (!res.writableEnded) res.status(400).json({ error: "Request aborted" });
    return;
  }
  console.error(`[error] ${req.method} ${req.path}: ${formatError(err)}`);
  res.status(500).json({ error: "Internal server error" });
};
