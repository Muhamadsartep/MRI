import DOMPurify from "dompurify";

export const ALLOWED_REPORT_TAGS = ["p", "br", "strong", "em", "u", "ul", "ol", "li", "h3", "h4"];

const KNOWN_HTML_TAG_RE =
  /<\/?(?:p|br|strong|b|em|i|u|ul|ol|li|h[1-6]|div|span|script|style|iframe|object|embed|svg|math|a|img|table|thead|tbody|tr|td|th|blockquote|pre|code|hr|font|meta|link|form|input|button|textarea|select|noscript|template)\b[^>]*>/i;

const SECTION_LINE_RE = /^([A-Z][A-Z0-9 &/()'-]{2,40}):(?:\s+(.*))?$/;

export function isHtmlReport(value: string | null | undefined): boolean {
  return typeof value === "string" && KNOWN_HTML_TAG_RE.test(value);
}

export function sanitizeReportHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ALLOWED_REPORT_TAGS,
    ALLOWED_ATTR: [],
  }).trim();
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Converts a plain-text radiology report or template into sanitized HTML while preserving
 * all line breaks, blank-line paragraphs, and ALL-CAPS section headings (TECHNIQUE:, FINDINGS:, IMPRESSION:).
 */
export function plainTextToReportHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";

  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push(`<p>${paragraphLines.join("<br>")}</p>`);
    paragraphLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === "") {
      flushParagraph();
      continue;
    }

    const sectionMatch = SECTION_LINE_RE.exec(trimmed);
    if (sectionMatch) {
      flushParagraph();
      const label = escapeHtml(sectionMatch[1] ?? "");
      const rest = sectionMatch[2]?.trim() ?? "";
      if (rest) {
        blocks.push(`<p><strong>${label}:</strong> ${escapeHtml(rest)}</p>`);
      } else {
        blocks.push(`<h3>${label}:</h3>`);
      }
      continue;
    }

    paragraphLines.push(escapeHtml(rawLine));
  }
  flushParagraph();

  return sanitizeReportHtml(blocks.join(""));
}

/** Normalizes any stored report or template (plain text or HTML) into safe HTML for TipTap. */
export function toEditorHtml(stored: string | null | undefined): string {
  if (!stored || !stored.trim()) return "";
  return isHtmlReport(stored) ? sanitizeReportHtml(stored) : plainTextToReportHtml(stored);
}

/** Extracts visible plain text from either plain text or HTML (handles empty `<p></p>` markup). */
export function visibleReportText(value: string | null | undefined): string {
  if (!value) return "";
  if (!isHtmlReport(value)) return value.trim();
  const clean = sanitizeReportHtml(value);
  const doc = new DOMParser().parseFromString(clean, "text/html");
  return (doc.body.textContent ?? "").replace(/\u00a0/g, " ").trim();
}

export function hasVisibleReportText(value: string | null | undefined): boolean {
  return visibleReportText(value).length > 0;
}
