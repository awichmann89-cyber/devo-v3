import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ExtractionError, extractInvoiceWithAi, isAiExtractionConfigured } from "./ai";
import { extractEmbeddedXml, parseEInvoiceXml } from "./e-invoice";
import { matchSupplier } from "./supplier-match";
import { isoDateToDate, type ExtractedInvoice, type StoredExtraction } from "./types";

const isXml = (mimeType: string | null, fileName: string | null) =>
  mimeType === "application/xml" ||
  mimeType === "text/xml" ||
  (fileName ?? "").toLowerCase().endsWith(".xml");

const round2 = (n: number) => Math.round(n * 100) / 100;

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

async function readExtraction(file: {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string | null;
}): Promise<{ method: "E_INVOICE" | "AI"; result: ExtractedInvoice } | null> {
  if (isXml(file.mimeType, file.fileName)) {
    const result = parseEInvoiceXml(new TextDecoder("utf-8").decode(file.bytes));
    if (!result) {
      throw new ExtractionError(
        "Das XML ist keine E-Rechnung im Format XRechnung oder ZUGFeRD."
      );
    }
    return { method: "E_INVOICE", result };
  }
  if (file.mimeType === "application/pdf") {
    const xml = await extractEmbeddedXml(file.bytes);
    const result = xml ? parseEInvoiceXml(xml) : null;
    if (result) return { method: "E_INVOICE", result };
  }
  // Ohne KI bleibt der Beleg einfach unausgelesen — kein Fehler.
  if (!isAiExtractionConfigured()) return null;
  return { method: "AI", result: await extractInvoiceWithAi(file) };
}

/**
 * Liest einen abgelegten Beleg aus und füllt die noch leeren Felder der
 * Rechnung vor. Bereits eingetragene Werte bleiben unangetastet; an geprüften
 * Rechnungen ändert die Erkennung nichts mehr.
 *
 * Wirft nicht: Das Ergebnis (auch ein Fehler) steht danach am Eintrag.
 */
export async function runInvoiceExtraction(id: string): Promise<void> {
  const inv = await prisma.incomingInvoice.findUnique({
    where: { id },
    include: { inboundEmail: { select: { fromAddress: true } } },
  });
  if (!inv || !inv.blobUrl || !inv.mimeType) return;

  await prisma.incomingInvoice.update({
    where: { id },
    data: {
      extractionStatus: "PENDING",
      extractionStartedAt: new Date(),
      extractionError: null,
    },
    select: { id: true },
  });

  try {
    const res = await fetch(inv.blobUrl);
    if (!res.ok) throw new ExtractionError("Der Beleg konnte nicht gelesen werden.");
    const bytes = new Uint8Array(await res.arrayBuffer());

    const read = await readExtraction({
      bytes,
      mimeType: inv.mimeType,
      fileName: inv.fileName,
    });
    if (!read) {
      await prisma.incomingInvoice.update({
        where: { id },
        data: { extractionStatus: "NONE", extractionStartedAt: null },
        select: { id: true },
      });
      return;
    }
    const { method, result } = read;

    const match = result.isInvoice
      ? await matchSupplier(result.seller, inv.inboundEmail?.fromAddress ?? null)
      : null;
    const stored: StoredExtraction = { ...result, supplierMatchedBy: match?.reason ?? null };

    const data: Prisma.IncomingInvoiceUncheckedUpdateInput = {
      extractionStatus: "DONE",
      extractionMethod: method,
      extraction: stored as unknown as Prisma.InputJsonValue,
      extractionError: null,
    };

    // Nur ungeprüfte Einträge vorbefüllen, und nur Felder, die noch leer sind.
    if (inv.status === "INBOX" && result.isInvoice) {
      const invoiceDate = inv.invoiceDate ?? isoDateToDate(result.invoiceDate);
      if (!inv.number && result.number) data.number = result.number.trim().slice(0, 100);
      if (!inv.invoiceDate && invoiceDate) data.invoiceDate = invoiceDate;
      if (!inv.servicePeriodStart && isoDateToDate(result.servicePeriodStart)) {
        data.servicePeriodStart = isoDateToDate(result.servicePeriodStart);
      }
      if (!inv.servicePeriodEnd && isoDateToDate(result.servicePeriodEnd)) {
        data.servicePeriodEnd = isoDateToDate(result.servicePeriodEnd);
      }
      if (inv.totalNet === null && result.totalNet !== null) data.totalNet = round2(result.totalNet);
      if (inv.totalVat === null && result.totalVat !== null) data.totalVat = round2(result.totalVat);
      if (inv.totalGross === null && result.totalGross !== null) {
        data.totalGross = round2(result.totalGross);
      }
      if (inv.vatPercent === null && result.vatPercent !== null) data.vatPercent = result.vatPercent;
      if (!inv.reverseCharge && result.reverseCharge) data.reverseCharge = true;
      if (
        inv.skontoPercent === null &&
        result.skontoPercent !== null &&
        result.skontoPercent > 0 &&
        result.skontoPercent < 100
      ) {
        data.skontoPercent = result.skontoPercent;
        if (invoiceDate && result.skontoDays !== null && result.skontoDays >= 0) {
          data.skontoUntil = addDays(invoiceDate, Math.round(result.skontoDays));
        }
      }
      const reference = result.paymentReference?.trim();
      if (!inv.paymentReference && reference && reference !== result.number?.trim()) {
        data.paymentReference = reference.slice(0, 140);
      }

      if (!inv.supplierId && match) data.supplierId = match.id;
      const supplier = inv.supplierId ? null : match;
      if (!inv.costKind && supplier?.defaultCostKind) data.costKind = supplier.defaultCostKind;

      if (!inv.dueDate) {
        const due =
          isoDateToDate(result.dueDate) ??
          (invoiceDate && supplier?.paymentTermDays != null
            ? addDays(invoiceDate, supplier.paymentTermDays)
            : null);
        if (due) data.dueDate = due;
      }
    }

    await prisma.incomingInvoice.update({ where: { id }, data, select: { id: true } });
  } catch (e) {
    if (!(e instanceof ExtractionError)) console.error("Beleg-Erkennung fehlgeschlagen:", e);
    await prisma.incomingInvoice
      .update({
        where: { id },
        data: {
          extractionStatus: "FAILED",
          extractionError:
            e instanceof ExtractionError
              ? e.message
              : "Die Erkennung ist unerwartet fehlgeschlagen.",
        },
        select: { id: true },
      })
      .catch(() => null);
  }

  try {
    revalidatePath("/finances/incoming");
    revalidatePath(`/finances/incoming/${id}`);
  } catch {
    // Außerhalb eines Request-Kontexts nicht möglich — die Ansicht lädt selbst nach.
  }
}
