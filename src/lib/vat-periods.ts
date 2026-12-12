/**
 * Zeiträume der Umsatzsteuer-Voranmeldung — reine Datumslogik ohne Datenbank,
 * damit Client und Server sie teilen können.
 *
 * Tage sind Zeichenketten „JJJJ-MM-TT“ in deutscher Zeit: Ob eine Zahlung in
 * den November oder Dezember fällt, darf nicht davon abhängen, dass der Server
 * in UTC läuft.
 */

export type VatIntervalName = "MONTH" | "QUARTER";

export interface VatRule {
  fromYear: number;
  interval: VatIntervalName;
  /** Dauerfristverlängerung */
  extension: boolean;
}

export interface VatPeriod {
  /** „2026-11“ bzw. „2026-Q4“ */
  key: string;
  /** Erster und letzter Tag, jeweils einschließlich */
  start: string;
  end: string;
  /** „November 2026“ bzw. „4. Quartal 2026“ */
  label: string;
  interval: VatIntervalName;
  /** Abgabefrist: 10. Tag nach Ablauf, mit Dauerfristverlängerung ein Monat später */
  dueDay: string;
}

const DEFAULT_RULE: VatRule = { fromYear: 0, interval: "MONTH", extension: false };

const MONTHS = [
  "Januar", "Februar", "März", "April", "Mai", "Juni",
  "Juli", "August", "September", "Oktober", "November", "Dezember",
];

const pad = (n: number) => String(n).padStart(2, "0");

const berlinFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Kalendertag eines Zeitpunkts in deutscher Zeit. */
export function berlinDay(date: Date): string {
  return berlinFormat.format(date);
}

export function todayDay(): string {
  return berlinDay(new Date());
}

/** „2026-11-05“ → „05.11.2026“ */
export function formatDay(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}.${m}.${y}`;
}

/** Tag als Datum (UTC-Mittag — sicher gegen Zeitzonen-Verschiebung). */
export function dayToDate(day: string): Date {
  return new Date(`${day}T12:00:00.000Z`);
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Die Regel, die für ein Kalenderjahr gilt: die jüngste mit fromYear ≤ Jahr. */
export function ruleForYear(rules: VatRule[], year: number): VatRule {
  let best = DEFAULT_RULE;
  for (const r of rules) {
    if (r.fromYear <= year && r.fromYear >= best.fromYear) best = r;
  }
  return best;
}

function dueDay(year: number, lastMonth: number, extension: boolean): string {
  // 10. des Folgemonats, mit Dauerfristverlängerung einen Monat später.
  const due = new Date(Date.UTC(year, lastMonth + (extension ? 1 : 0), 10));
  // Fällt die Frist aufs Wochenende, gilt der nächste Werktag (Feiertage
  // bleiben unberücksichtigt).
  if (due.getUTCDay() === 6) due.setUTCDate(due.getUTCDate() + 2);
  if (due.getUTCDay() === 0) due.setUTCDate(due.getUTCDate() + 1);
  return due.toISOString().slice(0, 10);
}

function buildPeriod(year: number, firstMonth: number, rule: VatRule): VatPeriod {
  if (rule.interval === "QUARTER") {
    const quarter = Math.floor((firstMonth - 1) / 3) + 1;
    const start = (quarter - 1) * 3 + 1;
    const end = start + 2;
    return {
      key: `${year}-Q${quarter}`,
      start: `${year}-${pad(start)}-01`,
      end: `${year}-${pad(end)}-${pad(lastDayOfMonth(year, end))}`,
      label: `${quarter}. Quartal ${year}`,
      interval: "QUARTER",
      dueDay: dueDay(year, end, rule.extension),
    };
  }
  return {
    key: `${year}-${pad(firstMonth)}`,
    start: `${year}-${pad(firstMonth)}-01`,
    end: `${year}-${pad(firstMonth)}-${pad(lastDayOfMonth(year, firstMonth))}`,
    label: `${MONTHS[firstMonth - 1]} ${year}`,
    interval: "MONTH",
    dueDay: dueDay(year, firstMonth, rule.extension),
  };
}

/** Der Voranmeldungs-Zeitraum, in den ein Tag fällt. */
export function periodOfDay(day: string, rules: VatRule[]): VatPeriod {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  return buildPeriod(year, month, ruleForYear(rules, year));
}

export function nextPeriod(period: VatPeriod, rules: VatRule[]): VatPeriod {
  const d = dayToDate(period.end);
  d.setUTCDate(d.getUTCDate() + 1);
  return periodOfDay(d.toISOString().slice(0, 10), rules);
}

export function previousPeriod(period: VatPeriod, rules: VatRule[]): VatPeriod {
  const d = dayToDate(period.start);
  d.setUTCDate(d.getUTCDate() - 1);
  return periodOfDay(d.toISOString().slice(0, 10), rules);
}

/** Alle Zeiträume eines Kalenderjahres nach der dafür geltenden Regel. */
export function periodsOfYear(year: number, rules: VatRule[]): VatPeriod[] {
  const rule = ruleForYear(rules, year);
  const step = rule.interval === "QUARTER" ? 3 : 1;
  const out: VatPeriod[] = [];
  for (let m = 1; m <= 12; m += step) out.push(buildPeriod(year, m, rule));
  return out;
}

/**
 * Liest einen Zeitraum-Schlüssel („2026-11“, „2026-Q4“). Null, wenn er nicht
 * zur Regel des Jahres passt — ein Monats-Schlüssel in einem Quartals-Jahr
 * wäre kein gültiger Voranmeldungs-Zeitraum.
 */
export function periodFromKey(key: string, rules: VatRule[]): VatPeriod | null {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(key);
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key);
  const year = Number((quarter ?? month)?.[1]);
  if (!year) return null;
  const firstMonth = quarter ? (Number(quarter[2]) - 1) * 3 + 1 : Number(month![2]);
  const period = buildPeriod(year, firstMonth, ruleForYear(rules, year));
  return period.key === key ? period : null;
}

/** Gültiger Tag „JJJJ-MM-TT“? */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
