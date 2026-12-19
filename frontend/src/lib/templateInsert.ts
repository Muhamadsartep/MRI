export interface InsertResult {
  text: string;
  /** Caret position right after the inserted template. */
  caret: number;
}

/** A blank line between blocks, without ever stacking extra blank lines. */
function gapBefore(before: string): string {
  if (before === "") return "";
  if (before.endsWith("\n\n")) return "";
  return before.endsWith("\n") ? "\n" : "\n\n";
}

function gapAfter(after: string): string {
  if (after === "") return "";
  if (after.startsWith("\n\n")) return "";
  return after.startsWith("\n") ? "\n" : "\n\n";
}

/**
 * Inserts a template into the report text.
 * - Empty report: the template becomes the report.
 * - Otherwise it goes at the caret (or replaces the selection `start..end`), separated from the surrounding text by
 *   one blank line. With no known caret pass `start = end = current.length` to append at the end.
 */
export function insertTemplate(current: string, template: string, start: number, end: number): InsertResult {
  const content = template.trim();
  if (current.trim() === "") return { text: content, caret: content.length };

  const s = Math.min(Math.max(start, 0), current.length);
  const e = Math.min(Math.max(end, s), current.length);
  const before = current.slice(0, s).replace(/[ \t]+$/, "");
  const after = current.slice(e).replace(/^[ \t]+/, "");
  const head = `${before}${gapBefore(before)}${content}`;
  return { text: `${head}${gapAfter(after)}${after}`, caret: head.length };
}
