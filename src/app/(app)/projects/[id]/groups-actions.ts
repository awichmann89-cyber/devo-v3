"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { ProjectGroupKind } from "@prisma/client";
import { UserError, guard, unwrap } from "@/lib/action-result";

/**
 * Stellt sicher, dass ein Projekt mindestens eine Gruppe vom angegebenen Typ hat.
 * Wird beim ersten Hinzufügen von Material/Service/Kosten aufgerufen.
 * Gibt die ID der (default-)Gruppe zurück.
 */
export async function ensureDefaultGroup(
  projectId: string,
  kind: ProjectGroupKind
) {
  return guard(async () => {
    const existing = await prisma.projectGroup.findFirst({
      where: { projectId, kind },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    });
    if (existing) return existing.id;

    const created = await prisma.projectGroup.create({
      data: {
        projectId,
        kind,
        name: "Allgemein",
        sortOrder: 0,
      },
      select: { id: true },
    });
    return created.id;
  });
}

/**
 * Sucht die Kosten-Gruppe mit diesem Namen (Groß-/Kleinschreibung egal) oder
 * legt sie am Ende an. Gibt die Gruppen-ID zurück.
 */
export async function ensureCostGroupNamed(
  projectId: string,
  name: string
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const trimmed = name.trim();
    if (!trimmed) return ensureDefaultGroup(projectId, "COST").then(unwrap);

    const existing = await prisma.projectGroup.findFirst({
      where: {
        projectId,
        kind: "COST",
        name: { equals: trimmed, mode: "insensitive" },
      },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    });
    if (existing) return existing.id;

    const last = await prisma.projectGroup.findFirst({
      where: { projectId, kind: "COST" },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    const created = await prisma.projectGroup.create({
      data: {
        projectId,
        kind: "COST",
        name: trimmed,
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
      select: { id: true },
    });
    return created.id;
  });
}

/**
 * Kosten-Gruppe für eine Zumietung ableiten: pro Vermieter eine Gruppe, damit
 * beim Zumieten aus dem Material-Tab automatisch „mobilestage.de", „Event-Lenze"
 * usw. entstehen. Ohne Vermieter landet die Position in der Default-Gruppe.
 * Die Zuordnung ist danach jederzeit über das Gruppen-Select änderbar.
 */
export async function ensureCostGroupForSupplier(
  projectId: string,
  supplier: string | null | undefined
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const s = (supplier ?? "").trim();
    return s
      ? ensureCostGroupNamed(projectId, s).then(unwrap)
      : ensureDefaultGroup(projectId, "COST").then(unwrap);
  });
}

/**
 * Prüft, dass alle Zeitraum-IDs zu Berechnungszeiträumen DIESES Projekts
 * gehören — sonst könnte eine manipulierte Anfrage fremde Zeiträume verknüpfen.
 */
async function validatePeriodIds(projectId: string, periodIds: string[]) {
  if (periodIds.length === 0) return;
  const count = await prisma.billingPeriod.count({
    where: { id: { in: periodIds }, projectId },
  });
  if (count !== periodIds.length) {
    throw new UserError("Ungültiger Berechnungszeitraum");
  }
}

export async function createProjectGroup(
  projectId: string,
  input: {
    name: string;
    kind: ProjectGroupKind;
    billable?: boolean;
    // Zugeordnete Berechnungszeiträume (leer/undefined = alle, Altverhalten)
    billingPeriodIds?: string[];
  }
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const name = input.name.trim();
    if (!name) throw new UserError("Name darf nicht leer sein");
    const periodIds = input.billingPeriodIds ?? [];
    await validatePeriodIds(projectId, periodIds);

    // Höchste sortOrder ermitteln
    const last = await prisma.projectGroup.findFirst({
      where: { projectId, kind: input.kind },
      orderBy: { sortOrder: "desc" },
      select: { sortOrder: true },
    });
    const sortOrder = (last?.sortOrder ?? -1) + 1;

    const created = await prisma.projectGroup.create({
      data: {
        projectId,
        kind: input.kind,
        name,
        sortOrder,
        billable: input.billable ?? true,
        billingPeriods: { connect: periodIds.map((id) => ({ id })) },
      },
      select: { id: true },
    });

    revalidatePath(`/projects/${projectId}`);
    return { id: created.id };
  });
}

