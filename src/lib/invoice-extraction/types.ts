/**
 * Ergebnis der automatischen Erkennung eines Belegs — egal ob aus einer
 * E-Rechnung (XRechnung/ZUGFeRD) gelesen oder per KI aus PDF/Foto.
 *
 * Wird als JSON in `IncomingInvoice.extraction` abgelegt; deshalb nur
 * serialisierbare Werte (Datum als „JJJJ-MM-TT“).
 */
export interface ExtractedInvoice {
  /** Lesbare Herkunft, z.B. „ZUGFeRD / Factur-X“ oder „KI-Erkennung“. */
  format: string;
  /** false, wenn das Dokument gar keine Rechnung ist (nur KI). */
  isInvoice: boolean;
  /** Gutschrift/Rechnungskorrektur — Beträge sind dann negativ. */
  isCreditNote: boolean;
  number: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  servicePeriodStart: string | null;
  servicePeriodEnd: string | null;
  currency: string | null;
  totalNet: number | null;
  totalVat: number | null;
  totalGross: number | null;
  /** Steuersatz in Prozent; null bei gemischten Sätzen. */
  vatPercent: number | null;
  reverseCharge: boolean;
  skontoPercent: number | null;
  /** Skontofrist in Tagen ab Rechnungsdatum. */
  skontoDays: number | null;
  paymentReference: string | null;
  /** Zahlungsbedingungen im Wortlaut. */
  paymentTerms: string | null;
  seller: ExtractedSeller;
  lines: ExtractedLine[];
}

export interface ExtractedSeller {
  name: string | null;
  street: string | null;
  zip: string | null;
  city: string | null;
  /** ISO-3166-Alpha-2 */
  country: string | null;
  vatId: string | null;
  email: string | null;
  phone: string | null;
  contactPerson: string | null;
  iban: string | null;
  bic: string | null;
}

export interface ExtractedLine {
  description: string;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  netAmount: number | null;
  vatPercent: number | null;
}

/** Woran ein Lieferant erkannt wurde — für den Hinweis in der Prüfansicht. */
export type SupplierMatchReason = "vatId" | "iban" | "name" | "email";

/** Erkennungsergebnis plus das, was die Lieferanten-Suche ergeben hat. */
export type StoredExtraction = ExtractedInvoice & {
  supplierMatchedBy?: SupplierMatchReason | null;
};

/**
 * Nach dieser Zeit gilt eine laufende Erkennung als abgebrochen (Function
 * beendet, Timeout) und darf neu gestartet werden.
 */
export const EXTRACTION_STALE_MS = 5 * 60 * 1000;

export const EMPTY_SELLER: ExtractedSeller = {
  name: null,
  street: null,
  zip: null,
  city: null,
  country: null,
  vatId: null,
  email: null,
  phone: null,
  contactPerson: null,
  iban: null,
  bic: null,
};

/** Liest das in der DB abgelegte JSON defensiv zurück. */
export function parseStoredExtraction(value: unknown): StoredExtraction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Partial<StoredExtraction>;
  if (typeof v.format !== "string" || !v.seller || !Array.isArray(v.lines)) return null;
  return v as StoredExtraction;
}

/** „JJJJ-MM-TT“ → Date (UTC-Mitternacht) oder null bei ungültigem Wert. */
export function isoDateToDate(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
