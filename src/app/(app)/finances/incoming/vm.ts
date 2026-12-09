import type {
  CostKind,
  IncomingInvoice,
  IncomingInvoiceSource,
  IncomingInvoiceStatus,
  PaymentAccountKind,
} from "@prisma/client";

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

type Row = IncomingInvoice & {
  supplier: { name: string; iban: string | null; bic: string | null } | null;
  paymentAccount: { name: string } | null;
  paymentMethod: { name: string } | null;
};

/** Prisma-`include`, das `toIncomingInvoiceVM` erwartet. */
export const INCOMING_INVOICE_INCLUDE = {
  supplier: { select: { name: true, iban: true, bic: true } },
  paymentAccount: { select: { name: true } },
  paymentMethod: { select: { name: true } },
} as const;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const num = (d: { toString(): string } | null) => (d !== null ? Number(d) : null);

export function toIncomingInvoiceVM(inv: Row): IncomingInvoiceVM {
  return {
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
  };
}
