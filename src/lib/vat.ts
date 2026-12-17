import { prisma } from "@/lib/prisma";
import { getSettings } from "@/lib/settings";
import {
  berlinDay,
  nextPeriod,
  periodOfDay,
  type VatPeriod,
  type VatRule,
} from "@/lib/vat-periods";

/**
 * Umsatzsteuer nach Ist-Versteuerung (§ 20 UStG):
 *   * Umsatzsteuer entsteht mit dem Zahlungseingang einer Ausgangsrechnung
 *     (`Invoice.paidAt`), nicht mit dem Rechnungsdatum.
 *   * Vorsteuer zählt nach dem Rechnungsdatum der geprüften Eingangsrechnung,
 *     unabhängig davon, wann sie bezahlt wird.
 *
 * Ist eine Voranmeldung abgegeben, sind ihre Rechnungen über `vatReturnId`
 * festgeschrieben. Was danach noch für den Zeitraum auftaucht (nachgetragene
 * Zahlung, spät geprüfte Rechnung), zählt im nächsten offenen Zeitraum mit.
 */

export interface VatSaleItem {
  id: string;
  number: string;
  projectId: string;
  projectName: string;
  customerName: string | null;
  isPrepayment: boolean;
  /** Tag des Zahlungseingangs */
  day: string;
  rate: number;
  net: number;
  tax: number;
  gross: number;
  /** Gehört vom Datum her in einen früheren, bereits abgegebenen Zeitraum. */
  late: boolean;
}

export interface VatPurchaseItem {
  id: string;
  docNumber: string;
  supplierName: string | null;
  number: string | null;
  /** Rechnungsdatum */
  day: string;
  net: number;
  /** Abziehbare Vorsteuer (bei § 13b die selbst berechnete Steuer) */
  tax: number;
  gross: number;
  reverseCharge: boolean;
  late: boolean;
}

export interface VatFigures {
  /** Umsätze je Steuersatz > 0 */
  sales: { rate: number; net: number; tax: number; count: number }[];
  /** Zahlungseingänge ohne Umsatzsteuer (Satz 0) — nur zur Information */
  salesWithoutVat: { net: number; count: number };
  /** Leistungen nach § 13b: Steuer schulden wir, ziehen sie aber als Vorsteuer ab */
  reverseCharge: { net: number; tax: number; count: number };
  /** Vorsteuer aus Rechnungen (ohne § 13b) */
  inputTax: { amount: number; count: number };
  /** Vorauszahlung (positiv) bzw. Erstattung (negativ) */
  payable: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function computeFigures(sales: VatSaleItem[], purchases: VatPurchaseItem[]): VatFigures {
  const byRate = new Map<number, { rate: number; net: number; tax: number; count: number }>();
  const without = { net: 0, count: 0 };
  for (const s of sales) {
    if (s.rate <= 0) {
      without.net += s.net;
      without.count++;
      continue;
    }
    const row = byRate.get(s.rate) ?? { rate: s.rate, net: 0, tax: 0, count: 0 };
    row.net += s.net;
    row.tax += s.tax;
    row.count++;
    byRate.set(s.rate, row);
  }
  const reverse = { net: 0, tax: 0, count: 0 };
  const input = { amount: 0, count: 0 };
  for (const p of purchases) {
    if (p.reverseCharge) {
      reverse.net += p.net;
      reverse.tax += p.tax;
      reverse.count++;
    } else {
      input.amount += p.tax;
      input.count++;
    }
  }
  const salesRows = [...byRate.values()]
    .sort((a, b) => b.rate - a.rate)
    .map((r) => ({ ...r, net: round2(r.net), tax: round2(r.tax) }));
  const outputTax = salesRows.reduce((s, r) => s + r.tax, 0);
  return {
    sales: salesRows,
    salesWithoutVat: { net: round2(without.net), count: without.count },
    reverseCharge: { net: round2(reverse.net), tax: round2(reverse.tax), count: reverse.count },
    inputTax: { amount: round2(input.amount), count: input.count },
    // Die § 13b-Steuer wird geschuldet und zugleich als Vorsteuer abgezogen.
    payable: round2(outputTax + reverse.tax - input.amount - reverse.tax),
  };
}

/** Liest gespeicherte Kennziffern einer abgegebenen Voranmeldung defensiv. */
export function parseFigures(value: unknown): VatFigures | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Partial<VatFigures>;
  if (!Array.isArray(v.sales) || !v.inputTax || !v.reverseCharge || !v.salesWithoutVat) {
    return null;
  }
  return v as VatFigures;
}

