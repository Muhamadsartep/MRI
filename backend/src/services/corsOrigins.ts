/**
 * Browser origins allowed to call the API with credentials. Strict on purpose: `credentials: true` with a wildcard
 * (or a reflected arbitrary origin) would let any website use a signed-in user's session.
 */

const LOCAL_DEV_ORIGIN = "http://localhost:5173";

/** One entry, reduced to `scheme://host[:port]`. Throws for wildcards, "null", paths and non-HTTP schemes. */
export function normalizeOrigin(raw: string, variable: string): string {
  const value = raw.trim();
  if (value === "*" || value.includes("*")) {
    throw new Error(`${variable} must list exact origins, not a wildcard ("${value}"): the API is called with credentials.`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variable} contains "${value}", which is not an origin like https://ris.example.com.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${variable} entry "${value}" must use http:// or https://.`);
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error(`${variable} entry "${value}" must be an origin only (scheme, host, optional port), without a path.`);
  }
  return url.origin;
}

export interface CorsOrigins {
  origins: string[];
  /** Allowed origins that point at the local machine: fine in development, suspicious in production. */
  localOrigins: string[];
}

/**
 * Development: the Vite dev server plus anything configured. Production: ONLY what is explicitly configured, so a
 * single-origin deployment (everything behind one hostname, the normal setup) allows no cross-origin caller at all.
 */
export function resolveCorsOrigins(
  corsOrigin: string | undefined,
  extraOrigins: string | undefined,
  isProduction: boolean,
): CorsOrigins {
  const list: string[] = [];
  if (!isProduction) list.push(LOCAL_DEV_ORIGIN);
  if (corsOrigin !== undefined && corsOrigin.trim() !== "") list.push(normalizeOrigin(corsOrigin, "CORS_ORIGIN"));
  for (const extra of (extraOrigins ?? "").split(",")) {
    if (extra.trim() !== "") list.push(normalizeOrigin(extra, "EXTRA_CORS_ORIGINS"));
  }
  const origins = [...new Set(list)];
  const localOrigins = origins.filter((o) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(o));
  return { origins, localOrigins };
}
