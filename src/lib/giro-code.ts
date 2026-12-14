/**
 * GiroCode (EPC-QR-Code) für SEPA-Überweisungen.
 *
 * Der Code enthält Empfänger, IBAN, Betrag und Verwendungszweck als reinen
 * Text nach dem EPC069-12-Standard — jede Banking-App in Deutschland liest ihn
 * und füllt daraus die Überweisung vor. Es fließt nichts über einen Dienst:
 * der Text wird lokal gebaut und als QR-Code gerendert.
 *
 * Client-safe (keine Server-Imports), damit Detailseite und Zahllauf den Code
 * direkt im Browser erzeugen können.
 */

/** Entfernt Leerzeichen und setzt Großbuchstaben. */
export function normalizeIban(iban: string | null | undefined): string {
  return (iban ?? "").replace(/\s+/g, "").toUpperCase();
}

/**
 * Prüft Aufbau und Prüfziffer (ISO 13616, Modulo 97). Fängt Tippfehler ab,
 * bevor eine Überweisung an die falsche Nummer geht — ob das Konto existiert,
 * sagt die Prüfung nicht.
 */
export function isValidIban(iban: string | null | undefined): boolean {
  const s = normalizeIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  // Deutsche IBANs sind immer 22 Zeichen lang.
  if (s.startsWith("DE") && s.length !== 22) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    // A=10 … Z=35; Ziffer für Ziffer rechnen, damit keine BigInt nötig ist.
    const digits = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of digits) {
      remainder = (remainder * 10 + Number(d)) % 97;
    }
  }
  return remainder === 1;
}

export interface GiroCodeInput {
  /** Kontoinhaber / Empfänger (max. 70 Zeichen). */
  name: string;
  iban: string;
  bic?: string | null;
  /** Betrag in Euro, 0,01 – 999.999.999,99. */
  amount: number;
  /** Verwendungszweck (max. 140 Zeichen). */
  reference: string;
}

/** Warum sich für eine Rechnung (noch) kein GiroCode bauen lässt. */
export function giroCodeProblem(input: Partial<GiroCodeInput>): string | null {
  if (!input.name?.trim()) return "Empfänger fehlt";
  if (!normalizeIban(input.iban)) return "IBAN des Lieferanten fehlt";
  if (!isValidIban(input.iban)) return "IBAN des Lieferanten ist ungültig";
  if (!(typeof input.amount === "number" && input.amount >= 0.01)) return "Betrag fehlt";
  if (input.amount > 999_999_999.99) return "Betrag zu groß für einen GiroCode";
  return null;
}

/** Einzeilig, ohne Steuerzeichen, auf die Feldlänge des Standards gekürzt. */
function field(value: string, max: number): string {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

/**
 * Baut den Text für den QR-Code. Version 002 (BIC optional), Zeichensatz
 * UTF-8, Fehlerkorrektur-Stufe M beim Rendern verwenden (Vorgabe des
 * Standards).
 *
 * Wirft, wenn Pflichtangaben fehlen — vorher `giroCodeProblem` fragen.
 */
export function buildGiroCodePayload(input: GiroCodeInput): string {
  const problem = giroCodeProblem(input);
  if (problem) throw new Error(problem);
  return [
    "BCD", // Service Tag
    "002", // Version
    "1", // Zeichensatz: UTF-8
    "SCT", // SEPA Credit Transfer
    field(input.bic ?? "", 11).toUpperCase(),
    field(input.name, 70),
    normalizeIban(input.iban),
    `EUR${input.amount.toFixed(2)}`,
    "", // Purpose-Code
    "", // Strukturierte Referenz (ungenutzt — wir nehmen den Freitext)
    field(input.reference, 140),
  ].join("\n");
}
