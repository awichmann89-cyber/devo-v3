import type { CostKind } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizeIban } from "@/lib/giro-code";
import { normalizeCompanyName } from "./names";
import type { ExtractedSeller, SupplierMatchReason } from "./types";

export interface SupplierMatch {
  id: string;
  reason: SupplierMatchReason;
  iban: string | null;
  defaultCostKind: CostKind | null;
  paymentTermDays: number | null;
}

/** Postfächer bei Freemail-Anbietern sagen nichts über die Firma aus. */
const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "gmx.de", "gmx.net", "gmx.at", "gmx.ch", "web.de",
  "t-online.de", "outlook.com", "outlook.de", "hotmail.com", "hotmail.de", "live.de",
  "live.com", "icloud.com", "me.com", "yahoo.com", "yahoo.de", "posteo.de", "mailbox.org",
  "freenet.de", "aol.com", "proton.me", "protonmail.com", "arcor.de", "online.de",
]);

function normalizeVatId(v: string | null | undefined): string {
  return (v ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();
}

function emailDomain(email: string | null | undefined): string | null {
  const at = (email ?? "").trim().toLowerCase().lastIndexOf("@");
  if (at < 0) return null;
  const domain = (email ?? "").trim().toLowerCase().slice(at + 1);
  return domain && !FREEMAIL.has(domain) ? domain : null;
}

/**
 * Sucht den Lieferanten zu den erkannten Rechnungssteller-Daten. Reihenfolge
 * nach Verlässlichkeit: USt-ID, IBAN, Name, zuletzt die Absender-Adresse der
 * E-Mail. Ein Treffer zählt nur, wenn er eindeutig ist.
 */
export async function matchSupplier(
  seller: ExtractedSeller,
  senderEmail: string | null
): Promise<SupplierMatch | null> {
  const suppliers = await prisma.supplier.findMany({
    select: {
      id: true,
      name: true,
      vatId: true,
      iban: true,
      email: true,
      defaultCostKind: true,
      paymentTermDays: true,
    },
  });
  if (suppliers.length === 0) return null;

  const unique = (
    reason: SupplierMatchReason,
    hits: typeof suppliers
  ): SupplierMatch | null =>
    hits.length === 1
      ? {
          id: hits[0].id,
          reason,
          iban: hits[0].iban,
          defaultCostKind: hits[0].defaultCostKind,
          paymentTermDays: hits[0].paymentTermDays,
        }
      : null;

  const vatId = normalizeVatId(seller.vatId);
  if (vatId) {
    const hit = unique("vatId", suppliers.filter((s) => normalizeVatId(s.vatId) === vatId));
    if (hit) return hit;
  }

  const iban = normalizeIban(seller.iban);
  if (iban) {
    const hit = unique("iban", suppliers.filter((s) => normalizeIban(s.iban) === iban));
    if (hit) return hit;
  }

  const name = seller.name ? normalizeCompanyName(seller.name) : "";
  if (name) {
    const hit = unique("name", suppliers.filter((s) => normalizeCompanyName(s.name) === name));
    if (hit) return hit;
  }

  for (const address of [seller.email, senderEmail]) {
    const email = address?.trim().toLowerCase();
    if (!email) continue;
    const exact = unique("email", suppliers.filter((s) => s.email?.trim().toLowerCase() === email));
    if (exact) return exact;
    const domain = emailDomain(email);
    if (!domain) continue;
    const byDomain = unique("email", suppliers.filter((s) => emailDomain(s.email) === domain));
    if (byDomain) return byDomain;
  }
  return null;
}
