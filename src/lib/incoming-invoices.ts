/**
 * Gemeinsame Regeln für Eingangsrechnungen — von Client und Server genutzt.
 *
 * Liegt bewusst hier und nicht in einer `actions.ts`: Aus einem
 * `"use server"`-Modul dürfen nur async Funktionen exportiert werden.
 */

/** Obergrenze pro Beleg. Rechnungen sind klein; 20 MB reichen auch für Scans. */
export const MAX_INVOICE_UPLOAD_BYTES = 20 * 1024 * 1024;

/** Alle Belege liegen unter diesem Prefix im Blob-Store. */
export const INCOMING_INVOICE_BLOB_PREFIX = "incoming-invoices/";

/** Erlaubte Belegformate: PDF, Fotos/Scans und E-Rechnungs-XML. */
export const INVOICE_UPLOAD_ACCEPT =
  "application/pdf,image/jpeg,image/png,image/webp,application/xml,text/xml";

export function isAllowedInvoiceType(contentType: string): boolean {
  return INVOICE_UPLOAD_ACCEPT.split(",").includes(contentType);
}

const TYPE_ALIASES: Record<string, string> = {
  "application/x-pdf": "application/pdf",
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
};

const TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  xml: "application/xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/**
 * Tatsächlicher Belegtyp aus gemeldetem Typ und Dateiname. Mailprogramme
 * schicken PDFs gern als „application/octet-stream“, und Browser melden je
 * nach System gar keinen Typ (leer) — dann entscheidet die Dateiendung.
 */
export function resolveInvoiceType(contentType: string, fileName: string): string {
  const raw = contentType.split(";")[0].trim().toLowerCase();
  const type = TYPE_ALIASES[raw] ?? raw;
  if (isAllowedInvoiceType(type)) return type;
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return TYPE_BY_EXTENSION[ext] ?? type;
}

/**
 * Adresse des Eingangspostfachs (Env INVOICE_INBOX_ADDRESS), kleingeschrieben.
 * null = Empfang per E-Mail ist für diese Instanz nicht eingerichtet.
 */
export function inboxAddress(): string | null {
  return process.env.INVOICE_INBOX_ADDRESS?.trim().toLowerCase() || null;
}

/** Ganze Tage von heute bis zum Datum (negativ = überfällig), tagesgenau. */
export function daysUntil(date: Date | string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86_400_000);
}

/** „heute", „in 3 Tagen", „seit 7 Tagen" — für die Fälligkeits-Spalte. */
export function dueLabel(date: Date | string): string {
  const n = daysUntil(date);
  if (n === 0) return "heute";
  if (n === 1) return "morgen";
  if (n === -1) return "seit gestern";
  return n > 0 ? `in ${n} Tagen` : `seit ${-n} Tagen`;
}

/**
 * Zahlbetrag unter Berücksichtigung von Skonto: Läuft die Skontofrist noch,
 * wird der gekürzte Betrag vorgeschlagen, sonst der volle Brutto-Betrag.
 */
export function payableAmount(inv: {
  totalGross: number | null;
  skontoPercent: number | null;
  skontoUntil: Date | string | null;
}): { amount: number | null; skonto: boolean } {
  if (inv.totalGross === null) return { amount: null, skonto: false };
  const active =
    inv.skontoPercent !== null &&
    inv.skontoPercent > 0 &&
    inv.skontoUntil !== null &&
    daysUntil(inv.skontoUntil) >= 0;
  if (!active) return { amount: inv.totalGross, skonto: false };
  const reduced = Math.round(inv.totalGross * (100 - inv.skontoPercent!)) / 100;
  return { amount: reduced, skonto: true };
}

export type AllocationState = "none" | "partial" | "full" | "overhead";

/**
 * Wie weit der Nettobetrag einer Rechnung auf Projekte/Gemeinkosten verteilt
 * ist. Eine Rechnung der Kostenart „Gemeinkosten" ohne Zeilen gilt als
 * vollständig Gemeinkosten — sie muss nicht eigens zugeordnet werden.
 */
export function allocationState(inv: {
  costKind: string | null;
  totalNet: number | null;
  allocations: { projectId: string | null; amountNet: number }[];
}): AllocationState {
  if (inv.allocations.length === 0) {
    return inv.costKind === "OVERHEAD" ? "overhead" : "none";
  }
  const allocated = inv.allocations.reduce((s, a) => s + a.amountNet, 0);
  if (inv.totalNet !== null && Math.abs(inv.totalNet - allocated) >= 0.01) {
    return "partial";
  }
  return inv.allocations.every((a) => a.projectId === null) ? "overhead" : "full";
}
