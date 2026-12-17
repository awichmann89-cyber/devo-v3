"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE, CAN_ADMIN } from "@/lib/auth-helpers";
import { del } from "@vercel/blob";
import {
  projectSchema,
  projectUpdateCoreSchema,
  assignmentSchema,
} from "@/lib/validators";
import { findConflicts } from "@/lib/availability";
import { findPackPrompt, type PackPrompt } from "@/lib/pack-trigger";
import { redirect } from "next/navigation";
import { nextSortOrderForGroup } from "@/lib/project-sort-order";
import {
  recomputeInvoiceNextSequence,
  recomputeQuoteNextSequence,
  recomputeOrderConfirmationNextSequence,
  recomputeReminderNextSequence,
} from "@/lib/settings";
import { UserError, guard } from "@/lib/action-result";

export async function createProject(input: unknown) {
  return guard(async () => {
    const session = await requireRole(CAN_WRITE);
    const data = projectSchema.parse(input);
    const { billingPeriods, planningStart, planningEnd, ...rest } = data;
    // Verkaufsprojekte haben keine Zeiträume: Planungszeitraum = Erstellungs-
    // zeitpunkt (so sortiert die Projektliste sie nach Erstellungsdatum ein),
    // keine Berechnungszeiträume.
    const isSale = rest.kind === "VERKAUF";
    const now = new Date();

    // Defensive: User aus dem Session-Token kann veraltet sein.
    const userExists = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true },
    });

    const created = await prisma.project.create({
      data: {
        ...rest,
        planningStart: isSale ? now : planningStart!,
        planningEnd: isSale ? now : planningEnd!,
        customerId: rest.customerId || null,
        customerNameLine: (rest.customerId && rest.customerNameLine?.trim()) || null,
        maintainerId: rest.maintainerId || null,
        description: rest.description || null,
        notes: rest.notes || null,
        createdById: userExists ? session.user.id : null,
        billingPeriods: {
          create: (isSale ? [] : billingPeriods).map((p) => ({
            start: p.start,
            end: p.end,
            notes: p.notes || null,
          })),
        },
      },
      select: { id: true },
    });
    revalidatePath("/projects");
    redirect(`/projects/${created.id}`);
  });
}

export async function updateProject(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    // Nur Kern-Felder hier — Zeiträume werden im eigenen Tab über
    // `updateProjectPeriods` gepflegt. Frontend darf weitere Felder mitsenden,
    // die werden vom Schema-Parse verworfen.
    const data = projectUpdateCoreSchema.parse(input);

    // Beim erstmaligen Übergang auf CONFIRMED `confirmedAt` setzen, damit die
    // Reservierungslogik weiß, welches Projekt bei Material-Konflikten Vorrang hat.
    const existing = await prisma.project.findUnique({
      where: { id },
      select: { confirmedAt: true, kind: true, createdAt: true, deletedAt: true },
    });
    // Z.B. ein noch offener Tab, nachdem ein Kollege das Projekt gelöscht hat.
    if (existing?.deletedAt) {
      throw new UserError("Das Projekt liegt im Papierkorb und kann nicht bearbeitet werden.");
    }

    // Kategorie-Wechsel von/zu Verkauf: Verkaufsprojekte haben keine Zeiträume.
    // → Verkauf: Planungszeitraum auf das Erstellungsdatum, Berechnungszeiträume
    //   weg (Gruppen/Einsätze verlieren nur die Verknüpfung, onDelete SetNull).
    // ← Verkauf: heutiger Tag als Startwert für Planungs- und Berechnungszeitraum,
    //   anpassbar im Tab „Zeiträume".
    const toSale = data.kind === "VERKAUF" && existing && existing.kind !== "VERKAUF";
    const fromSale = data.kind !== "VERKAUF" && existing?.kind === "VERKAUF";
    if (toSale) {
      await prisma.$transaction([
        prisma.billingPeriod.deleteMany({ where: { projectId: id } }),
        prisma.project.update({
          where: { id },
          data: { planningStart: existing.createdAt, planningEnd: existing.createdAt },
        }),
      ]);
    } else if (fromSale) {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setHours(23, 59, 0, 0);
      await prisma.$transaction([
        prisma.billingPeriod.deleteMany({ where: { projectId: id } }),
        prisma.billingPeriod.create({ data: { projectId: id, start, end } }),
        prisma.project.update({
          where: { id },
          data: { planningStart: start, planningEnd: end },
        }),
      ]);
    }

    await prisma.project.update({
      where: { id },
      data: {
        name: data.name,
        customerId: data.customerId || null,
        // Ohne Kunde gibt es keine zweite Namenszeile.
        customerNameLine: (data.customerId && data.customerNameLine?.trim()) || null,
        maintainerId: data.maintainerId || null,
        description: data.description || null,
        status: data.status,
        kind: data.kind,
        discountPercent: data.discountPercent,
        notes: data.notes || null,
        confirmedAt:
          data.status === "CONFIRMED" && !existing?.confirmedAt
            ? new Date()
            : undefined,
      },
      select: { id: true },
    });
    revalidatePath("/projects");
    revalidatePath(`/projects/${id}`);
  });
}

