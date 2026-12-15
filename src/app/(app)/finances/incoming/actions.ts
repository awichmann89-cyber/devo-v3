"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { Prisma } from "@prisma/client";
import { del, head } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { safeBlobName } from "@/lib/project-files";
import { createIncomingInvoice } from "@/lib/incoming-invoice-store";
import { runInvoiceExtraction } from "@/lib/invoice-extraction/run";
import { EXTRACTION_STALE_MS, parseStoredExtraction } from "@/lib/invoice-extraction/types";
import { isAiExtractionConfigured } from "@/lib/invoice-extraction/ai";
import { isValidIban, normalizeIban } from "@/lib/giro-code";
import {
  INCOMING_INVOICE_BLOB_PREFIX,
  MAX_INVOICE_UPLOAD_BYTES,
  isAllowedInvoiceType,
} from "@/lib/incoming-invoices";
import {
  costAllocationsSchema,
  incomingInvoicePaymentSchema,
  incomingInvoiceSchema,
} from "@/lib/validators";
import { UserError, guard } from "@/lib/action-result";

const MAX_MB = Math.round(MAX_INVOICE_UPLOAD_BYTES / 1024 / 1024);

function revalidate(id?: string) {
  revalidatePath("/finances/incoming");
  revalidatePath("/finances/incoming/pay");
  if (id) revalidatePath(`/finances/incoming/${id}`);
  revalidatePath("/suppliers");
}

// ---------- Upload ----------

/**
 * Schritt 1: signiertes Token für den Direkt-Upload des Browsers in den
 * Blob-Store (gleiches Verfahren wie bei Projekt-Dateien — Vercel begrenzt
 * den Body einer Function auf 4,5 MB).
 */
export async function createIncomingInvoiceUploadToken(file: {
  name: string;
  size: number;
  contentType: string;
}) {
  return guard(async () => {
    await requireRole(CAN_WRITE);

    if (!Number.isFinite(file.size) || file.size <= 0) throw new UserError("Datei ist leer");
    if (file.size > MAX_INVOICE_UPLOAD_BYTES) {
      throw new UserError(`Datei ist größer als ${MAX_MB} MB`);
    }
    if (!isAllowedInvoiceType(file.contentType)) {
      throw new UserError("Nur PDF, Bild (JPG/PNG/WebP) oder E-Rechnungs-XML möglich.");
    }

    const pathname = `${INCOMING_INVOICE_BLOB_PREFIX}${safeBlobName(file.name)}`;
    const clientToken = await generateClientTokenFromReadWriteToken({
      pathname,
      addRandomSuffix: true,
      maximumSizeInBytes: MAX_INVOICE_UPLOAD_BYTES,
      allowedContentTypes: [file.contentType],
      validUntil: Date.now() + 30 * 60 * 1000,
    });
    return { clientToken, pathname, contentType: file.contentType };
  });
}

/**
 * Schritt 2: den hochgeladenen Beleg als „Zu prüfen"-Eintrag verbuchen.
 *
 * Größe und Typ kommen per `head()` aus dem Store, nicht vom Client. Der
 * Inhalt wird einmal gelesen, um die SHA-256-Prüfsumme zu bilden: Sie erkennt
 * denselben Beleg beim zweiten Upload (Dubletten-Schutz) und dient später im
 * Export als Nachweis, dass das Original unverändert ist.
 */
export async function registerIncomingInvoiceUpload(blob: {
  url: string;
  pathname: string;
  name: string;
}) {
  return guard(async () => {
    const session = await requireRole(CAN_WRITE);

    if (!blob.pathname.startsWith(INCOMING_INVOICE_BLOB_PREFIX)) {
      throw new UserError("Upload gehört nicht zu den Eingangsrechnungen");
    }
    let meta;
    try {
      meta = await head(blob.url);
    } catch {
      throw new UserError("Upload im Speicher nicht gefunden");
    }
    if (meta.pathname !== blob.pathname) {
      throw new UserError("Upload gehört nicht zu den Eingangsrechnungen");
    }
    if (meta.size > MAX_INVOICE_UPLOAD_BYTES) {
      await del(meta.url).catch(() => null);
      throw new UserError(`Datei ist größer als ${MAX_MB} MB`);
    }

    const res = await fetch(meta.url);
    if (!res.ok) throw new UserError("Beleg konnte nicht gelesen werden");
    const sha256 = createHash("sha256")
      .update(Buffer.from(await res.arrayBuffer()))
      .digest("hex");

    const duplicate = await prisma.incomingInvoice.findFirst({
      where: { sha256, status: { not: "REJECTED" } },
      select: { docNumber: true },
    });
    if (duplicate) {
      await del(meta.url).catch(() => null);
      throw new UserError(
        `Dieser Beleg wurde bereits hochgeladen (${duplicate.docNumber}).`
      );
    }

    const fileName =
      blob.name.trim().slice(0, 255) || meta.pathname.split("/").pop() || "Beleg";

    const created = await createIncomingInvoice({
      source: "UPLOAD",
      status: "INBOX",
      fileName,
      mimeType: meta.contentType || "application/octet-stream",
      sizeBytes: meta.size,
      blobUrl: meta.url,
      blobPathname: meta.pathname,
      sha256,
      // Die Erkennung läuft nach der Antwort weiter; die Prüfansicht zeigt den
      // Stand und lädt nach, sobald die Felder gefüllt sind.
      extractionStatus: "PENDING",
      extractionStartedAt: new Date(),
      createdById: session.user.id,
    });
    after(() => runInvoiceExtraction(created.id));
    revalidate();
    return created;
  });
}

