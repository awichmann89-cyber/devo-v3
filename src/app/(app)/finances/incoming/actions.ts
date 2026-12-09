"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { del, head } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { safeBlobName } from "@/lib/project-files";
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

const MAX_MB = Math.round(MAX_INVOICE_UPLOAD_BYTES / 1024 / 1024);

function revalidate(id?: string) {
  revalidatePath("/finances/incoming");
  revalidatePath("/finances/incoming/pay");
  if (id) revalidatePath(`/finances/incoming/${id}`);
  revalidatePath("/suppliers");
}

/**
 * Nächste Belegnummer „ER-JAHR-NNNN". Die Nummer wird aus dem höchsten
 * vorhandenen Eintrag des Jahres abgeleitet; zwei gleichzeitige Uploads können
 * dieselbe Nummer ziehen — der Unique-Index fängt das ab und `createWithDocNumber`
 * versucht es erneut.
 */
async function nextDocNumber(offset = 0): Promise<string> {
  const prefix = `ER-${new Date().getFullYear()}-`;
  const last = await prisma.incomingInvoice.findFirst({
    where: { docNumber: { startsWith: prefix } },
    orderBy: { docNumber: "desc" },
    select: { docNumber: true },
  });
  const lastSeq = last ? Number(last.docNumber.slice(prefix.length)) || 0 : 0;
  return `${prefix}${String(lastSeq + 1 + offset).padStart(4, "0")}`;
}

async function createWithDocNumber(
  data: Omit<Prisma.IncomingInvoiceUncheckedCreateInput, "docNumber">
): Promise<{ id: string; docNumber: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const docNumber = await nextDocNumber(attempt);
    try {
      return await prisma.incomingInvoice.create({
        data: { ...data, docNumber },
        select: { id: true, docNumber: true },
      });
    } catch (e) {
      const isDocNumberClash =
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002" &&
        Array.isArray(e.meta?.target) &&
        e.meta.target.includes("docNumber");
      if (!isDocNumberClash) throw e;
    }
  }
  throw new Error("Belegnummer konnte nicht vergeben werden — bitte erneut versuchen.");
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
  await requireRole(CAN_WRITE);

  if (!Number.isFinite(file.size) || file.size <= 0) throw new Error("Datei ist leer");
  if (file.size > MAX_INVOICE_UPLOAD_BYTES) {
    throw new Error(`Datei ist größer als ${MAX_MB} MB`);
  }
  if (!isAllowedInvoiceType(file.contentType)) {
    throw new Error("Nur PDF, Bild (JPG/PNG/WebP) oder E-Rechnungs-XML möglich.");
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
}): Promise<{ id: string; docNumber: string }> {
  const session = await requireRole(CAN_WRITE);

  if (!blob.pathname.startsWith(INCOMING_INVOICE_BLOB_PREFIX)) {
    throw new Error("Upload gehört nicht zu den Eingangsrechnungen");
  }
  let meta;
  try {
    meta = await head(blob.url);
  } catch {
    throw new Error("Upload im Speicher nicht gefunden");
  }
  if (meta.pathname !== blob.pathname) {
    throw new Error("Upload gehört nicht zu den Eingangsrechnungen");
  }
  if (meta.size > MAX_INVOICE_UPLOAD_BYTES) {
    await del(meta.url).catch(() => null);
    throw new Error(`Datei ist größer als ${MAX_MB} MB`);
  }

  const res = await fetch(meta.url);
  if (!res.ok) throw new Error("Beleg konnte nicht gelesen werden");
  const sha256 = createHash("sha256")
    .update(Buffer.from(await res.arrayBuffer()))
    .digest("hex");

  const duplicate = await prisma.incomingInvoice.findFirst({
    where: { sha256, status: { not: "REJECTED" } },
    select: { docNumber: true },
  });
  if (duplicate) {
    await del(meta.url).catch(() => null);
    throw new Error(
      `Dieser Beleg wurde bereits hochgeladen (${duplicate.docNumber}).`
    );
  }

  const fileName =
    blob.name.trim().slice(0, 255) || meta.pathname.split("/").pop() || "Beleg";

  const created = await createWithDocNumber({
    source: "UPLOAD",
    status: "INBOX",
    fileName,
    mimeType: meta.contentType || "application/octet-stream",
    sizeBytes: meta.size,
    blobUrl: meta.url,
    blobPathname: meta.pathname,
    sha256,
    createdById: session.user.id,
  });
  revalidate();
  return created;
}

/** Räumt einen Blob auf, dessen DB-Eintrag nicht zustande kam. */
export async function discardOrphanedInvoiceUpload(url: string) {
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
  if (!current) throw new Error("Rechnung nicht gefunden");
  const same = (current.dueDate?.getTime() ?? null) === (dueDate?.getTime() ?? null);
  return same ? {} : { dueNotifiedAt: null };
}

