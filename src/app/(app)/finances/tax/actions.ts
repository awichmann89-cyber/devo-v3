"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { put } from "@vercel/blob";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { buildTaxExport, type TaxExportCounts } from "@/lib/tax-export";
import { loadVatPeriod, loadVatRules } from "@/lib/vat";
import { isDay, periodFromKey, todayDay } from "@/lib/vat-periods";
import { UserError, guard } from "@/lib/action-result";

function revalidate() {
  revalidatePath("/finances/tax");
  revalidatePath("/finances/invoices");
  revalidatePath("/finances/incoming", "layout");
}

/**
 * Markiert eine Voranmeldung als abgegeben: Die Kennziffern werden
 * gespeichert und die gezählten Rechnungen festgeschrieben. Was danach noch
 * für den Zeitraum auftaucht, zählt im nächsten offenen Zeitraum.
 */
export async function fileVatReturn(periodKey: string) {
  return guard(async () => {
    const session = await requireRole(CAN_WRITE);
    const rules = await loadVatRules();
    const period = periodFromKey(periodKey, rules);
    if (!period) throw new UserError("Unbekannter Zeitraum");
    if (period.end >= todayDay()) {
      throw new UserError("Der Zeitraum läuft noch — abgeben geht erst nach seinem Ende.");
    }

    const data = await loadVatPeriod(period, rules);
    if (data.filed) throw new UserError("Diese Voranmeldung ist bereits abgegeben.");

    try {
      await prisma.$transaction(async (tx) => {
        const created = await tx.vatReturn.create({
          data: {
            periodKey: period.key,
            periodStart: period.start,
            periodEnd: period.end,
            filedById: session.user.id,
            snapshot: data.figures as unknown as Prisma.InputJsonValue,
          },
          select: { id: true },
        });
        await tx.invoice.updateMany({
          where: { id: { in: data.sales.map((s) => s.id) }, vatReturnId: null },
          data: { vatReturnId: created.id },
        });
        await tx.incomingInvoice.updateMany({
          where: { id: { in: data.purchases.map((p) => p.id) }, vatReturnId: null },
          data: { vatReturnId: created.id },
        });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new UserError("Diese Voranmeldung ist bereits abgegeben.");
      }
      throw e;
    }
    revalidate();
  });
}

/**
 * Nimmt die Abgabe zurück. Nur für die jüngste abgegebene Voranmeldung —
 * spätere Zeiträume können Nachzügler aus ihr enthalten.
 */
export async function unfileVatReturn(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const target = await prisma.vatReturn.findUnique({
      where: { id },
      select: { periodStart: true },
    });
    if (!target) throw new UserError("Voranmeldung nicht gefunden");
    const later = await prisma.vatReturn.count({
      where: { periodStart: { gt: target.periodStart } },
    });
    if (later > 0) {
      throw new UserError(
        "Zurücknehmen geht nur für die zuletzt abgegebene Voranmeldung — erst die späteren zurücknehmen."
      );
    }
    // Die Rechnungen werden über die Fremdschlüssel (SET NULL) wieder frei.
    await prisma.vatReturn.delete({ where: { id } });
    revalidate();
  });
}

const exportSchema = z.object({
  start: z.string().refine(isDay, "Ungültiges Datum"),
  end: z.string().refine(isDay, "Ungültiges Datum"),
  incomingFiles: z.boolean(),
  outgoingPdfs: z.boolean(),
  includeUnchecked: z.boolean(),
});

/**
 * Baut den Export fürs Steuerbüro, legt das ZIP im Blob-Store ab und
 * protokolliert Zeitraum, Zeitpunkt und Prüfsumme.
 */
export async function createTaxExport(
  input: unknown
) {
  return guard(async (): Promise<{ url: string; fileName: string; counts: TaxExportCounts }> => {
    const session = await requireRole(CAN_WRITE);
    const options = exportSchema.parse(input);
    if (options.end < options.start) throw new UserError("Das Ende liegt vor dem Beginn.");
    const days =
      (new Date(`${options.end}T00:00:00Z`).getTime() -
        new Date(`${options.start}T00:00:00Z`).getTime()) /
      86_400_000;
    if (days > 370) throw new UserError("Der Zeitraum darf höchstens ein Jahr umfassen.");

    const result = await buildTaxExport(options);
    const sha256 = createHash("sha256").update(result.bytes).digest("hex");

    const blob = await put(`tax-exports/${result.fileName}`, Buffer.from(result.bytes), {
      access: "public",
      addRandomSuffix: true,
      contentType: "application/zip",
    });
    await prisma.taxExport.create({
      data: {
        rangeStart: options.start,
        rangeEnd: options.end,
        fileName: result.fileName,
        sizeBytes: result.bytes.byteLength,
        sha256,
        blobUrl: blob.downloadUrl,
        blobPathname: blob.pathname,
        counts: result.counts as unknown as Prisma.InputJsonValue,
        createdById: session.user.id,
      },
    });
    revalidatePath("/finances/tax");
    return { url: blob.downloadUrl, fileName: result.fileName, counts: result.counts };
  });
}