export async function loadVatRules(): Promise<VatRule[]> {
  const rules = await prisma.vatPeriodRule.findMany({ orderBy: { fromYear: "asc" } });
  return rules.map((r) => ({ fromYear: r.fromYear, interval: r.interval, extension: r.extension }));
}

const SALE_SELECT = {
  id: true,
  number: true,
  isPrepayment: true,
  paidAt: true,
  totalNet: true,
  totalGross: true,
  vatPercent: true,
  vatReturnId: true,
  projectId: true,
  project: { select: { name: true, customer: { select: { name: true } } } },
} as const;

const PURCHASE_SELECT = {
  id: true,
  docNumber: true,
  number: true,
  invoiceDate: true,
  totalNet: true,
  totalVat: true,
  totalGross: true,
  reverseCharge: true,
  vatReturnId: true,
  supplier: { select: { name: true } },
} as const;

type SaleRow = {
  id: string;
  number: string;
  isPrepayment: boolean;
  paidAt: Date | null;
  totalNet: unknown;
  totalGross: unknown;
  vatPercent: unknown;
  projectId: string;
  project: { name: string; customer: { name: string } | null };
};

type PurchaseRow = {
  id: string;
  docNumber: string;
  number: string | null;
  invoiceDate: Date | null;
  totalNet: unknown;
  totalVat: unknown;
  totalGross: unknown;
  reverseCharge: boolean;
  supplier: { name: string } | null;
};

function toSale(inv: SaleRow, late: boolean): VatSaleItem {
  const net = Number(inv.totalNet);
  const rate = Number(inv.vatPercent);
  // Alt-Rechnungen ohne gespeichertes Brutto: aus Netto und Satz rechnen.
  const gross = inv.totalGross !== null ? Number(inv.totalGross) : round2(net * (1 + rate / 100));
  return {
    id: inv.id,
    number: inv.number,
    projectId: inv.projectId,
    projectName: inv.project.name,
    customerName: inv.project.customer?.name ?? null,
    isPrepayment: inv.isPrepayment,
    day: berlinDay(inv.paidAt!),
    rate,
    net,
    tax: round2(gross - net),
    gross,
    late,
  };
}

function toPurchase(inv: PurchaseRow, late: boolean, standardRate: number): VatPurchaseItem {
  const gross = inv.totalGross !== null ? Number(inv.totalGross) : 0;
  const net = inv.totalNet !== null ? Number(inv.totalNet) : gross;
  const tax = inv.reverseCharge
    ? round2((net * standardRate) / 100)
    : inv.totalVat !== null
      ? Number(inv.totalVat)
      : round2(gross - net);
  return {
    id: inv.id,
    docNumber: inv.docNumber,
    supplierName: inv.supplier?.name ?? null,
    number: inv.number,
    day: berlinDay(inv.invoiceDate!),
    net,
    tax,
    gross,
    reverseCharge: inv.reverseCharge,
    late,
  };
}

/**
 * Der Zeitraum, in dem ein noch nicht festgeschriebener Vorgang zählt: sein
 * eigener — oder, wenn der schon abgegeben ist, der nächste offene.
 */