/** Räumt einen Blob auf, dessen DB-Eintrag nicht zustande kam. */
export async function discardOrphanedInvoiceUpload(url: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    // Nur eigene Uploads dieses Bereichs und nur solche ohne DB-Eintrag —
    // sonst ließe sich über die Action ein verbuchter Beleg löschen.
    let meta;
    try {
      meta = await head(url);
    } catch {
      return;
    }
    if (!meta.pathname.startsWith(INCOMING_INVOICE_BLOB_PREFIX)) return;
    const used = await prisma.incomingInvoice.count({
      where: { blobPathname: meta.pathname },
    });
    if (used > 0) return;
    await del(meta.url).catch(() => null);
  });
}

// ---------- Erkennung ----------

/**
 * Startet die Erkennung erneut — etwa nach einem Fehler. Füllt nur Felder,
 * die noch leer sind.
 */
export async function rerunInvoiceExtraction(
  id: string
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const inv = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: { blobUrl: true, extractionStatus: true, extractionStartedAt: true },
    });
    if (!inv) throw new UserError("Rechnung nicht gefunden");
    if (!inv.blobUrl) throw new UserError("Zu diesem Eintrag gibt es keinen Beleg");
    const running =
      inv.extractionStatus === "PENDING" &&
      inv.extractionStartedAt !== null &&
      Date.now() - inv.extractionStartedAt.getTime() < EXTRACTION_STALE_MS;
    if (running) throw new UserError("Die Erkennung läuft bereits");

    await runInvoiceExtraction(id);
    revalidate(id);
    const after = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: { extractionStatus: true, extractionError: true },
    });
    if (after?.extractionStatus === "DONE") return { status: "DONE", error: null };
    if (after?.extractionStatus === "FAILED") {
      return { status: "FAILED", error: after.extractionError };
    }
    return {
      status: "NONE",
      error: isAiExtractionConfigured()
        ? null
        : "Der Beleg ist keine E-Rechnung, und die KI-Erkennung ist nicht eingerichtet.",
    };
  });
}

/**
 * Legt aus den erkannten Rechnungssteller-Daten einen Lieferanten an und
 * trägt ihn an der Rechnung ein.
 */
export async function createSupplierFromExtraction(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const inv = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: { status: true, supplierId: true, extraction: true, costKind: true },
    });
    if (!inv) throw new UserError("Rechnung nicht gefunden");
    if (inv.supplierId) throw new UserError("Die Rechnung hat bereits einen Lieferanten");
    const seller = parseStoredExtraction(inv.extraction)?.seller;
    const name = seller?.name?.trim().slice(0, 200);
    if (!seller || !name) throw new UserError("Auf dem Beleg wurde kein Lieferant erkannt");

    const iban = normalizeIban(seller.iban);
    const address = [seller.street, [seller.zip, seller.city].filter(Boolean).join(" ")]
      .filter(Boolean)
      .join("\n");
    const country = seller.country?.trim().toUpperCase();

    let supplier;
    try {
      supplier = await prisma.supplier.create({
        data: {
          name,
          contactPerson: seller.contactPerson?.trim().slice(0, 200) || null,
          email: seller.email?.trim().slice(0, 200) || null,
          phone: seller.phone?.trim().slice(0, 100) || null,
          address: address.slice(0, 500) || null,
          // Eine falsch gelesene IBAN lieber weglassen als falsch überweisen.
          iban: iban && isValidIban(iban) ? iban : null,
          bic: seller.bic?.replace(/\s+/g, "").toUpperCase().slice(0, 11) || null,
          vatId: seller.vatId?.replace(/\s+/g, "").toUpperCase().slice(0, 30) || null,
          country: country && /^[A-Z]{2}$/.test(country) ? country : "DE",
        },
        select: { id: true, name: true },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new UserError(
          `Einen Lieferanten „${name}“ gibt es schon — bitte oben im Formular auswählen.`
        );
      }
      throw e;
    }
    await prisma.incomingInvoice.update({
      where: { id },
      data: { supplierId: supplier.id },
      select: { id: true },
    });
    revalidate(id);
    return { id: supplier.id, name: supplier.name };
  });
}

