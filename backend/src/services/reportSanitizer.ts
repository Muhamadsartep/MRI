/**
 * Strict server-side HTML allowlist sanitizer for clinical radiology reports and templates.
 *
 * Plain-text reports (including comparisons like "< 5 mm" or "> 10 mm") are preserved verbatim
 * for backwards compatibility. When HTML markup is present, only safe structural/formatting tags
 * (`p, br, strong, em, u, ul, ol, li, h3, h4`) with ZERO attributes are permitted.
 */

const ALLOWED_TAGS = new Set(["p", "br", "strong", "em", "u", "ul", "ol", "li", "h3", "h4"]);
const VOID_TAGS = new Set(["br"]);
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "svg", "math", "noscript", "template"]);

const TAG_NORMALIZE: Record<string, string> = {
  b: "strong",
  i: "em",
  h1: "h3",
  h2: "h3",
  h5: "h4",
  h6: "h4",
  div: "p",
};

const KNOWN_HTML_TAG_RE =
  /<\/?(?:p|br|strong|b|em|i|u|ul|ol|li|h[1-6]|div|span|script|style|iframe|object|embed|svg|math|a|img|table|thead|tbody|tr|td|th|blockquote|pre|code|hr|font|meta|link|form|input|button|textarea|select|noscript|template)\b[^>]*>/i;

export function isHtmlReport(value: string): boolean {
  return KNOWN_HTML_TAG_RE.test(value);
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

/** Extracts visible plain text from either plain text or sanitized HTML (used to reject empty markup). */
export function visibleReportText(value: string): string {
  if (!isHtmlReport(value)) return value.trim();
  const withoutTags = value.replace(/<[^>]*>/g, " ");
  return decodeBasicEntities(withoutTags).replace(/\s+/g, " ").trim();
}

/**
 * Sanitizes a report or template body:
 * - Plain text without HTML tags passes through trimmed (preserving legacy formatting).
 * - HTML content is strictly filtered to `p, br, strong, em, u, ul, ol, li, h3, h4` with zero attributes.
 */
export function sanitizeReportContent(raw: string): string {
  const input = raw.replace(/\r\n?/g, "\n").trim();
  if (!input) return "";
  if (!isHtmlReport(input)) return input;

  // Strip comments, doctypes, processing instructions, and dangerous tags with their contents.
  let cleaned = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<![^>]*>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "");

  for (const tag of DROP_WITH_CONTENT) {
    const blockRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    const selfRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    cleaned = cleaned.replace(blockRe, "").replace(selfRe, "");
  }

  // Tokenize tags vs text; never emit attributes or unallowlisted tags.
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*)?(\/?)>/g;
  const openStack: string[] = [];
  let out = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtmlText(decodeBasicEntities(cleaned.slice(lastIndex, match.index)));
    }
    lastIndex = tokenRe.lastIndex;

    const isClose = match[1] === "/";
    const rawTag = (match[2] ?? "").toLowerCase();
    const tag = TAG_NORMALIZE[rawTag] ?? rawTag;

    if (!ALLOWED_TAGS.has(tag)) {
      continue;
    }

    if (VOID_TAGS.has(tag)) {
      if (!isClose) out += `<${tag}>`;
      continue;
    }

    if (!isClose) {
      openStack.push(tag);
      out += `<${tag}>`;
    } else {
      const idx = openStack.lastIndexOf(tag);
      if (idx === -1) continue;
      // Close any unclosed inner tags cleanly up to the matching open tag.
      while (openStack.length > idx) {
        const popped = openStack.pop()!;
        out += `</${popped}>`;
      }
    }
  }

  if (lastIndex < cleaned.length) {
    out += escapeHtmlText(decodeBasicEntities(cleaned.slice(lastIndex)));
  }

  while (openStack.length > 0) {
    const popped = openStack.pop()!;
    out += `</${popped}>`;
  }

  return out.trim();
}