function effectivePeriod(day: string, rules: VatRule[], filedKeys: Set<string>): VatPeriod {
  let period = periodOfDay(day, rules);
  // Obergrenze nur als Schutz gegen Endlosschleifen.
  for (let i = 0; i < 600 && filedKeys.has(period.key); i++) {
    period = nextPeriod(period, rules);
  }
  return period;
}

export interface VatPeriodData {
  period: VatPeriod;
  /** Abgegeben? Dann stammen die Kennziffern aus dem gespeicherten Stand. */
  filed: { id: string; filedAt: Date } | null;
  figures: VatFigures;
  sales: VatSaleItem[];
  purchases: VatPurchaseItem[];
  /** Eingangsrechnungen mit Datum im Zeitraum, die noch „Zu prüfen“ sind. */
  uncheckedCount: number;
}

/** Stichtag etwas nach Zeitraumende — gefiltert wird danach taggenau. */
function upperBound(period: VatPeriod): Date {
  return new Date(new Date(`${period.end}T00:00:00.000Z`).getTime() + 2 * 86_400_000);
}

function lowerBound(period: VatPeriod): Date {
  return new Date(new Date(`${period.start}T00:00:00.000Z`).getTime() - 2 * 86_400_000);
}

export async function loadVatPeriod(period: VatPeriod, rules: VatRule[]): Promise<VatPeriodData> {
  const [settings, returns] = await Promise.all([
    getSettings(),
    prisma.vatReturn.findMany({ select: { id: true, periodKey: true, filedAt: true, snapshot: true } }),
  ]);
  const standardRate = Number(settings.vatPercent) || 19;
  const filedKeys = new Set(returns.map((r) => r.periodKey));
  const filed = returns.find((r) => r.periodKey === period.key) ?? null;

  const uncheckedRows = await prisma.incomingInvoice.findMany({
    where: {
      status: "INBOX",
      invoiceDate: { gte: lowerBound(period), lt: upperBound(period) },
    },
    select: { invoiceDate: true },
  });
  const uncheckedCount = uncheckedRows.filter((r) => {
    const day = berlinDay(r.invoiceDate!);
    return day >= period.start && day <= period.end;
  }).length;

  const inPeriod = (day: string) => day >= period.start && day <= period.end;

  if (filed) {
    const [saleRows, purchaseRows] = await Promise.all([
      prisma.invoice.findMany({
        where: { vatReturnId: filed.id },
        select: SALE_SELECT,
        orderBy: { paidAt: "asc" },
      }),
      prisma.incomingInvoice.findMany({
        where: { vatReturnId: filed.id },
        select: PURCHASE_SELECT,
        orderBy: { invoiceDate: "asc" },
      }),
    ]);
    const sales = saleRows.filter((r) => r.paidAt).map((r) => toSale(r, false));
    const purchases = purchaseRows
      .filter((r) => r.invoiceDate)
      .map((r) => toPurchase(r, false, standardRate));
    for (const s of sales) s.late = !inPeriod(s.day);
    for (const p of purchases) p.late = !inPeriod(p.day);
    return {
      period,
      filed: { id: filed.id, filedAt: filed.filedAt },
      figures: parseFigures(filed.snapshot) ?? computeFigures(sales, purchases),
      sales,
      purchases,
      uncheckedCount,
    };
  }

  const [saleRows, purchaseRows] = await Promise.all([
    prisma.invoice.findMany({
      // Mahnungen zählen nicht: Die Zahlung wird an der Rechnung erfasst.
      where: {
        kind: "INVOICE",
        vatReturnId: null,
        paidAt: { not: null, lt: upperBound(period) },
        project: { deletedAt: null },
      },
      select: SALE_SELECT,
      orderBy: { paidAt: "asc" },
    }),
    prisma.incomingInvoice.findMany({
      where: {
        status: "APPROVED",
        vatReturnId: null,
        invoiceDate: { not: null, lt: upperBound(period) },
      },
      select: PURCHASE_SELECT,
      orderBy: { invoiceDate: "asc" },
    }),
  ]);

  const sales: VatSaleItem[] = [];
  for (const row of saleRows) {
    const day = berlinDay(row.paidAt!);
    if (effectivePeriod(day, rules, filedKeys).key !== period.key) continue;
    sales.push(toSale(row, !inPeriod(day)));
  }
  const purchases: VatPurchaseItem[] = [];
  for (const row of purchaseRows) {
    const day = berlinDay(row.invoiceDate!);
    if (effectivePeriod(day, rules, filedKeys).key !== period.key) continue;
    purchases.push(toPurchase(row, !inPeriod(day), standardRate));
  }

  return {
    period,
    filed: null,
    figures: computeFigures(sales, purchases),
    sales,
    purchases,
    uncheckedCount,
  };
}

