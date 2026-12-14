import { XMLParser } from "fast-xml-parser";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import {
  EMPTY_SELLER,
  type ExtractedInvoice,
  type ExtractedLine,
  type ExtractedSeller,
} from "./types";

/**
 * E-Rechnungen nach EN 16931 lesen — ohne KI, die Daten stehen strukturiert
 * im XML:
 *   * CII (Cross Industry Invoice): ZUGFeRD / Factur-X, XRechnung-CII
 *   * UBL (Invoice / CreditNote): XRechnung-UBL, Peppol
 *
 * ZUGFeRD-PDFs tragen das XML als eingebettete Datei; `extractEmbeddedXml`
 * holt es heraus.
 */

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  // Werte bleiben Text: „007“ als Rechnungsnummer darf keine Zahl werden.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

// ---------- kleine Helfer für den geparsten Baum ----------

function child(node: unknown, ...path: string[]): unknown {
  let cur: unknown = node;
  for (const key of path) {
    if (Array.isArray(cur)) cur = cur[0];
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Node)[key];
  }
  return Array.isArray(cur) ? cur[0] : cur;
}

function list(node: unknown, ...path: string[]): unknown[] {
  let cur: unknown = node;
  for (const key of path) {
    if (Array.isArray(cur)) cur = cur[0];
    if (!cur || typeof cur !== "object") return [];
    cur = (cur as Node)[key];
  }
  if (cur === undefined || cur === null) return [];
  return Array.isArray(cur) ? cur : [cur];
}

function text(node: unknown, ...path: string[]): string | null {
  const v = path.length > 0 ? child(node, ...path) : node;
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return String(v);
  if (typeof v === "object") {
    const t = (v as Node)["#text"];
    if (typeof t === "string") return t.trim() || null;
    if (typeof t === "number") return String(t);
  }
  return null;
}

function attr(node: unknown, name: string): string | null {
  if (!node || typeof node !== "object") return null;
  const v = (node as Node)[`@_${name}`];
  return typeof v === "string" ? v : null;
}