function revalidateProjectLists() {
  revalidatePath("/projects");
  revalidatePath("/projects/trash");
  revalidatePath("/finances/quotes");
  revalidatePath("/finances/invoices");
  revalidatePath("/finances/forecast");
}

/**
 * „Löschen" im Projekt: verschiebt es in den Papierkorb. Daten, Dokumente und
 * Nummern bleiben unangetastet — das Projekt verschwindet nur aus allen
 * Listen und Auswertungen und gibt sein Material frei (siehe
 * Project.deletedAt). Festgehalten wird, wer es wann verschoben hat.
 */
export async function trashProject(id: string) {
  return guard(async () => {
    const session = await requireRole(CAN_WRITE);
    await prisma.project.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date(), deletedById: session.user.id },
    });
    revalidateProjectLists();
    redirect("/projects");
  });
}

/** Holt ein Projekt samt allem, was daran hängt, aus dem Papierkorb zurück. */
export async function restoreProject(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const restored = await prisma.project.updateMany({
      where: { id, deletedAt: { not: null } },
      data: { deletedAt: null, deletedById: null },
    });
    if (restored.count === 0) throw new UserError("Das Projekt liegt nicht im Papierkorb.");
    revalidateProjectLists();
    revalidatePath(`/projects/${id}`);
  });
}

/**
 * Löscht ein Projekt endgültig — der einzige Weg, auf dem Projektdaten die
 * Datenbank verlassen. Bewusst mit mehreren Hürden: nur Admins, nur aus dem
 * Papierkorb, und der Projektname muss zur Bestätigung eingetippt werden.
 */
export async function purgeProject(id: string, confirmName: string) {
  return guard(async () => {
    const session = await requireRole(CAN_ADMIN);

    const project = await prisma.project.findUnique({
      where: { id },
      select: {
        name: true,
        planningStart: true,
        planningEnd: true,
        deletedAt: true,
        customer: { select: { name: true } },
        deletedBy: { select: { name: true, email: true } },
        files: { select: { blobUrl: true } },
        quotes: { select: { number: true }, orderBy: { number: "asc" } },
        orderConfirmations: { select: { number: true }, orderBy: { number: "asc" } },
        invoices: { select: { number: true }, orderBy: { number: "asc" } },
      },
    });
    if (!project) throw new UserError("Projekt nicht gefunden");
    if (!project.deletedAt) {
      throw new UserError("Nur Projekte im Papierkorb lassen sich endgültig löschen.");
    }
    if (confirmName.trim() !== project.name.trim()) {
      throw new UserError("Der eingegebene Projektname stimmt nicht.");
    }

    // Quote + Invoice + TimeEntry hängen mit onDelete: Restrict am Projekt —
    // die DB verhindert also ein stilles Kaskadieren der Finanz-Dokumente und
    // Lohn-Belege. Beim endgültigen Löschen räumen wir sie daher in derselben
    // Transaktion mit ab. Mahnungen hängen per Cascade an ihrer Rechnung bzw.
    // tragen selbst die projectId; PersonAssignments kaskadieren über die
    // projectId automatisch.
    const [deletedOrderConfirmations, deletedQuotes, deletedInvoices] = await prisma.$transaction([
      // Vor den Angeboten, da Auftragsbestätigungen darauf verweisen können.
      prisma.orderConfirmation.deleteMany({ where: { projectId: id } }),
      prisma.quote.deleteMany({ where: { projectId: id } }),
      prisma.invoice.deleteMany({ where: { projectId: id } }),
      prisma.timeEntry.deleteMany({ where: { projectId: id } }),
      prisma.project.delete({ where: { id } }),
      // Protokoll in derselben Transaktion: kein endgültiges Löschen ohne
      // Eintrag, kein Eintrag ohne Löschen.
      prisma.projectPurgeLog.create({
        data: {
          projectName: project.name,
          customerName: project.customer?.name ?? null,
          planningStart: project.planningStart,
          planningEnd: project.planningEnd,
          quoteNumbers: project.quotes.map((q) => q.number),
          orderConfirmationNumbers: project.orderConfirmations.map((o) => o.number),
          invoiceNumbers: project.invoices.map((i) => i.number),
          trashedAt: project.deletedAt,
          trashedByName: project.deletedBy
            ? project.deletedBy.name || project.deletedBy.email
            : null,
          purgedById: session.user.id,
          purgedByName: session.user.name || session.user.email || "Unbekannt",
        },
      }),
    ]);

    // Nummernkreise freigeben, falls ein gelöschtes Dokument die höchste
    // Nummer trug — analog zu deleteQuote/deleteInvoice. Solange das Projekt
    // nur im Papierkorb lag, blieben seine Nummern vergeben.
    if (deletedQuotes.count > 0) await recomputeQuoteNextSequence();
    if (deletedOrderConfirmations.count > 0) await recomputeOrderConfirmationNextSequence();
    if (deletedInvoices.count > 0) {
      await recomputeInvoiceNextSequence();
      await recomputeReminderNextSequence();
    }

    // Hochgeladene Projektdateien liegen im Blob-Store, nicht in der DB.
    if (project.files.length > 0) {
      await del(project.files.map((f) => f.blobUrl)).catch(() => null);
    }

    revalidateProjectLists();
    revalidatePath("/settings");
  });
}