/** Blendet eine Postfach-Mail ohne Beleg aus der Hinweisliste aus. */
export async function dismissInboundEmail(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.inboundEmail.update({
      where: { id },
      data: { dismissedAt: new Date() },
      select: { id: true },
    });
    revalidate();
  });
}

/**
 * Entfernt einen Schlagwort-Hinweis wieder — z.B. wenn „bereits bezahlt“ in
 * der Mail in anderem Zusammenhang stand. Der Hinweis hängt an der Mail und
 * verschwindet damit bei allen Belegen aus ihr.
 */
export async function removeMailHint(invoiceId: string, hint: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const inv = await prisma.incomingInvoice.findUnique({
      where: { id: invoiceId },
      select: { inboundEmail: { select: { id: true, keywordHits: true } } },
    });
    if (!inv?.inboundEmail) throw new UserError("Der Beleg stammt nicht aus einer E-Mail");
    await prisma.inboundEmail.update({
      where: { id: inv.inboundEmail.id },
      data: { keywordHits: inv.inboundEmail.keywordHits.filter((h) => h !== hint) },
      select: { id: true },
    });
    revalidate(invoiceId);
  });
}

// ---------- Stammfelder ----------

const round2 = (n: number) => Math.round(n * 100) / 100;

function normalize(input: unknown) {
  const d = incomingInvoiceSchema.parse(input);
  return {
    supplierId: d.supplierId || null,
    number: d.number?.trim() || null,
    costKind: d.costKind ?? null,
    invoiceDate: d.invoiceDate ?? null,
    dueDate: d.dueDate ?? null,
    servicePeriodStart: d.servicePeriodStart ?? null,
    servicePeriodEnd: d.servicePeriodEnd ?? null,
    totalNet: d.totalNet != null ? round2(d.totalNet) : null,
    totalVat: d.totalVat != null ? round2(d.totalVat) : null,
    totalGross: d.totalGross != null ? round2(d.totalGross) : null,
    vatPercent: d.vatPercent ?? null,
    reverseCharge: d.reverseCharge,
    skontoPercent: d.skontoPercent || null,
    skontoUntil: d.skontoPercent ? (d.skontoUntil ?? null) : null,
    paymentReference: d.paymentReference?.trim() || null,
    notes: d.notes?.trim() || null,
  };
}

/**
 * Ändert sich die Fälligkeit, darf der Fristen-Cron erneut erinnern — sonst
 * bliebe eine verschobene Rechnung für immer stumm.
 */
async function dueReminderReset(
  id: string,
  dueDate: Date | null
): Promise<{ dueNotifiedAt?: null }> {
  const current = await prisma.incomingInvoice.findUnique({
    where: { id },
    select: { dueDate: true },
  });
  if (!current) throw new UserError("Rechnung nicht gefunden");
  const same = (current.dueDate?.getTime() ?? null) === (dueDate?.getTime() ?? null);
  return same ? {} : { dueNotifiedAt: null };
}

/**
 * Steckt die Rechnung in einer abgegebenen Umsatzsteuer-Voranmeldung, dürfen
 * sich die Angaben, aus denen die Vorsteuer stammt, nicht mehr ändern.
 */
async function assertVatFieldsUnchanged(id: string, data: ReturnType<typeof normalize>) {
  const current = await prisma.incomingInvoice.findUnique({
    where: { id },
    select: {
      invoiceDate: true,
      totalNet: true,
      totalVat: true,
      totalGross: true,
      reverseCharge: true,
      vatReturn: { select: { periodKey: true } },
    },
  });
  if (!current?.vatReturn) return;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const changed =
    (current.invoiceDate?.getTime() ?? null) !== (data.invoiceDate?.getTime() ?? null) ||
    num(current.totalNet) !== data.totalNet ||
    num(current.totalVat) !== data.totalVat ||
    num(current.totalGross) !== data.totalGross ||
    current.reverseCharge !== data.reverseCharge;
  if (changed) {
    throw new UserError(
      `Die Rechnung steckt in der abgegebenen Umsatzsteuer-Voranmeldung ${current.vatReturn.periodKey} — Datum und Beträge lassen sich erst ändern, wenn dort die Abgabe zurückgenommen ist.`
    );
  }
}

