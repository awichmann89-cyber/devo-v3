import { prisma } from "@/lib/prisma";
import { getSettings, isSmallBusiness, SMALL_BUSINESS_NOTE } from "@/lib/settings";
import { companyFooterFor } from "@/lib/company-footer";
import { buildDocumentPdfFilename } from "@/lib/utils";
import {
  buildSnapshotFromProject,
  isValidSnapshot,
  type DocumentSnapshot,
} from "@/lib/document-snapshot";
import { INVOICE_PDF_INCLUDE } from "@/lib/invoice-pdf";

/**
 * E-Rechnung zu einer Ausgangsrechnung: strukturierte XML-Datei nach
 * EN 16931 in der Syntax UN/CEFACT CII — das Format, das auch XRechnung und
 * ZUGFeRD verwenden. Sie trägt dieselben Beträge wie das PDF und wird
 * zusätzlich zu ihm heruntergeladen bzw. verschickt.
 *
 * Profil: Sind alle Angaben da, die XRechnung über die Norm hinaus verlangt
 * (Ansprechpartner mit Telefon und E-Mail, E-Mail und PLZ/Ort des Kunden),
 * wird die Datei als XRechnung 3.0 ausgewiesen, sonst als EN 16931. Beides ist
 * eine E-Rechnung im Sinne des § 14 UStG.
 *
 * Aufbau der Beträge: Die Positionen stehen mit ihrem Preis vor Rabatt in der
 * Datei; Rabatte und abgezogene Anzahlungsrechnungen folgen als Abschläge auf
 * Belegebene. So ist die Steuerbemessungsgrundlage exakt der Netto-Betrag der
 * Rechnung, auch wenn sich Rabatte auf mehreren Ebenen stapeln.
 */

const XRECHNUNG_ID =
  "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";
const EN16931_ID = "urn:cen.eu:en16931:2017";

export type EInvoiceProfile = "XRECHNUNG" | "EN16931";

export type BuiltInvoiceXml =
  | {
      ok: true;
      xml: string;
      filename: string;
      profile: EInvoiceProfile;
      /** Was für das strengere XRechnung-Profil noch fehlt (rein informativ). */
      hints: string[];
    }
  | { ok: false; missing: string[] };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const amount = (n: number) => round2(n).toFixed(2);
/** Menge bzw. Einzelpreis: bis zu vier Nachkommastellen, ohne Nullen am Ende. */
const decimal4 = (n: number) => {
  const s = (Math.round((n + Number.EPSILON) * 10000) / 10000).toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
};
/** Datum im CII-Format 102 (JJJJMMTT), nach deutscher Zeit. */
const date102 = (d: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d).replace(/-/g, "");