/** Rechnung ohne Datei von Hand erfassen (z.B. Papierbeleg, Abo-Abbuchung). */
export async function createManualIncomingInvoice(
  input: unknown
): Promise<{ id: string; docNumber: string }> {
  const session = await requireRole(CAN_WRITE);
  const data = normalize(input);
  const created = await createWithDocNumber({
    ...data,
    source: "MANUAL",
    status: "INBOX",
    createdById: session.user.id,
  });
  revalidate();
  return created;
}

export async function updateIncomingInvoice(id: string, input: unknown) {
  await requireRole(CAN_WRITE);
  const data = normalize(input);
  const reset = await dueReminderReset(id, data.dueDate);
  await prisma.incomingInvoice.update({
    where: { id },
    data: { ...data, ...reset },
    select: { id: true },
  });
  revalidate(id);
}

/**
 * Speichert die Felder und gibt die Rechnung zur Zahlung frei. Erst hier
 * werden die Pflichtangaben erzwungen — vorher darf ein „Zu prüfen"-Eintrag
 * lückenhaft sein.
 */
export async function approveIncomingInvoice(id: string, input: unknown) {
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
    throw new Error(`Für die Freigabe fehlt noch: ${missing.join(", ")}.`);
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
    throw new Error(
      `Diese Rechnungsnummer ist für den Lieferanten schon erfasst (${duplicate.docNumber}).`
    );
  }

  const reset = await dueReminderReset(id, data.dueDate);
  await prisma.incomingInvoice.update({
    where: { id },
    data: { ...data, ...reset, status: "APPROVED" },
    select: { id: true },
  });
  revalidate(id);
}

/** Ablehnen (Dublette, falscher Empfänger, …) bzw. zurück in „Zu prüfen". */
export async function setIncomingInvoiceRejected(id: string, rejected: boolean) {
  await requireRole(CAN_WRITE);
  const inv = await prisma.incomingInvoice.findUnique({
    where: { id },
    select: { paidAt: true },
  });
  if (!inv) throw new Error("Rechnung nicht gefunden");
  if (rejected && inv.paidAt) {
    throw new Error("Eine bezahlte Rechnung kann nicht abgelehnt werden.");
  }
  await prisma.incomingInvoice.update({
    where: { id },
    data: { status: rejected ? "REJECTED" : "INBOX" },
    select: { id: true },
  });
  revalidate(id);
}

// ---------- Zahlung ----------

export async function markIncomingInvoicePaid(id: string, input: unknown) {
  await requireRole(CAN_WRITE);
  const d = incomingInvoicePaymentSchema.parse(input);
  const inv = await prisma.incomingInvoice.findUnique({
    where: { id },
    select: { status: true },
  });
  if (!inv) throw new Error("Rechnung nicht gefunden");
  if (inv.status !== "APPROVED") {
    throw new Error("Nur geprüfte Rechnungen können als bezahlt markiert werden.");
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
}

export async function unmarkIncomingInvoicePaid(id: string) {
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
}

// ---------- Zuordnung ----------

/**
 * Ersetzt die Aufteilung einer Rechnung auf Projekte bzw. Gemeinkosten.
 * Die Summe darf den Nettobetrag nicht übersteigen; ein Rest bleibt als
 * „nicht zugeordnet" stehen.
 */
export async function saveCostAllocations(id: string, input: unknown) {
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
  if (!inv) throw new Error("Rechnung nicht gefunden");
  if (inv.status === "REJECTED") {
    throw new Error("Abgelehnte Rechnungen lassen sich nicht zuordnen");
  }
  if (rows.length > 0 && inv.totalNet === null) {
    throw new Error("Erst den Netto-Betrag der Rechnung speichern");
  }
  const total = Number(inv.totalNet ?? 0);
  const sum = rows.reduce((s, r) => s + r.amountNet, 0);
  if (rows.length > 0 && Math.abs(sum) - Math.abs(total) >= 0.01) {
    throw new Error("Die Zuordnung übersteigt den Netto-Betrag der Rechnung");
  }
  if (rows.some((r) => r.projectId && r.costKind === "OVERHEAD")) {
    throw new Error("Gemeinkosten gehören zu keinem Projekt");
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
      throw new Error("Die Ausgangsrechnung gehört nicht zum gewählten Projekt");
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
}

// ---------- Löschen ----------

/**
 * Löscht einen Eintrag samt Beleg. Nur für ungeprüfte oder abgelehnte
 * Einträge — eine freigegebene Rechnung ist ein Buchungsbeleg und wird
 * abgelehnt statt gelöscht.
 */
export async function deleteIncomingInvoice(id: string) {
  await requireRole(CAN_WRITE);
  const inv = await prisma.incomingInvoice.findUnique({
    where: { id },
    select: { status: true, paidAt: true, blobUrl: true },
  });
  if (!inv) throw new Error("Rechnung nicht gefunden");
  if (inv.status === "APPROVED" || inv.paidAt) {
    throw new Error(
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
}