/** Rechnung ohne Datei von Hand erfassen (z.B. Papierbeleg, Abo-Abbuchung). */
export async function createManualIncomingInvoice(
  input: unknown
) {
  return guard(async () => {
    const session = await requireRole(CAN_WRITE);
    const data = normalize(input);
    const created = await createIncomingInvoice({
      ...data,
      source: "MANUAL",
      status: "INBOX",
      createdById: session.user.id,
    });
    revalidate();
    return created;
  });
}

export async function updateIncomingInvoice(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = normalize(input);
    await assertVatFieldsUnchanged(id, data);
    const reset = await dueReminderReset(id, data.dueDate);
    await prisma.incomingInvoice.update({
      where: { id },
      data: { ...data, ...reset },
      select: { id: true },
    });
    revalidate(id);
  });
}

/**
 * Speichert die Felder und gibt die Rechnung zur Zahlung frei. Erst hier
 * werden die Pflichtangaben erzwungen — vorher darf ein „Zu prüfen"-Eintrag
 * lückenhaft sein.
 */
export async function approveIncomingInvoice(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = normalize(input);

    const missing: string[] = [];
    if (!data.supplierId) missing.push("Lieferant");
    if (!data.number) missing.push("Rechnungsnummer");
    if (!data.costKind) missing.push("Kostenart");
    if (!data.invoiceDate) missing.push("Rechnungsdatum");
    if (!data.dueDate) missing.push("Fälligkeit");
    if (!(data.totalGross != null && data.totalGross > 0)) missing.push("Brutto-Betrag");
    if (missing.length > 0) {
      throw new UserError(`Für die Freigabe fehlt noch: ${missing.join(", ")}.`);
    }

    // Gleicher Lieferant + gleiche Rechnungsnummer = dieselbe Rechnung, auch
    // wenn die Datei eine andere ist (z.B. Scan statt Original-PDF).
    const duplicate = await prisma.incomingInvoice.findFirst({
      where: {
        id: { not: id },
        supplierId: data.supplierId,
        number: data.number,
        status: { not: "REJECTED" },
      },
      select: { docNumber: true },
    });
    if (duplicate) {
      throw new UserError(
        `Diese Rechnungsnummer ist für den Lieferanten schon erfasst (${duplicate.docNumber}).`
      );
    }

    await assertVatFieldsUnchanged(id, data);
    const reset = await dueReminderReset(id, data.dueDate);
    await prisma.incomingInvoice.update({
      where: { id },
      data: { ...data, ...reset, status: "APPROVED" },
      select: { id: true },
    });
    revalidate(id);
  });
}

/** Ablehnen (Dublette, falscher Empfänger, …) bzw. zurück in „Zu prüfen". */
export async function setIncomingInvoiceRejected(id: string, rejected: boolean) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const inv = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: { paidAt: true, vatReturn: { select: { periodKey: true } } },
    });
    if (!inv) throw new UserError("Rechnung nicht gefunden");
    if (inv.vatReturn) {
      throw new UserError(
        `Die Rechnung steckt in der abgegebenen Umsatzsteuer-Voranmeldung ${inv.vatReturn.periodKey} — erst dort die Abgabe zurücknehmen.`
      );
    }
    if (rejected && inv.paidAt) {
      throw new UserError("Eine bezahlte Rechnung kann nicht abgelehnt werden.");
    }
    await prisma.incomingInvoice.update({
      where: { id },
      data: { status: rejected ? "REJECTED" : "INBOX" },
      select: { id: true },
    });
    revalidate(id);
  });
}

// ---------- Zahlung ----------

export async function markIncomingInvoicePaid(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const d = incomingInvoicePaymentSchema.parse(input);
    const inv = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!inv) throw new UserError("Rechnung nicht gefunden");
    if (inv.status !== "APPROVED") {
      throw new UserError("Nur geprüfte Rechnungen können als bezahlt markiert werden.");
    }
    await prisma.incomingInvoice.update({
      where: { id },
      data: {
        paidAt: d.paidAt,
        paidAmount: round2(d.paidAmount),
        paymentAccountId: d.paymentAccountId,
        paymentMethodId: d.paymentMethodId,
      },
      select: { id: true },
    });
    revalidate(id);
  });
}