/**
 * Zeilen der Voranmeldung mit ELSTER-Kennziffern, in der Reihenfolge des
 * Formulars. `tax` ist vorzeichenrichtig: Vorsteuer negativ.
 */
export interface VatFormRow {
  code: string;
  label: string;
  hint: string | null;
  base: number | null;
  tax: number | null;
  /** Summenzeile */
  total?: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function vatFormRows(f: VatFigures): VatFormRow[] {
  const rows: VatFormRow[] = [];
  const rate = (r: number) => f.sales.find((s) => s.rate === r);
  const std = rate(19);
  const reduced = rate(7);
  rows.push({
    code: "81",
    label: "Umsätze zu 19 %",
    hint: std ? plural(std.count, "Zahlungseingang", "Zahlungseingänge") : null,
    base: std?.net ?? null,
    tax: std?.tax ?? null,
  });
  rows.push({
    code: "86",
    label: "Umsätze zu 7 %",
    hint: reduced ? plural(reduced.count, "Zahlungseingang", "Zahlungseingänge") : null,
    base: reduced?.net ?? null,
    tax: reduced?.tax ?? null,
  });
  for (const other of f.sales.filter((s) => s.rate !== 19 && s.rate !== 7)) {
    rows.push({
      code: "35 / 36",
      label: `Umsätze zu anderen Steuersätzen (${String(other.rate).replace(".", ",")} %)`,
      hint: plural(other.count, "Zahlungseingang", "Zahlungseingänge"),
      base: other.net,
      tax: other.tax,
    });
  }
  if (f.salesWithoutVat.count > 0) {
    rows.push({
      code: "—",
      label: "Zahlungseingänge ohne Umsatzsteuer",
      hint: `${plural(f.salesWithoutVat.count, "Rechnung", "Rechnungen")} mit Satz 0 % — Kennziffer mit dem Steuerbüro klären`,
      base: f.salesWithoutVat.net,
      tax: null,
    });
  }
  rows.push({
    code: "46 / 47",
    label: "Leistungen ausländischer Unternehmer (§ 13b)",
    hint: f.reverseCharge.count
      ? plural(f.reverseCharge.count, "Eingangsrechnung", "Eingangsrechnungen")
      : null,
    base: f.reverseCharge.count ? f.reverseCharge.net : null,
    tax: f.reverseCharge.count ? f.reverseCharge.tax : null,
  });
  rows.push({
    code: "66",
    label: "Vorsteuer aus Rechnungen",
    hint: f.inputTax.count
      ? plural(f.inputTax.count, "Eingangsrechnung", "Eingangsrechnungen")
      : null,
    base: null,
    tax: f.inputTax.count ? -f.inputTax.amount : null,
  });
  rows.push({
    code: "67",
    label: "Vorsteuer aus § 13b-Leistungen",
    hint: null,
    base: null,
    tax: f.reverseCharge.count ? -f.reverseCharge.tax : null,
  });
  rows.push({
    code: "83",
    label: f.payable < 0 ? "Erstattung" : "Vorauszahlung",
    hint: null,
    base: null,
    tax: f.payable,
    total: true,
  });
  return rows;
}
