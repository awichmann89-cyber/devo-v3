import type {
  CostKind,
  Prisma,
  IncomingInvoiceSource,
  IncomingInvoiceStatus,
  InvoiceExtractionMethod,
  PaymentAccountKind,
} from "@prisma/client";
import {
  EXTRACTION_STALE_MS,
  parseStoredExtraction,
  type StoredExtraction,
} from "@/lib/invoice-extraction/types";

/** Serialisierbare Sicht einer Eingangsrechnung für Client-Komponenten. */
export interface IncomingInvoiceVM {
  id: string;
  docNumber: string;
  supplierId: string | null;
  supplierName: string | null;
  supplierIban: string | null;
  supplierBic: string | null;
  number: string | null;
  costKind: CostKind | null;
  status: IncomingInvoiceStatus;
  source: IncomingInvoiceSource;
  invoiceDate: string | null;
  receivedAt: string;
  dueDate: string | null;
  servicePeriodStart: string | null;
  servicePeriodEnd: string | null;
  totalNet: number | null;
  totalVat: number | null;
  totalGross: number | null;
  vatPercent: number | null;
  reverseCharge: boolean;
  skontoPercent: number | null;
  skontoUntil: string | null;
  paymentReference: string | null;
  notes: string | null;
  fileName: string | null;
  mimeType: string | null;
  blobUrl: string | null;
  paidAt: string | null;
  paidAmount: number | null;
  paymentAccountName: string | null;
  paymentMethodName: string | null;
  /** Aufteilung des Nettobetrags auf Projekte bzw. Gemeinkosten. */
  allocations: CostAllocationVM[];
  /** Absender und Betreff, wenn der Beleg über das Postfach kam. */
  inboundFrom: string | null;
  inboundSubject: string | null;
  /** Hinweise aus den Schlagwort-Regeln der Mail, z.B. „Bereits bezahlt“. */
  mailHints: string[];
  /**
   * Stand der automatischen Erkennung. „running“ nur, solange die Erkennung
   * nicht als abgebrochen gilt; „none“ = nicht ausgelesen.
   */
  extractionState: "none" | "running" | "done" | "failed";
  extractionMethod: InvoiceExtractionMethod | null;
  extractionError: string | null;
  /** Erkannte Daten; in Listen weggelassen (null). */
  extraction: StoredExtraction | null;
}

/** Mail aus dem Eingangspostfach, aus der kein Beleg entstand. */
export interface InboundEmailNoticeVM {
  id: string;
  fromAddress: string;
  subject: string | null;
  receivedAt: string;
  failed: boolean;
  note: string | null;
}

export interface CostAllocationVM {
  id: string;
  /** null = Gemeinkosten */
  projectId: string | null;
  projectName: string | null;
  costKind: CostKind;
  amountNet: number;
  /** Ausgangsrechnung; null = automatisch die Schlussrechnung des Projekts. */
  invoiceId: string | null;
  note: string | null;
}

/** Projekt in der Zuordnungs-Auswahl, samt seiner Ausgangsrechnungen. */
export interface AllocationProjectOption {
  id: string;
  name: string;
  customerName: string | null;
  planningStart: string;
  invoices: { id: string; number: string; isPrepayment: boolean }[];
}

/** Vorschlag aus dem Plan: geplante Zumietung oder Einsatz dieses Lieferanten. */
export interface AllocationSuggestion {
  projectId: string;
  projectName: string;
  costKind: CostKind;
  /** Was im Projekt für diesen Lieferanten geplant ist (z.B. „2 Zumietungen"). */
  reason: string;
  /** Geplanter Betrag; null wenn kein Satz hinterlegt ist. */
  planned: number | null;
  /** Bereits aus anderen Rechnungen dieses Lieferanten zugeordnet. */
  alreadyAllocated: number;
}

export interface SupplierOption {
  id: string;
  name: string;
  iban: string | null;
  defaultCostKind: CostKind | null;
  paymentTermDays: number | null;
  country: string;
}