/**
 * Bucht ein Gerät auf ein Projekt. Gibt Konflikte zurück, falls vorhanden
 * (mehr Geräte gebucht als verfügbar). Bei force=true wird trotzdem gebucht.
 */
export async function addAssignment(
  projectId: string,
  input: unknown,
  opts: {
    /** Überbuchung bestätigt. */
    force?: boolean;
    /** Neu mitkommende Packeinheit bestätigt (siehe findPackPrompt). */
    acceptPacks?: boolean;
  } = {}
) {
  return guard(async (): Promise<{
    ok: boolean;
    conflicts?: { projectName: string; planningStart: Date; planningEnd: Date }[];
    packPrompt?: PackPrompt;
  }> => {
    await requireRole(CAN_WRITE);
    const data = assignmentSchema.parse(input);
    const force = opts.force ?? false;

    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) throw new UserError("Projekt nicht gefunden");

    // Zuerst die Packeinheit klären — reduziert der Buchende auf den losen
    // Bestand, erledigt sich eine Überbuchung womöglich gleich mit.
    if (!opts.acceptPacks) {
      const packPrompt = await findPackPrompt(projectId, {
        kind: "add",
        deviceId: data.deviceId,
        quantity: data.quantity,
      });
      if (packPrompt) return { ok: false, packPrompt };
    }

    // Verkaufsprojekte blockieren kein Material — also auch keine Konfliktprüfung.
    if (!force && project.kind !== "VERKAUF") {
      const conflicts = await findConflicts(
        [data.deviceId],
        project.planningStart,
        project.planningEnd,
        projectId
      );
      // Nur warnen, wenn der Bestand tatsächlich überschritten wird — eine
      // parallele Buchung in einem anderen Projekt allein ist kein Problem.
      if (conflicts.length > 0) {
        const stock = conflicts[0].device.stockQuantity;
        const otherDemand = conflicts.reduce((sum, c) => sum + c.quantity, 0);
        const ownExisting = await prisma.projectAssignment.aggregate({
          where: { projectId, deviceId: data.deviceId },
          _sum: { quantity: true },
        });
        const totalDemand =
          otherDemand + (ownExisting._sum.quantity ?? 0) + data.quantity;
        if (totalDemand > stock) {
          return {
            ok: false,
            conflicts: conflicts.map((c) => ({
              projectName: c.project.name,
              planningStart: c.project.planningStart,
              planningEnd: c.project.planningEnd,
            })),
          };
        }
      }
    }

    // Immer eine neue Buchung anlegen — dasselbe Gerät darf bewusst mehrfach
    // im Projekt vorkommen (z.B. einmal pro Gruppe). Anzahl-Änderungen laufen
    // über updateAssignmentQuantity / Drag&Drop in der UI.
    //
    // sortOrder wird auf max(gruppe) + 1 gesetzt, damit ein neu gebuchtes
    // Gerät zuverlässig am Ende der Gruppe erscheint (und nicht oben wie
    // mit dem Default 0).
    const sortOrder = await nextSortOrderForGroup(projectId, data.groupId);
    await prisma.projectAssignment.create({
      data: {
        projectId,
        deviceId: data.deviceId,
        groupId: data.groupId,
        quantity: data.quantity,
        notes: data.notes || null,
        sortOrder,
      },
    });

    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  });
}

export async function updateAssignmentQuantity(
  projectId: string,
  assignmentId: string,
  quantity: number,
  /** Neu mitkommende Packeinheit bestätigt (siehe findPackPrompt). */
  acceptPacks = false
) {
  return guard(async (): Promise<{ ok: boolean; packPrompt?: PackPrompt }> => {
    await requireRole(CAN_WRITE);
    if (quantity < 1) throw new UserError("Anzahl muss mindestens 1 sein");
    if (!acceptPacks) {
      const packPrompt = await findPackPrompt(projectId, {
        kind: "update",
        assignmentId,
        quantity,
      });
      if (packPrompt) return { ok: false, packPrompt };
    }
    await prisma.projectAssignment.update({
      where: { id: assignmentId },
      data: { quantity },
    });
    revalidatePath(`/projects/${projectId}`);
    return { ok: true };
  });
}

export async function removeAssignment(projectId: string, assignmentId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.projectAssignment.delete({ where: { id: assignmentId } });
    revalidatePath(`/projects/${projectId}`);
  });
}

export async function moveAssignmentToGroup(
  projectId: string,
  assignmentId: string,
  groupId: string
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.projectAssignment.update({
      where: { id: assignmentId },
      data: { groupId },
      select: { id: true },
    });
    revalidatePath(`/projects/${projectId}`);
  });
}
