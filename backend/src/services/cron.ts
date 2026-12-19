/**
 * Minimal 5-field cron support (`minute hour day-of-month month day-of-week`), evaluated in server local time.
 *
 * Supports `*`, lists (`1,15`), ranges (`1-5`) and steps (star-slash-10, `0-30/5`, `5/15`). Names (`MON`, `JAN`) are not
 * supported. When both day-of-month and day-of-week are restricted a day matches if EITHER does (classic cron).
 * Written in-house so the backup scheduler needs no extra dependency.
 */

export interface CronSpec {
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  daysOfMonth: ReadonlySet<number>;
  months: ReadonlySet<number>;
  daysOfWeek: ReadonlySet<number>;
  domAny: boolean;
  dowAny: boolean;
}

function parseNumber(text: string, name: string): number {
  if (!/^\d+$/.test(text)) throw new Error(`Invalid ${name} value "${text}"`);
  return Number(text);
}

function parseField(text: string, min: number, max: number, name: string): { values: Set<number>; any: boolean } {
  const values = new Set<number>();
  let any = false;
  for (const part of text.split(",")) {
    if (part === "") throw new Error(`Empty ${name} list item`);
    const [rangeText = "", stepText, extra] = part.split("/");
    if (extra !== undefined) throw new Error(`Invalid ${name} step "${part}"`);
    const step = stepText === undefined ? 1 : parseNumber(stepText, `${name} step`);
    if (step < 1) throw new Error(`${name} step must be at least 1`);

    let from: number;
    let to: number;
    if (rangeText === "*") {
      from = min;
      to = max;
      if (stepText === undefined) any = true;
    } else if (rangeText.includes("-")) {
      const [a = "", b = "", more] = rangeText.split("-");
      if (more !== undefined) throw new Error(`Invalid ${name} range "${rangeText}"`);
      from = parseNumber(a, name);
      to = parseNumber(b, name);
    } else {
      from = parseNumber(rangeText, name);
      to = stepText === undefined ? from : max;
    }
    if (from < min || to > max || from > to) throw new Error(`${name} must be within ${min}-${max} (got "${part}")`);
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return { values, any };
}

/** Throws an Error with a readable message for an invalid expression. */
export function parseCron(expression: string): CronSpec {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields (minute hour day month weekday), got ${fields.length}`);
  }
  const [min, hour, dom, mon, dow] = fields as [string, string, string, string, string];
  const dowParsed = parseField(dow, 0, 7, "day-of-week");
  // 7 is an alias of Sunday.
  const daysOfWeek = new Set([...dowParsed.values].map((d) => d % 7));
  const domParsed = parseField(dom, 1, 31, "day-of-month");
  return {
    minutes: parseField(min, 0, 59, "minute").values,
    hours: parseField(hour, 0, 23, "hour").values,
    daysOfMonth: domParsed.values,
    months: parseField(mon, 1, 12, "month").values,
    daysOfWeek,
    domAny: domParsed.any,
    dowAny: dowParsed.any,
  };
}

function dayMatches(spec: CronSpec, d: Date): boolean {
  const domOk = spec.daysOfMonth.has(d.getDate());
  const dowOk = spec.daysOfWeek.has(d.getDay());
  if (spec.domAny && spec.dowAny) return true;
  if (spec.domAny) return dowOk;
  if (spec.dowAny) return domOk;
  return domOk || dowOk;
}

/** First matching minute strictly after `after` (server local time), or null if none within ~5 years. */
export function nextCronRun(spec: CronSpec, after: Date): Date | null {
  const limit = after.getTime() + 5 * 366 * 24 * 3600 * 1000;
  const t = new Date(after.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);

  let cursor = t;
  while (cursor.getTime() < limit) {
    const y = cursor.getFullYear();
    const m = cursor.getMonth();
    const d = cursor.getDate();
    const h = cursor.getHours();
    if (!spec.months.has(m + 1)) {
      cursor = new Date(y, m + 1, 1, 0, 0, 0, 0);
    } else if (!dayMatches(spec, cursor)) {
      cursor = new Date(y, m, d + 1, 0, 0, 0, 0);
    } else if (!spec.hours.has(h)) {
      cursor = new Date(y, m, d, h + 1, 0, 0, 0);
    } else if (!spec.minutes.has(cursor.getMinutes())) {
      cursor = new Date(cursor.getTime() + 60_000);
    } else {
      return cursor;
    }
  }
  return null;
}