export interface PaymentAccountOption {
  id: string;
  name: string;
  kind: PaymentAccountKind;
  isDefault: boolean;
}

export interface PaymentMethodOption {
  id: string;
  name: string;
}

/** Prisma-`include`, das `toIncomingInvoiceVM` erwartet. */
export const INCOMING_INVOICE_INCLUDE = {
  supplier: { select: { name: true, iban: true, bic: true } },
  paymentAccount: { select: { name: true } },
  paymentMethod: { select: { name: true } },
  inboundEmail: { select: { fromAddress: true, subject: true, keywordHits: true } },
  allocations: {
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      projectId: true,
      costKind: true,
      amountNet: true,
      invoiceId: true,
      note: true,
      project: { select: { name: true } },
    },
  },
} satisfies Prisma.IncomingInvoiceInclude;

type Row = Prisma.IncomingInvoiceGetPayload<{ include: typeof INCOMING_INVOICE_INCLUDE }>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const num = (d: { toString(): string } | null) => (d !== null ? Number(d) : null);

function extractionState(inv: Row): IncomingInvoiceVM["extractionState"] {
  if (inv.extractionStatus === "DONE") return "done";
  if (inv.extractionStatus === "FAILED") return "failed";
  if (inv.extractionStatus === "NONE") return "none";
  const started = inv.extractionStartedAt?.getTime() ?? 0;
  return Date.now() - started < EXTRACTION_STALE_MS ? "running" : "failed";
}

/**
 * @param withExtraction Erkannte Daten mitgeben — nur für die Detailansicht;
 *   Listen brauchen die Positionen nicht.
 */
export function toIncomingInvoiceVM(inv: Row, withExtraction = false): IncomingInvoiceVM {
  const state = extractionState(inv);
  return {
    inboundFrom: inv.inboundEmail?.fromAddress ?? null,
    inboundSubject: inv.inboundEmail?.subject ?? null,
    mailHints: inv.inboundEmail?.keywordHits ?? [],
    extractionState: state,
    extractionMethod: inv.extractionMethod,
    extractionError:
      inv.extractionError ??
      (state === "failed" ? "Die Erkennung wurde nicht abgeschlossen." : null),
    extraction: withExtraction ? parseStoredExtraction(inv.extraction) : null,
    id: inv.id,
    docNumber: inv.docNumber,
    supplierId: inv.supplierId,
    supplierName: inv.supplier?.name ?? null,
    supplierIban: inv.supplier?.iban ?? null,
    supplierBic: inv.supplier?.bic ?? null,
    number: inv.number,
    costKind: inv.costKind,
    status: inv.status,
    source: inv.source,
    invoiceDate: iso(inv.invoiceDate),
    receivedAt: inv.receivedAt.toISOString(),
    dueDate: iso(inv.dueDate),
    servicePeriodStart: iso(inv.servicePeriodStart),
    servicePeriodEnd: iso(inv.servicePeriodEnd),
    totalNet: num(inv.totalNet),
    totalVat: num(inv.totalVat),
    totalGross: num(inv.totalGross),
    vatPercent: num(inv.vatPercent),
    reverseCharge: inv.reverseCharge,
    skontoPercent: num(inv.skontoPercent),
    skontoUntil: iso(inv.skontoUntil),
    paymentReference: inv.paymentReference,
    notes: inv.notes,
    fileName: inv.fileName,
    mimeType: inv.mimeType,
    blobUrl: inv.blobUrl,
    paidAt: iso(inv.paidAt),
    paidAmount: num(inv.paidAmount),
    paymentAccountName: inv.paymentAccount?.name ?? null,
    paymentMethodName: inv.paymentMethod?.name ?? null,
    allocations: inv.allocations.map((a) => ({
      id: a.id,
      projectId: a.projectId,
      projectName: a.project?.name ?? null,
      costKind: a.costKind,
      amountNet: Number(a.amountNet),
      invoiceId: a.invoiceId,
      note: a.note,
    })),
  };
}