function esc(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Element nur ausgeben, wenn es Inhalt hat. */
function el(name: string, value: string | null | undefined, attrs = ""): string {
  const v = value?.trim();
  return v ? `<${name}${attrs}>${esc(v)}</${name}>` : "";
}

const COUNTRY_BY_NAME: Record<string, string> = {
  deutschland: "DE",
  germany: "DE",
  österreich: "AT",
  oesterreich: "AT",
  austria: "AT",
  schweiz: "CH",
  switzerland: "CH",
  niederlande: "NL",
  netherlands: "NL",
  belgien: "BE",
  luxemburg: "LU",
  frankreich: "FR",
  france: "FR",
  dänemark: "DK",
  daenemark: "DK",
  polen: "PL",
  tschechien: "CZ",
  italien: "IT",
  spanien: "ES",
  schweden: "SE",
  "vereinigtes königreich": "GB",
  großbritannien: "GB",
  "united kingdom": "GB",
};

interface PostalAddress {
  lineOne: string;
  lineTwo: string;
  postcode: string;
  city: string;
  country: string;
}

/**
 * Freitext-Adresse („Straße 1\n12345 Ort\nLand“) in ihre Teile zerlegen.
 * Ohne erkennbares Land gilt Deutschland.
 */
export function parsePostalAddress(...parts: (string | null | undefined)[]): PostalAddress {
  const lines = parts
    .flatMap((p) => (p ?? "").split(/\r?\n|,\s*(?=\d{4,5}\s)/))
    .map((l) => l.trim())
    .filter(Boolean);

  let country = "DE";
  const last = lines[lines.length - 1]?.toLowerCase();
  if (last && COUNTRY_BY_NAME[last]) {
    country = COUNTRY_BY_NAME[last];
    lines.pop();
  }

  let postcode = "";
  let city = "";
  const zipIndex = lines.findLastIndex((l) => /^(?:[A-Z]{1,2}[- ])?\d{4,5}\s+\S/.test(l));
  if (zipIndex >= 0) {
    const m = /^(?:([A-Z]{1,2})[- ])?(\d{4,5})\s+(.+)$/.exec(lines[zipIndex])!;
    if (m[1] === "A") country = "AT";
    else if (m[1] === "CH") country = "CH";
    else if (m[1] && m[1] !== "D") country = m[1].length === 2 ? m[1] : country;
    postcode = m[2];
    city = m[3];
    lines.splice(zipIndex, 1);
  }
  return {
    lineOne: lines[0] ?? "",
    lineTwo: lines.slice(1).join(", "),
    postcode,
    city,
    country,
  };
}

function addressXml(a: PostalAddress): string {
  return (
    "<ram:PostalTradeAddress>" +
    el("ram:PostcodeCode", a.postcode) +
    el("ram:LineOne", a.lineOne) +
    el("ram:LineTwo", a.lineTwo) +
    el("ram:CityName", a.city) +
    `<ram:CountryID>${a.country}</ram:CountryID>` +
    "</ram:PostalTradeAddress>"
  );
}

/** Einheiten der Leistungen → UN/ECE-Rec.-20-Code; unbekannt = Stück. */
function unitCode(unit: string | null | undefined): string {
  const u = (unit ?? "").trim().toLowerCase();
  if (/^(h|std\.?|stunde|stunden)$/.test(u)) return "HUR";
  if (/^(tag|tage|d|tagessatz)$/.test(u)) return "DAY";
  if (/^(km|kilometer)$/.test(u)) return "KMT";
  if (/^(pauschal|pauschale|psch\.?)$/.test(u)) return "LS";
  if (/^(m|meter)$/.test(u)) return "MTR";
  return "C62";
}

interface Line {
  name: string;
  description?: string | null;
  quantity: number;
  unit: string;
  unitPrice: number;
  net: number;
}

/**
 * Eine Position. Lässt sich der Zeilenbetrag nicht als Menge × Einzelpreis
 * (vier Nachkommastellen) darstellen, wird sie als „1 × Betrag“ geschrieben
 * und die Menge wandert in den Text — die Summe geht vor.
 */
function line(
  name: string,
  quantity: number,
  unit: string,
  unitPrice: number,
  description?: string | null
): Line | null {
  const net = round2(quantity * unitPrice);
  if (!(quantity > 0)) return null;
  const price4 = Math.round((unitPrice + Number.EPSILON) * 10000) / 10000;
  if (Math.abs(round2(quantity * price4) - net) < 0.005) {
    return { name, description, quantity, unit, unitPrice: price4, net };
  }
  return {
    name: `${decimal4(quantity)} × ${name}`,
    description,
    quantity: 1,
    unit: "C62",
    unitPrice: net,
    net,
  };
}

function snapshotLines(snapshot: DocumentSnapshot): Line[] {
  const lines: Line[] = [];
  const groups = [...snapshot.groups].sort((a, b) =>
    a.kind === b.kind ? a.sortOrder - b.sortOrder : a.kind === "MATERIAL" ? -1 : 1
  );
  for (const g of groups) {
    const factor = g.factor ?? snapshot.factor;
    const days = g.days ?? snapshot.days;
    const rental =
      snapshot.isSale || g.kind !== "MATERIAL"
        ? null
        : `Mietdauer ${days} ${days === 1 ? "Tag" : "Tage"}, Faktor ${String(factor).replace(".", ",")}`;
    const mult = g.kind === "MATERIAL" ? factor : 1;

    for (const r of [...g.materialRows].sort((a, b) => a.sortOrder - b.sortOrder)) {
      const detail = [r.manufacturer, r.model].filter(Boolean).join(" ");
      const l = line(
        r.name,
        r.quantity,
        "C62",
        r.dailyRate * mult,
        [detail, r.description, rental].filter(Boolean).join(" · ") || null
      );
      if (l) lines.push(l);
    }
    for (const r of [...g.adHocRows].sort((a, b) => a.sortOrder - b.sortOrder)) {
      const l = line(
        r.name,
        r.quantity,
        "C62",
        r.unitPrice * mult,
        [r.description, rental].filter(Boolean).join(" · ") || null
      );
      if (l) lines.push(l);
    }
    for (const r of [...g.serviceRows].sort((a, b) => a.sortOrder - b.sortOrder)) {
      const l = line(r.name, r.quantity, unitCode(r.unit), r.price, null);
      if (l) lines.push(l);
    }
  }
  return lines;
}

/**
 * Baut die E-Rechnung. `ok: false` nennt die Angaben, ohne die keine gültige
 * Datei entsteht — Aufrufer zeigen sie dem Nutzer, statt eine ungültige
 * Rechnung auszugeben.
 */
export async function buildInvoiceXml(invoiceId: string): Promise<BuiltInvoiceXml | null> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: INVOICE_PDF_INCLUDE,
  });
  if (!invoice) return null;
  if (invoice.kind !== "INVOICE") {
    return { ok: false, missing: ["Mahnungen sind keine Rechnungen — dafür gibt es keine E-Rechnung"] };
  }

  const settings = await getSettings();
  const project = invoice.project;
  const snapshot: DocumentSnapshot = isValidSnapshot(invoice.snapshot)
    ? invoice.snapshot
    : buildSnapshotFromProject(project, {
        vatPercent: settings.vatPercent,
        companyName: settings.companyName,
        companyStreet: settings.companyStreet,
        companyZipCity: settings.companyZipCity,
        dayFactorMap: settings.dayFactorMap,
        quoteIntroText: null,
        quoteOutroText: null,
        pdfAccentColor: settings.pdfAccentColor,
        companyFooter: companyFooterFor(settings, "invoice"),
      });

  // ---------- Verkäufer ----------
  const sellerName = (snapshot.settings.companyName || settings.companyName).trim();
  const seller = parsePostalAddress(
    snapshot.settings.companyStreet || settings.companyStreet,
    snapshot.settings.companyZipCity || settings.companyZipCity
  );
  const vatId = settings.companyVatId.replace(/\s+/g, "").toUpperCase();
  const taxNumber = settings.companyTaxNumber.trim();
  const iban = settings.bankIban.replace(/\s+/g, "").toUpperCase();
  const sellerEmail = settings.companyEmail.trim();
  const sellerPhone = settings.companyPhone.trim();
  const contactName = settings.companyManagement.trim() || sellerName;

  // ---------- Käufer ----------
  const customer = project.customer;
  const buyerName = (snapshot.customer?.name ?? customer?.name ?? "").trim();
  const buyer = parsePostalAddress(snapshot.customer?.address ?? customer?.address);
  const buyerEmail = customer?.email?.trim() ?? "";
  const buyerVatId = customer?.vatId?.replace(/\s+/g, "").toUpperCase() ?? "";
  const buyerReference = customer?.buyerReference?.trim() ?? "";

  const missing: string[] = [];
  if (!sellerName) missing.push("Firmenname (Einstellungen → Firmendaten)");
  if (!seller.lineOne || !seller.postcode || !seller.city) {
    missing.push("Straße, PLZ und Ort der eigenen Firma (Einstellungen → Firmendaten)");
  }
  if (!vatId && !taxNumber) {
    missing.push("USt-IdNr. oder Steuernummer (Einstellungen → Firmendaten)");
  }
  if (!iban) missing.push("IBAN der eigenen Bankverbindung (Einstellungen → Firmendaten)");
  if (!buyerName) missing.push("Kunde am Projekt");

  // ---------- Beträge ----------
  const totalNet = Number(invoice.totalNet);
  const vatPercent = Number(invoice.vatPercent);
  const smallBusiness = isSmallBusiness(vatPercent);
  const vatAmount = smallBusiness ? 0 : round2((totalNet * vatPercent) / 100);
  const totalGross = round2(totalNet + vatAmount);
  if (invoice.totalGross !== null && Math.abs(Number(invoice.totalGross) - totalGross) >= 0.01) {
    missing.push(
      "Brutto-Betrag der Rechnung passt nicht zu Netto und Steuersatz — die E-Rechnung ließe sich nicht widerspruchsfrei erzeugen"
    );
  }
  if (!(totalNet > 0)) missing.push("Rechnungsbetrag über 0 €");

  const prepaymentPercent =
    invoice.prepaymentPercent !== null ? Number(invoice.prepaymentPercent) : null;
  const deductions = Array.isArray(invoice.deductions)
    ? (invoice.deductions as unknown as { number: string; netAmount: number }[])
    : [];

  let lines: Line[];
  const allowances: { reason: string; amount: number }[] = [];
  const charges: { reason: string; amount: number }[] = [];

  if (prepaymentPercent !== null) {
    // Anzahlungsrechnung: ein Anteil am Gesamtauftrag, keine Einzelpositionen.
    lines = [
      {
        name: `Anzahlung ${String(prepaymentPercent).replace(".", ",")} % — ${snapshot.project.name}`,
        quantity: 1,
        unit: "C62",
        unitPrice: totalNet,
        net: totalNet,
      },
    ];
  } else {
    lines = snapshotLines(snapshot);
    const lineTotal = round2(lines.reduce((s, l) => s + l.net, 0));
    const deducted = round2(deductions.reduce((s, d) => s + Number(d.netAmount || 0), 0));
    // Netto des gesamten Auftrags, bevor Anzahlungen abgehen.
    const orderNet = round2(totalNet + deducted);
    const discount = round2(lineTotal - orderNet);
    if (discount >= 0.01) allowances.push({ reason: "Rabatt", amount: discount });
    else if (discount <= -0.01) charges.push({ reason: "Rundungsausgleich", amount: -discount });
    for (const d of deductions) {
      const net = round2(Number(d.netAmount || 0));
      if (net > 0) {
        allowances.push({ reason: `Abzüglich Anzahlungsrechnung ${d.number}`, amount: net });
      }
    }
    if (lines.length === 0) missing.push("Mindestens eine Position mit Preis");
  }

  if (missing.length > 0) return { ok: false, missing };

  // ---------- Profil ----------
  const hints: string[] = [];
  if (!sellerPhone) hints.push("Telefonnummer der Firma");
  if (!sellerEmail) hints.push("E-Mail-Adresse der Firma");
  if (!buyerEmail) hints.push("E-Mail-Adresse des Kunden");
  if (!buyer.postcode || !buyer.city) hints.push("PLZ und Ort des Kunden");
  const profile: EInvoiceProfile = hints.length === 0 ? "XRECHNUNG" : "EN16931";

  const lineTotal = round2(lines.reduce((s, l) => s + l.net, 0));
  const allowanceTotal = round2(allowances.reduce((s, a) => s + a.amount, 0));
  const chargeTotal = round2(charges.reduce((s, c) => s + c.amount, 0));
  const category = smallBusiness ? "E" : "S";
  const rate = smallBusiness ? "0" : decimal4(vatPercent);
  const taxCategory =
    `<ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${category}</ram:CategoryCode>` +
    `<ram:RateApplicablePercent>${rate}</ram:RateApplicablePercent>`;

  // Leistungszeitraum: die Berechnungszeiträume des Projekts, sonst der Tag der Rechnung.
  const periods = snapshot.project.billingPeriods.map((p) => ({
    start: new Date(p.start),
    end: new Date(p.end),
  }));
  const periodStart = periods.length
    ? new Date(Math.min(...periods.map((p) => p.start.getTime())))
    : null;
  const periodEnd = periods.length
    ? new Date(Math.max(...periods.map((p) => p.end.getTime())))
    : null;
  const deliveryDate = periodEnd ?? invoice.date;

  const dateEl = (d: Date) =>
    `<udt:DateTimeString format="102">${date102(d)}</udt:DateTimeString>`;

  const noteParts = [
    `Projekt: ${snapshot.project.name}`,
    invoice.isPrepayment ? "Zahlung per Vorkasse." : null,
    smallBusiness ? SMALL_BUSINESS_NOTE : null,
  ].filter(Boolean) as string[];

  const linesXml = lines
    .map(
      (l, i) =>
        "<ram:IncludedSupplyChainTradeLineItem>" +
        `<ram:AssociatedDocumentLineDocument><ram:LineID>${i + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>` +
        "<ram:SpecifiedTradeProduct>" +
        el("ram:Name", l.name.slice(0, 250)) +
        el("ram:Description", l.description?.slice(0, 1000)) +
        "</ram:SpecifiedTradeProduct>" +
        "<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice>" +
        `<ram:ChargeAmount>${decimal4(l.unitPrice)}</ram:ChargeAmount>` +
        "</ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>" +
        "<ram:SpecifiedLineTradeDelivery>" +
        `<ram:BilledQuantity unitCode="${l.unit}">${decimal4(l.quantity)}</ram:BilledQuantity>` +
        "</ram:SpecifiedLineTradeDelivery>" +
        "<ram:SpecifiedLineTradeSettlement>" +
        `<ram:ApplicableTradeTax>${taxCategory}</ram:ApplicableTradeTax>` +
        "<ram:SpecifiedTradeSettlementLineMonetarySummation>" +
        `<ram:LineTotalAmount>${amount(l.net)}</ram:LineTotalAmount>` +
        "</ram:SpecifiedTradeSettlementLineMonetarySummation>" +
        "</ram:SpecifiedLineTradeSettlement>" +
        "</ram:IncludedSupplyChainTradeLineItem>"
    )
    .join("");

  const allowanceChargeXml = (indicator: boolean, items: { reason: string; amount: number }[]) =>
    items
      .map(
        (a) =>
          "<ram:SpecifiedTradeAllowanceCharge>" +
          `<ram:ChargeIndicator><udt:Indicator>${indicator}</udt:Indicator></ram:ChargeIndicator>` +
          `<ram:ActualAmount>${amount(a.amount)}</ram:ActualAmount>` +
          el("ram:Reason", a.reason) +
          `<ram:CategoryTradeTax>${taxCategory}</ram:CategoryTradeTax>` +
          "</ram:SpecifiedTradeAllowanceCharge>"
      )
      .join("");

  const sellerContact =
    profile === "XRECHNUNG"
      ? "<ram:DefinedTradeContact>" +
        el("ram:PersonName", contactName) +
        `<ram:TelephoneUniversalCommunication>${el("ram:CompleteNumber", sellerPhone)}</ram:TelephoneUniversalCommunication>` +
        `<ram:EmailURIUniversalCommunication>${el("ram:URIID", sellerEmail)}</ram:EmailURIUniversalCommunication>` +
        "</ram:DefinedTradeContact>"
      : "";
  const uri = (email: string) =>
    email
      ? `<ram:URIUniversalCommunication>${el("ram:URIID", email, ' schemeID="EM"')}</ram:URIUniversalCommunication>`
      : "";

  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"' +
    ' xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"' +
    ' xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"' +
    ' xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">' +
    // ----- Kontext -----
    "<rsm:ExchangedDocumentContext>" +
    (profile === "XRECHNUNG"
      ? "<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>"
      : "") +
    `<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${profile === "XRECHNUNG" ? XRECHNUNG_ID : EN16931_ID}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>` +
    "</rsm:ExchangedDocumentContext>" +
    // ----- Kopf -----
    "<rsm:ExchangedDocument>" +
    el("ram:ID", invoice.number) +
    "<ram:TypeCode>380</ram:TypeCode>" +
    `<ram:IssueDateTime>${dateEl(invoice.date)}</ram:IssueDateTime>` +
    noteParts.map((n) => `<ram:IncludedNote>${el("ram:Content", n)}</ram:IncludedNote>`).join("") +
    "</rsm:ExchangedDocument>" +
    "<rsm:SupplyChainTradeTransaction>" +
    linesXml +
    // ----- Parteien -----
    "<ram:ApplicableHeaderTradeAgreement>" +
    el("ram:BuyerReference", buyerReference || (profile === "XRECHNUNG" ? invoice.number : "")) +
    "<ram:SellerTradeParty>" +
    el("ram:Name", sellerName) +
    sellerContact +
    addressXml(seller) +
    uri(sellerEmail) +
    (vatId
      ? `<ram:SpecifiedTaxRegistration>${el("ram:ID", vatId, ' schemeID="VA"')}</ram:SpecifiedTaxRegistration>`
      : "") +
    (taxNumber
      ? `<ram:SpecifiedTaxRegistration>${el("ram:ID", taxNumber, ' schemeID="FC"')}</ram:SpecifiedTaxRegistration>`
      : "") +
    "</ram:SellerTradeParty>" +
    "<ram:BuyerTradeParty>" +
    el("ram:Name", buyerName) +
    addressXml(buyer) +
    uri(buyerEmail) +
    (buyerVatId
      ? `<ram:SpecifiedTaxRegistration>${el("ram:ID", buyerVatId, ' schemeID="VA"')}</ram:SpecifiedTaxRegistration>`
      : "") +
    "</ram:BuyerTradeParty>" +
    "</ram:ApplicableHeaderTradeAgreement>" +
    // ----- Lieferung -----
    "<ram:ApplicableHeaderTradeDelivery>" +
    `<ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${dateEl(deliveryDate)}</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent>` +
    "</ram:ApplicableHeaderTradeDelivery>" +
    // ----- Zahlung und Summen -----
    "<ram:ApplicableHeaderTradeSettlement>" +
    el("ram:PaymentReference", invoice.number) +
    "<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>" +
    "<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode>" +
    "<ram:PayeePartyCreditorFinancialAccount>" +
    el("ram:IBANID", iban) +
    el("ram:AccountName", settings.bankAccountHolder.trim() || sellerName) +
    "</ram:PayeePartyCreditorFinancialAccount>" +
    (settings.bankBic.trim()
      ? `<ram:PayeeSpecifiedCreditorFinancialInstitution>${el("ram:BICID", settings.bankBic.replace(/\s+/g, "").toUpperCase())}</ram:PayeeSpecifiedCreditorFinancialInstitution>`
      : "") +
    "</ram:SpecifiedTradeSettlementPaymentMeans>" +
    "<ram:ApplicableTradeTax>" +
    `<ram:CalculatedAmount>${amount(vatAmount)}</ram:CalculatedAmount>` +
    "<ram:TypeCode>VAT</ram:TypeCode>" +
    (smallBusiness ? el("ram:ExemptionReason", SMALL_BUSINESS_NOTE) : "") +
    `<ram:BasisAmount>${amount(totalNet)}</ram:BasisAmount>` +
    `<ram:CategoryCode>${category}</ram:CategoryCode>` +
    `<ram:RateApplicablePercent>${rate}</ram:RateApplicablePercent>` +
    "</ram:ApplicableTradeTax>" +
    (periodStart && periodEnd
      ? `<ram:BillingSpecifiedPeriod><ram:StartDateTime>${dateEl(periodStart)}</ram:StartDateTime><ram:EndDateTime>${dateEl(periodEnd)}</ram:EndDateTime></ram:BillingSpecifiedPeriod>`
      : "") +
    allowanceChargeXml(false, allowances) +
    allowanceChargeXml(true, charges) +
    "<ram:SpecifiedTradePaymentTerms>" +
    el(
      "ram:Description",
      invoice.isPrepayment
        ? "Zahlbar per Vorkasse"
        : `Zahlbar bis ${invoice.dueDate.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" })} ohne Abzug`
    ) +
    `<ram:DueDateDateTime>${dateEl(invoice.dueDate)}</ram:DueDateDateTime>` +
    "</ram:SpecifiedTradePaymentTerms>" +
    "<ram:SpecifiedTradeSettlementHeaderMonetarySummation>" +
    `<ram:LineTotalAmount>${amount(lineTotal)}</ram:LineTotalAmount>` +
    `<ram:ChargeTotalAmount>${amount(chargeTotal)}</ram:ChargeTotalAmount>` +
    `<ram:AllowanceTotalAmount>${amount(allowanceTotal)}</ram:AllowanceTotalAmount>` +
    `<ram:TaxBasisTotalAmount>${amount(totalNet)}</ram:TaxBasisTotalAmount>` +
    `<ram:TaxTotalAmount currencyID="EUR">${amount(vatAmount)}</ram:TaxTotalAmount>` +
    `<ram:GrandTotalAmount>${amount(totalGross)}</ram:GrandTotalAmount>` +
    `<ram:DuePayableAmount>${amount(totalGross)}</ram:DuePayableAmount>` +
    "</ram:SpecifiedTradeSettlementHeaderMonetarySummation>" +
    "</ram:ApplicableHeaderTradeSettlement>" +
    "</rsm:SupplyChainTradeTransaction>" +
    "</rsm:CrossIndustryInvoice>\n";

  // Rechnerische Gegenprobe — eine Datei, deren Summen nicht aufgehen, fiele
  // beim Empfänger durch die Prüfung.
  if (Math.abs(round2(lineTotal - allowanceTotal + chargeTotal) - totalNet) >= 0.01) {
    return {
      ok: false,
      missing: ["Positionen und Rabatte ergeben nicht den Netto-Betrag der Rechnung"],
    };
  }

  const filename = buildDocumentPdfFilename(
    "E-Rechnung",
    invoice.number,
    buyerName,
    snapshot.project.name
  ).replace(/\.pdf$/, ".xml");

  return { ok: true, xml, filename, profile, hints };
}