export async function updateProjectGroup(
  id: string,
  input: { name?: string; billable?: boolean; billingPeriodIds?: string[] }
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const existing = await prisma.projectGroup.findUnique({
      where: { id },
      select: { projectId: true },
    });
    if (!existing) throw new UserError("Gruppe nicht gefunden");

    const data: {
      name?: string;
      billable?: boolean;
      billingPeriods?: { set: { id: string }[] };
    } = {};
    if (input.name !== undefined) {
      const t = input.name.trim();
      if (!t) throw new UserError("Name darf nicht leer sein");
      data.name = t;
    }
    if (input.billable !== undefined) {
      data.billable = input.billable;
    }
    if (input.billingPeriodIds !== undefined) {
      await validatePeriodIds(existing.projectId, input.billingPeriodIds);
      data.billingPeriods = { set: input.billingPeriodIds.map((pid) => ({ id: pid })) };
    }
    const updated = await prisma.projectGroup.update({
      where: { id },
      data,
      select: { id: true, kind: true },
    });

    // SERVICE-Gruppen: bestehende Einsätze übernehmen die neue Zeitraum-Auswahl.
    // Einsätze, deren Zeitraum nicht (mehr) zur Auswahl gehört, wandern auf den
    // ersten gewählten Zeitraum. Explizite Uhrzeiten (Call-Times) bleiben
    // unangetastet — nur die ganztägige Basis wird umgestellt.
    if (
      input.billingPeriodIds !== undefined &&
      input.billingPeriodIds.length > 0 &&
      updated.kind === "SERVICE"
    ) {
      const ids = input.billingPeriodIds;
      await prisma.personAssignment.updateMany({
        where: {
          projectService: { groupId: id },
          OR: [{ billingPeriodId: null }, { billingPeriodId: { notIn: ids } }],
        },
        data: { billingPeriodId: ids[0] },
      });
    }
    revalidatePath(`/projects/${existing.projectId}`);
    revalidatePath("/calendar");
  });
}

// Beibehalten für Rückwärtskompatibilität — leitet nur an updateProjectGroup weiter.
export async function renameProjectGroup(id: string, name: string) {
  return guard(async () => {
    return updateProjectGroup(id, { name }).then(unwrap);
  });
}

export async function setProjectGroupBillable(id: string, billable: boolean) {
  return guard(async () => {
    return updateProjectGroup(id, { billable }).then(unwrap);
  });
}

/**
 * Löscht eine Gruppe. Wenn `moveToGroupId` gesetzt, werden enthaltene Items
 * dorthin verschoben. Ansonsten werden sie mitgelöscht (Cascade).
 */
export async function deleteProjectGroup(
  id: string,
  moveToGroupId?: string | null
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);

    const group = await prisma.projectGroup.findUnique({
      where: { id },
      select: { projectId: true, kind: true },
    });
    if (!group) throw new UserError("Gruppe nicht gefunden");

    if (moveToGroupId) {
      // Prüfen, dass Zielgruppe denselben kind hat
      const target = await prisma.projectGroup.findUnique({
        where: { id: moveToGroupId },
        select: { projectId: true, kind: true },
      });
      if (!target || target.projectId !== group.projectId || target.kind !== group.kind) {
        throw new UserError("Zielgruppe ist ungültig");
      }

      const moveOps = (() => {
        switch (group.kind) {
          case "MATERIAL":
            // Material-Gruppen enthalten Geräte, Kabel und Ad-hoc-Positionen.
            return [
              prisma.projectAssignment.updateMany({
                where: { groupId: id },
                data: { groupId: moveToGroupId },
              }),
              prisma.projectCableAssignment.updateMany({
                where: { groupId: id },
                data: { groupId: moveToGroupId },
              }),
              prisma.projectAdHocItem.updateMany({
                where: { groupId: id },
                data: { groupId: moveToGroupId },
              }),
            ];
          case "COST":
            // Kosten-Gruppen enthalten Zumietungen UND Extrakosten gemeinsam.
            return [
              prisma.projectSubhire.updateMany({
                where: { costGroupId: id },
                data: { costGroupId: moveToGroupId },
              }),
              prisma.projectExtraCost.updateMany({
                where: { groupId: id },
                data: { groupId: moveToGroupId },
              }),
            ];
          default:
            return [
              prisma.projectService.updateMany({
                where: { groupId: id },
                data: { groupId: moveToGroupId },
              }),
            ];
        }
      })();

      await prisma.$transaction([...moveOps, prisma.projectGroup.delete({ where: { id } })]);
    } else {
      await prisma.projectGroup.delete({ where: { id } });
    }

    revalidatePath(`/projects/${group.projectId}`);
  });
}

export async function reorderProjectGroups(orderedIds: string[]) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    if (orderedIds.length === 0) return;

    // Alle gehören demselben Projekt? -> erste laden für Path
    const first = await prisma.projectGroup.findUnique({
      where: { id: orderedIds[0] },
      select: { projectId: true },
    });

    await prisma.$transaction(
      orderedIds.map((id, idx) =>
        prisma.projectGroup.update({
          where: { id },
          data: { sortOrder: idx },
          select: { id: true },
        })
      )
    );

    if (first) revalidatePath(`/projects/${first.projectId}`);
  });
}
