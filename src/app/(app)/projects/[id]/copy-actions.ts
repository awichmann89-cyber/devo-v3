"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { auth } from "@/auth";
import { UserError, guard } from "@/lib/action-result";

/**
 * Erzeugt eine Kopie des Projekts mit verschobenen Daten.
 * - Gruppen (mit Rabatt + billable-Flag)
 * - Geräte-Buchungen + Service-Positionen + Kabel-Buchungen (mit neuer groupId)
 * - Transport-Positionen mit Standard-Fuhrpark-Einheit planen diese wieder ein
 *   (wie beim normalen Buchen); Personal- und übrige Einsätze werden NICHT
 *   mitkopiert.
 * - Notizen + Berechnungszeiträume (proportional verschoben)
 * - Status zurück auf DRAFT, confirmedAt + packToken zurückgesetzt
 * - Rechnungen, Angebote, PackingScans werden NICHT mitkopiert.
 *
 * Berechnungszeiträume werden um die gleiche Differenz verschoben wie
 * `planningStart`. Damit bleiben Pausen zwischen mehreren Zeiträumen
 * erhalten.
 */
export async function copyProject(
  sourceId: string,
  input: {
    name: string;
    /** Entfällt bei Verkaufsprojekten (die haben keinen Zeitraum). */
    planningStart?: Date;
    planningEnd?: Date;
  }
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const session = await auth();

    const source = await prisma.project.findUnique({
      where: { id: sourceId },
      include: {
        groups: true,
        assignments: true,
        services: {
          include: {
            serviceItem: {
              select: {
                kind: true,
                defaultVehicle: { select: { id: true, active: true } },
              },
            },
          },
        },
        cableAssignments: true,
        projectNotes: true,
        billingPeriods: true,
      },
    });
    if (!source) throw new UserError("Quell-Projekt nicht gefunden");

    const name = input.name.trim();
    if (!name) throw new UserError("Name darf nicht leer sein");
    // Verkaufsprojekte haben keinen Zeitraum: Planungszeitraum = Erstellungs-
    // zeitpunkt der Kopie, keine Berechnungszeiträume.
    const isSale = source.kind === "VERKAUF";
    const now = new Date();
    const planningStart = isSale ? now : input.planningStart;
    const planningEnd = isSale ? now : input.planningEnd;
    if (!planningStart || !planningEnd) {
      throw new UserError("Planungszeitraum erforderlich");
    }
    if (planningEnd < planningStart) {
      throw new UserError("Planungs-Ende muss nach Start liegen");
    }

    // Tages-Differenz Source → Ziel, um BillingPeriods proportional zu verschieben
    const dayMs = 24 * 60 * 60 * 1000;
    const sourceStartMs = source.planningStart.getTime();
    const targetStartMs = planningStart.getTime();
    const offsetDays = Math.round((targetStartMs - sourceStartMs) / dayMs);

    const shifted = (d: Date): Date => {
      const t = new Date(d);
      t.setDate(t.getDate() + offsetDays);
      return t;
    };

    const created = await prisma.$transaction(async (tx) => {
      // 1) Projekt anlegen
      const newProject = await tx.project.create({
        data: {
          name,
          customerId: source.customerId,
          customerNameLine: source.customerNameLine,
          description: source.description,
          status: "DRAFT",
          kind: source.kind,
          planningStart,
          planningEnd,
          discountPercent: source.discountPercent,
          materialDiscountPercent: source.materialDiscountPercent,
          servicesDiscountPercent: source.servicesDiscountPercent,
          fixedTotalNet: source.fixedTotalNet,
          notes: source.notes,
          confirmedAt: null,
          packToken: null,
          createdById: session?.user.id ?? null,
          maintainerId: source.maintainerId,
        },
        select: { id: true },
      });

      // 2) Gruppen kopieren — Map old → new id für FK-Mapping
      const groupIdMap = new Map<string, string>();
      for (const g of source.groups) {
        const newG = await tx.projectGroup.create({
          data: {
            projectId: newProject.id,
            name: g.name,
            kind: g.kind,
            sortOrder: g.sortOrder,
            discountPercent: g.discountPercent,
            billable: g.billable,
          },
          select: { id: true },
        });
        groupIdMap.set(g.id, newG.id);
      }

      // 3) Geräte-Buchungen
      for (const a of source.assignments) {
        const newGroupId = groupIdMap.get(a.groupId);
        if (!newGroupId) continue;
        await tx.projectAssignment.create({
          data: {
            projectId: newProject.id,
            deviceId: a.deviceId,
            groupId: newGroupId,
            quantity: a.quantity,
            notes: a.notes,
          },
        });
      }

      // 4) Service-Positionen — Transport-Positionen mit Vorbelegung bekommen
      //    ihre Fuhrpark-Einheit direkt wieder eingeplant (Muster
      //    addProjectService), damit die Kopie disponiert ankommt.
      for (const s of source.services) {
        const newGroupId = groupIdMap.get(s.groupId);
        if (!newGroupId) continue;
        const newService = await tx.projectService.create({
          data: {
            projectId: newProject.id,
            serviceItemId: s.serviceItemId,
            groupId: newGroupId,
            quantity: s.quantity,
            unitPriceOverride: s.unitPriceOverride,
            notes: s.notes,
          },
          select: { id: true },
        });
        const defaultVehicle = s.serviceItem.defaultVehicle;
        if (s.serviceItem.kind === "TRANSPORT" && defaultVehicle?.active) {
          await tx.vehicleAssignment.create({
            data: {
              projectServiceId: newService.id,
              projectId: newProject.id,
              vehicleId: defaultVehicle.id,
            },
          });
        }
      }

      // 5) Kabel-Buchungen
      for (const ca of source.cableAssignments) {
        const newGroupId = groupIdMap.get(ca.groupId);
        if (!newGroupId) continue;
        await tx.projectCableAssignment.create({
          data: {
            projectId: newProject.id,
            cableId: ca.cableId,
            groupId: newGroupId,
            quantity: ca.quantity,
            notes: ca.notes,
          },
        });
      }

      // 6) Notizen
      for (const n of source.projectNotes) {
        await tx.projectNote.create({
          data: {
            projectId: newProject.id,
            title: n.title,
            content: n.content,
          },
        });
      }

      // 7) Berechnungszeiträume — proportional verschoben
      for (const bp of isSale ? [] : source.billingPeriods) {
        await tx.billingPeriod.create({
          data: {
            projectId: newProject.id,
            start: shifted(bp.start),
            end: shifted(bp.end),
            notes: bp.notes,
          },
        });
      }

      return newProject;
    });

    revalidatePath("/projects");
    revalidatePath("/vehicles");
    redirect(`/projects/${created.id}`);
  });
}
