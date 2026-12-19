/**
 * Secret-safe error formatting for the server log. Config-free (no imports from ../config.js) so unit tests can load it.
 *
 * Logging a raw error object is risky: AxiosError carries its whole request config (headers, auth), driver errors can
 * echo a connection string. `formatError` prints only name, message, code and a trimmed stack, and every value is
 * scrubbed by `redact` (registered secrets + URL credentials + password/token/cookie shapes).
 */

const registered = new Set<string>();
const MIN_SECRET_LENGTH = 6; // shorter values would corrupt ordinary log text

/** Registers literal secret values (JWT secret, webhook secret, database password) that must never be printed. */
export function registerSecrets(values: Array<string | undefined | null>): void {
  for (const value of values) {
    if (typeof value !== "string" || value.length < MIN_SECRET_LENGTH) continue;
    registered.add(value);
    try {
      const decoded = decodeURIComponent(value);
      if (decoded.length >= MIN_SECRET_LENGTH) registered.add(decoded);
    } catch {
      /* not URL-encoded: nothing more to register */
    }
  }
}

/** The password inside a connection string, or undefined. */
export function passwordFromUrl(url: string): string | undefined {
  try {
    const { password } = new URL(url);
    return password === "" ? undefined : password;
  } catch {
    return undefined;
  }
}

const PATTERNS: Array<[RegExp, string]> = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]*@/gi, "$1***:***@"], // scheme://user:password@host
  [/\b(password|passwd|pwd|secret|token|api[_-]?key)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi, "$1$2***"],
  [/\b(authorization|x-webhook-secret|cookie|set-cookie)(\s*[=:]\s*)[^\r\n]*/gi, "$1$2***"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer ***"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "***jwt***"],
];

/** Removes registered secrets and common credential shapes from `text`. */
export function redact(text: string, extraSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of [...registered, ...extraSecrets]) {
    if (secret.length >= MIN_SECRET_LENGTH) out = out.split(secret).join("***");
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

const MAX_MESSAGE = 2000;
const MAX_STACK_LINES = 12;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [truncated]` : text;
}

/** One log-ready string for any thrown value: never the raw object, never a secret. */
export function formatError(err: unknown, extraSecrets: readonly string[] = []): string {
  let text: string;
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    const head = `${err.name}${typeof code === "string" ? ` [${code}]` : ""}: ${clip(err.message, MAX_MESSAGE)}`;
    const frames = (err.stack ?? "")
      .split("\n")
      .filter((line) => /^\s+at\s/.test(line))
      .slice(0, MAX_STACK_LINES);
    const cause = err.cause instanceof Error ? `\n  caused by ${err.cause.name}: ${clip(err.cause.message, 500)}` : "";
    text = [head, ...frames].join("\n") + cause;
  } else if (typeof err === "string") {
    text = clip(err, MAX_MESSAGE);
  } else {
    try {
      text = `Non-error value thrown: ${clip(JSON.stringify(err) ?? String(err), 500)}`;
    } catch {
      text = `Non-error value thrown (${typeof err})`;
    }
  }
  return redact(text, extraSecrets);
}