function amount(node: unknown, ...path: string[]): number | null {
  const t = text(node, ...path);
  if (t === null) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** „20260131“ (CII, Format 102) oder „2026-01-31“ (UBL) → „2026-01-31“. */
function isoDate(value: string | null): string | null {
  if (!value) return null;
  const v = value.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const dashed = /^(\d{4}-\d{2}-\d{2})/.exec(v);
  return dashed ? dashed[1] : null;
}

/**
 * XRechnung kodiert Skonto im Freitext der Zahlungsbedingungen:
 * „#SKONTO#TAGE=14#PROZENT=2.00#“.
 */
function skontoFromTerms(terms: string | null): { percent: number; days: number } | null {
  if (!terms) return null;
  const m = /#SKONTO#TAGE=(\d+)#PROZENT=(\d+(?:[.,]\d+)?)#/i.exec(terms);
  if (!m) return null;
  const percent = Number(m[2].replace(",", "."));
  return percent > 0 ? { percent, days: Number(m[1]) } : null;
}

/** Zahlungsbedingungen ohne die maschinenlesbaren #SKONTO#-Codes. */
function readableTerms(terms: string | null): string | null {
  if (!terms) return null;
  return terms.replace(/#SKONTO#[^\n]*#/gi, "").replace(/\s+/g, " ").trim() || null;
}

/** Ein Steuersatz für die ganze Rechnung — oder null bei gemischten Sätzen. */
function singleRate(rates: (number | null)[]): number | null {
  const distinct = [...new Set(rates.filter((r): r is number => r !== null))];
  return distinct.length === 1 ? distinct[0] : null;
}

function negate(n: number | null): number | null {
  return n === null || n === 0 ? n : -n;
}

/** Bei Gutschriften alle Beträge negativ führen. */
function applyCreditNote(inv: ExtractedInvoice): ExtractedInvoice {
  if (!inv.isCreditNote) return inv;
  // Manche Aussteller liefern Gutschriften schon mit negativen Summen.
  if ((inv.totalGross ?? 0) < 0) return inv;
  return {
    ...inv,
    totalNet: negate(inv.totalNet),
    totalVat: negate(inv.totalVat),
    totalGross: negate(inv.totalGross),
    lines: inv.lines.map((l) => ({ ...l, netAmount: negate(l.netAmount) })),
  };
}

// ---------- CII (ZUGFeRD / Factur-X / XRechnung-CII) ----------

function parseCii(root: unknown): ExtractedInvoice {
  const doc = child(root, "ExchangedDocument");
  const tx = child(root, "SupplyChainTradeTransaction");
  const agreement = child(tx, "ApplicableHeaderTradeAgreement");
  const delivery = child(tx, "ApplicableHeaderTradeDelivery");
  const settlement = child(tx, "ApplicableHeaderTradeSettlement");
  const sellerNode = child(agreement, "SellerTradeParty");
  const address = child(sellerNode, "PostalTradeAddress");
  const contact = child(sellerNode, "DefinedTradeContact");

  const vatReg = list(sellerNode, "SpecifiedTaxRegistration")
    .map((r) => child(r, "ID"))
    .find((id) => attr(id, "schemeID") === "VA");

  const means = list(settlement, "SpecifiedTradeSettlementPaymentMeans");
  const account = means
    .map((m) => child(m, "PayeePartyCreditorFinancialAccount"))
    .find((a) => text(a, "IBANID"));
  const bic = means
    .map((m) => text(m, "PayeeSpecifiedCreditorFinancialInstitution", "BICID"))
    .find(Boolean);

  const seller: ExtractedSeller = {
    ...EMPTY_SELLER,
    name: text(sellerNode, "Name"),
    street: text(address, "LineOne"),
    zip: text(address, "PostcodeCode"),
    city: text(address, "CityName"),
    country: text(address, "CountryID")?.toUpperCase() ?? null,
    vatId: text(vatReg),
    email:
      text(contact, "EmailURIUniversalCommunication", "URIID") ??
      (attr(child(sellerNode, "URIUniversalCommunication", "URIID"), "schemeID") === "EM"
        ? text(sellerNode, "URIUniversalCommunication", "URIID")
        : null),
    phone: text(contact, "TelephoneUniversalCommunication", "CompleteNumber"),
    contactPerson: text(contact, "PersonName"),
    iban: text(account, "IBANID"),
    bic: bic ?? null,
  };

  const taxes = list(settlement, "ApplicableTradeTax");
  const terms = list(settlement, "SpecifiedTradePaymentTerms");
  const termsText =
    terms
      .map((t) => text(t, "Description"))
      .filter(Boolean)
      .join(" ") || null;
  const discount = terms
    .map((t) => child(t, "ApplicableTradePaymentDiscountTerms"))
    .find((d) => amount(d, "CalculationPercent"));
  const skonto =
    discount && amount(discount, "CalculationPercent")
      ? {
          percent: amount(discount, "CalculationPercent")!,
          days: amount(discount, "BasisPeriodMeasure") ?? 0,
        }
      : skontoFromTerms(termsText);

  const sum = child(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");
  const period = child(settlement, "BillingSpecifiedPeriod");
  const deliveryDate = isoDate(
    text(delivery, "ActualDeliverySupplyChainEvent", "OccurrenceDateTime", "DateTimeString")
  );

  const lines: ExtractedLine[] = list(tx, "IncludedSupplyChainTradeLineItem").map((l) => {
    const qty = child(l, "SpecifiedLineTradeDelivery", "BilledQuantity");
    const lineSettlement = child(l, "SpecifiedLineTradeSettlement");
    return {
      description: text(l, "SpecifiedTradeProduct", "Name") ?? "—",
      quantity: amount(qty),
      unit: attr(qty, "unitCode"),
      unitPrice: amount(l, "SpecifiedLineTradeAgreement", "NetPriceProductTradePrice", "ChargeAmount"),
      netAmount: amount(
        lineSettlement,
        "SpecifiedTradeSettlementLineMonetarySummation",
        "LineTotalAmount"
      ),
      vatPercent: amount(lineSettlement, "ApplicableTradeTax", "RateApplicablePercent"),
    };
  });

  const typeCode = text(doc, "TypeCode");
  return applyCreditNote({
    format: "ZUGFeRD / Factur-X",
    isInvoice: true,
    isCreditNote: typeCode === "381" || typeCode === "384",
    number: text(doc, "ID"),
    invoiceDate: isoDate(text(doc, "IssueDateTime", "DateTimeString")),
    dueDate:
      terms.map((t) => isoDate(text(t, "DueDateDateTime", "DateTimeString"))).find(Boolean) ??
      null,
    servicePeriodStart:
      isoDate(text(period, "StartDateTime", "DateTimeString")) ?? deliveryDate,
    servicePeriodEnd: isoDate(text(period, "EndDateTime", "DateTimeString")) ?? deliveryDate,
    currency: text(settlement, "InvoiceCurrencyCode"),
    totalNet: amount(sum, "TaxBasisTotalAmount"),
    totalVat: amount(sum, "TaxTotalAmount"),
    totalGross: amount(sum, "GrandTotalAmount"),
    vatPercent: singleRate(taxes.map((t) => amount(t, "RateApplicablePercent"))),
    reverseCharge: taxes.some((t) => text(t, "CategoryCode") === "AE"),
    skontoPercent: skonto?.percent ?? null,
    skontoDays: skonto ? skonto.days : null,
    paymentReference: text(settlement, "PaymentReference"),
    paymentTerms: readableTerms(termsText),
    seller,
    lines,
  });
}

// ---------- UBL (XRechnung-UBL, Peppol) ----------

function parseUbl(root: unknown, isCreditNote: boolean): ExtractedInvoice {
  const party = child(root, "AccountingSupplierParty", "Party");
  const address = child(party, "PostalAddress");
  const contact = child(party, "Contact");
  const vatScheme = list(party, "PartyTaxScheme").find(
    (s) => text(s, "TaxScheme", "ID")?.toUpperCase() === "VAT"
  );

  const means = list(root, "PaymentMeans");
  const account = means
    .map((m) => child(m, "PayeeFinancialAccount"))
    .find((a) => text(a, "ID"));

  const seller: ExtractedSeller = {
    ...EMPTY_SELLER,
    name:
      text(party, "PartyLegalEntity", "RegistrationName") ?? text(party, "PartyName", "Name"),
    street: text(address, "StreetName"),
    zip: text(address, "PostalZone"),
    city: text(address, "CityName"),
    country: text(address, "Country", "IdentificationCode")?.toUpperCase() ?? null,
    vatId: text(vatScheme, "CompanyID"),
    email: text(contact, "ElectronicMail"),
    phone: text(contact, "Telephone"),
    contactPerson: text(contact, "Name"),
    iban: text(account, "ID"),
    bic: text(account, "FinancialInstitutionBranch", "ID"),
  };

  const subtotals = list(root, "TaxTotal").flatMap((t) => list(t, "TaxSubtotal"));
  const termsText =
    list(root, "PaymentTerms")
      .map((t) => text(t, "Note"))
      .filter(Boolean)
      .join(" ") || null;
  const skonto = skontoFromTerms(termsText);
  const total = child(root, "LegalMonetaryTotal");
  const period = child(root, "InvoicePeriod");

  const lineKey = isCreditNote ? "CreditNoteLine" : "InvoiceLine";
  const qtyKey = isCreditNote ? "CreditedQuantity" : "InvoicedQuantity";
  const lines: ExtractedLine[] = list(root, lineKey).map((l) => {
    const qty = child(l, qtyKey);
    return {
      description: text(l, "Item", "Name") ?? text(l, "Item", "Description") ?? "—",
      quantity: amount(qty),
      unit: attr(qty, "unitCode"),
      unitPrice: amount(l, "Price", "PriceAmount"),
      netAmount: amount(l, "LineExtensionAmount"),
      vatPercent: amount(l, "Item", "ClassifiedTaxCategory", "Percent"),
    };
  });

  return applyCreditNote({
    format: "XRechnung (UBL)",
    isInvoice: true,
    isCreditNote,
    number: text(root, "ID"),
    invoiceDate: isoDate(text(root, "IssueDate")),
    dueDate: isoDate(text(root, "DueDate") ?? text(root, "PaymentMeans", "PaymentDueDate")),
    servicePeriodStart: isoDate(text(period, "StartDate")),
    servicePeriodEnd: isoDate(text(period, "EndDate")),
    currency: text(root, "DocumentCurrencyCode"),
    totalNet: amount(total, "TaxExclusiveAmount"),
    totalVat: amount(root, "TaxTotal", "TaxAmount"),
    totalGross: amount(total, "TaxInclusiveAmount"),
    vatPercent: singleRate(subtotals.map((s) => amount(s, "TaxCategory", "Percent"))),
    reverseCharge: subtotals.some((s) => text(s, "TaxCategory", "ID") === "AE"),
    skontoPercent: skonto?.percent ?? null,
    skontoDays: skonto ? skonto.days : null,
    paymentReference: means.map((m) => text(m, "PaymentID")).find(Boolean) ?? null,
    paymentTerms: readableTerms(termsText),
    seller,
    lines,
  });
}

// ---------- öffentliche Funktionen ----------

/**
 * Liest ein E-Rechnungs-XML. Gibt null zurück, wenn das XML keine Rechnung
 * nach CII oder UBL ist (oder gar kein gültiges XML).
 */
export function parseEInvoiceXml(xml: string): ExtractedInvoice | null {
  let tree: Node;
  try {
    tree = parser.parse(xml) as Node;
  } catch {
    return null;
  }
  if (tree.CrossIndustryInvoice) return parseCii(tree.CrossIndustryInvoice);
  if (tree.Invoice) return parseUbl(tree.Invoice, false);
  if (tree.CreditNote) return parseUbl(tree.CreditNote, true);
  return null;
}

function pdfText(obj: unknown): string | null {
  if (obj instanceof PDFString || obj instanceof PDFHexString) return obj.decodeText();
  return null;
}

/** Sammelt alle Dateispezifikationen aus einem PDF-Namensbaum. */
function collectFileSpecs(tree: PDFDict, out: PDFDict[], depth = 0) {
  if (depth > 8) return;
  const names = tree.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (names) {
    for (let i = 1; i < names.size(); i += 2) {
      const spec = names.lookupMaybe(i, PDFDict);
      if (spec) out.push(spec);
    }
  }
  const kids = tree.lookupMaybe(PDFName.of("Kids"), PDFArray);
  if (kids) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = kids.lookupMaybe(i, PDFDict);
      if (kid) collectFileSpecs(kid, out, depth + 1);
    }
  }
}

/**
 * Holt das eingebettete Rechnungs-XML aus einem ZUGFeRD-/Factur-X-PDF.
 * Gibt null zurück, wenn das PDF keine XML-Datei trägt (normales PDF).
 */
export async function extractEmbeddedXml(pdf: Uint8Array): Promise<string | null> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    return null;
  }
  try {
    const specs: PDFDict[] = [];
    const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    const embedded = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
    if (embedded) collectFileSpecs(embedded, specs);
    // PDF/A-3 verweist zusätzlich über /AF auf die zugehörigen Dateien.
    const associated = doc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
    if (associated) {
      for (let i = 0; i < associated.size(); i++) {
        const spec = associated.lookupMaybe(i, PDFDict);
        if (spec) specs.push(spec);
      }
    }

    for (const spec of specs) {
      const fileName = (
        pdfText(spec.lookup(PDFName.of("UF"))) ??
        pdfText(spec.lookup(PDFName.of("F"))) ??
        ""
      ).toLowerCase();
      if (!fileName.endsWith(".xml")) continue;
      const ef = spec.lookupMaybe(PDFName.of("EF"), PDFDict);
      const stream = ef?.lookup(PDFName.of("F")) ?? ef?.lookup(PDFName.of("UF"));
      if (!(stream instanceof PDFRawStream)) continue;
      const xml = new TextDecoder("utf-8").decode(decodePDFRawStream(stream).decode());
      if (xml.includes("CrossIndustryInvoice") || xml.includes("Invoice")) return xml;
    }
  } catch {
    // Beschädigte Struktur — dann eben wie ein normales PDF behandeln.
  }
  return null;
}