export async function unmarkIncomingInvoicePaid(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.incomingInvoice.update({
      where: { id },
      data: {
        paidAt: null,
        paidAmount: null,
        paymentAccountId: null,
        paymentMethodId: null,
      },
      select: { id: true },
    });
    revalidate(id);
  });
}

// ---------- Zuordnung ----------

/**
 * Ersetzt die Aufteilung einer Rechnung auf Projekte bzw. Gemeinkosten.
 * Die Summe darf den Nettobetrag nicht übersteigen; ein Rest bleibt als
 * „nicht zugeordnet" stehen.
 */
export async function saveCostAllocations(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const rows = costAllocationsSchema.parse(input);

    const inv = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: {
        status: true,
        totalNet: true,
        allocations: { select: { projectId: true } },
      },
    });
    if (!inv) throw new UserError("Rechnung nicht gefunden");
    if (inv.status === "REJECTED") {
      throw new UserError("Abgelehnte Rechnungen lassen sich nicht zuordnen");
    }
    if (rows.length > 0 && inv.totalNet === null) {
      throw new UserError("Erst den Netto-Betrag der Rechnung speichern");
    }
    const total = Number(inv.totalNet ?? 0);
    const sum = rows.reduce((s, r) => s + r.amountNet, 0);
    if (rows.length > 0 && Math.abs(sum) - Math.abs(total) >= 0.01) {
      throw new UserError("Die Zuordnung übersteigt den Netto-Betrag der Rechnung");
    }
    if (rows.some((r) => r.projectId && r.costKind === "OVERHEAD")) {
      throw new UserError("Gemeinkosten gehören zu keinem Projekt");
    }

    // Eine gewählte Ausgangsrechnung muss zum Projekt der Zeile gehören.
    const invoiceIds = [...new Set(rows.flatMap((r) => (r.invoiceId ? [r.invoiceId] : [])))];
    if (invoiceIds.length > 0) {
      const invoices = await prisma.invoice.findMany({
        where: { id: { in: invoiceIds } },
        select: { id: true, projectId: true },
      });
      const projectOf = new Map(invoices.map((i) => [i.id, i.projectId]));
      if (rows.some((r) => r.invoiceId && projectOf.get(r.invoiceId) !== r.projectId)) {
        throw new UserError("Die Ausgangsrechnung gehört nicht zum gewählten Projekt");
      }
    }

    await prisma.$transaction([
      prisma.costAllocation.deleteMany({ where: { incomingInvoiceId: id } }),
      prisma.costAllocation.createMany({
        data: rows.map((r, i) => ({
          incomingInvoiceId: id,
          projectId: r.projectId,
          // Ohne Projekt sind es per Definition Gemeinkosten.
          costKind: r.projectId ? r.costKind : "OVERHEAD",
          amountNet: round2(r.amountNet),
          invoiceId: r.projectId ? (r.invoiceId ?? null) : null,
          note: r.note || null,
          sortOrder: i,
        })),
      }),
    ]);

    revalidate(id);
    const projectIds = new Set([
      ...inv.allocations.map((a) => a.projectId),
      ...rows.map((r) => r.projectId),
    ]);
    for (const projectId of projectIds) {
      if (projectId) revalidatePath(`/projects/${projectId}`);
    }
    revalidatePath("/finances/forecast");
  });
}

// ---------- Löschen ----------

/**
 * Löscht einen Eintrag samt Beleg. Nur für ungeprüfte oder abgelehnte
 * Einträge — eine freigegebene Rechnung ist ein Buchungsbeleg und wird
 * abgelehnt statt gelöscht.
 */
export async function deleteIncomingInvoice(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const inv = await prisma.incomingInvoice.findUnique({
      where: { id },
      select: { status: true, paidAt: true, blobUrl: true },
    });
    if (!inv) throw new UserError("Rechnung nicht gefunden");
    if (inv.status === "APPROVED" || inv.paidAt) {
      throw new UserError(
        "Geprüfte Rechnungen können nicht gelöscht werden — stattdessen ablehnen."
      );
    }
    if (inv.blobUrl) {
      try {
        await del(inv.blobUrl);
      } catch (e) {
        console.error("Blob-Delete fehlgeschlagen:", e);
      }
    }
    await prisma.incomingInvoice.delete({ where: { id } });
    revalidate();
  });
}
