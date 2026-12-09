// Nachkalkulation eines Projekts: Plan-Kosten (Zumietungen, Einsatzplan,
// Extrakosten) gegen Ist-Kosten (zugeordnete Eingangsrechnungen). EINE Quelle
// für Projekt-Finanzen und Forecast, damit beide dieselbe Marge zeigen.
//
// Regel „Plan wird zu Ist": Solange die Kosten eines Projekts nicht als
// vollständig markiert sind, zählt je Zeile der höhere Wert aus Plan und Ist —
// was vom Plan noch nicht durch Rechnungen gedeckt ist, gilt als „erwartet".
// Mit „Kosten vollständig" zählt nur noch das Ist.
import type { CostKind } from "@prisma/client";

export type CostingRowKey = "subhire" | "freelancer" | "ownPersonnel" | "other";

/** In welche Zeile der Nachkalkulation eine Kostenart fällt. */
export function costingRowOf(kind: CostKind): CostingRowKey {
  if (kind === "SUBHIRE") return "subhire";
  if (kind === "FREELANCER") return "freelancer";
  return "other";
}

export interface CostingInput {
  /** Geplante Zumietungen (Kosten-Tab). */
  subhirePlan: number;
  /** Freelancer laut Einsatzplan (Pauschalen bzw. Stunden × Satz). */
  freelancerPlan: number;
  /** Eigenes Personal aus Zeiterfassung/Einsatzplan — kommt nie per Rechnung. */
  ownPersonnel: number;
  /** Manuelle Extrakosten (Kosten-Tab). */
  extraPlan: number;
  /** Netto-Summen der zugeordneten Eingangsrechnungen je Zeile. */
  actual: Partial<Record<CostingRowKey, number>>;
  /** „Kosten vollständig" gesetzt. */
  costsFinal: boolean;
}

export interface CostingRow {
  key: CostingRowKey;
  label: string;
  plan: number;
  actual: number;
  /** Vom Plan noch nicht durch Rechnungen gedeckt (0 bei „Kosten vollständig"). */
  expected: number;
  /** Was in die Marge eingeht: Ist + erwartet. */
  effective: number;
}

export interface Costing {
  rows: CostingRow[];
  plan: number;
  actual: number;
  expected: number;
  effective: number;
}

const LABELS: Record<CostingRowKey, string> = {
  subhire: "Zumietung",
  freelancer: "Freelancer",
  ownPersonnel: "Eigenes Personal",
  other: "Sonstige Kosten",
};

export function projectCosting(input: CostingInput): Costing {
  const row = (key: CostingRowKey, plan: number): CostingRow => {
    // Eigenes Personal hat keine Rechnung: der Wert aus der Zeiterfassung
    // ist Plan und Ist zugleich.
    const actual = key === "ownPersonnel" ? plan : (input.actual[key] ?? 0);
    const expected =
      key === "ownPersonnel" || input.costsFinal ? 0 : Math.max(0, plan - actual);
    return { key, label: LABELS[key], plan, actual, expected, effective: actual + expected };
  };
  const rows = [
    row("subhire", input.subhirePlan),
    row("freelancer", input.freelancerPlan),
    row("ownPersonnel", input.ownPersonnel),
    row("other", input.extraPlan),
  ];
  const sum = (f: (r: CostingRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  return {
    rows,
    plan: sum((r) => r.plan),
    actual: sum((r) => r.actual),
    expected: sum((r) => r.expected),
    effective: sum((r) => r.effective),
  };
}

/** Marge in Prozent vom Umsatz; null ohne Umsatz. */
export function marginPercent(revenue: number, costs: number): number | null {
  return revenue > 0 ? ((revenue - costs) / revenue) * 100 : null;
}
