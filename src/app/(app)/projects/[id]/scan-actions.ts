"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { parseQrPayload } from "@/lib/qr-code";
import { UserError, guard } from "@/lib/action-result";

/**
 * Erzeugt oder liefert das bestehende Pack-Token eines Projekts.
 * Das Token wird im Public-Scan-URL verwendet (/scan/[token]) und nur
 * lazy beim ersten Bedarf angelegt.
 */
export async function getOrCreatePackToken(projectId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { packToken: true },
    });
    if (!project) throw new UserError("Projekt nicht gefunden");
    if (project.packToken) return project.packToken;

    const fresh = crypto.randomUUID().replace(/-/g, "");
    await prisma.project.update({
      where: { id: projectId },
      data: { packToken: fresh },
    });
    return fresh;
  });
}

/**
 * Erzeugt ein neues Token (z.B. wenn das alte rumgereicht wurde).
 * Der alte Public-Link funktioniert danach nicht mehr.
 */
export async function regeneratePackToken(projectId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const fresh = crypto.randomUUID().replace(/-/g, "");
    await prisma.project.update({
      where: { id: projectId },
      data: { packToken: fresh },
    });
    revalidatePath(`/projects/${projectId}`);
    return fresh;
  });
}

/**
 * Setzt alle PackingScans für das Projekt zurück — Start eines neuen Pack-Vorgangs.
 */
export async function resetPackingScansForProject(projectId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.packingScan.deleteMany({ where: { projectId } });
    revalidatePath(`/projects/${projectId}`);
  });
}

/**
 * Löscht einen einzelnen Scan (z.B. wenn versehentlich falsch gescannt).
 */
export async function deletePackingScan(projectId: string, scanId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.packingScan.deleteMany({ where: { id: scanId, projectId } });
    revalidatePath(`/projects/${projectId}`);
  });
}

/**
 * Resolved + speichert einen Scan vom Public-Endpoint aus.
 * KEIN requireRole — Auth erfolgt rein über den Token im Path-Param.
 *
 * Returns:
 *   { ok: true,  kind: "PACK_UNIT" | "DEVICE", name, code }
 *   { ok: false, reason: "INVALID_TOKEN" | "UNKNOWN_CODE" | "NOT_IN_PROJECT" }
 */
export type ScanResult =
  | {
      ok: true;
      kind: "PACK_UNIT" | "DEVICE";
      name: string;
      code: string;
      serial?: string;
    }
  | {
      ok: false;
      reason: "INVALID_TOKEN" | "UNKNOWN_CODE" | "NOT_IN_PROJECT";
    };

export async function submitScanWithToken(
  token: string,
  rawCode: string
) {
  return guard(async (): Promise<ScanResult> => {
    const code = (rawCode ?? "").trim();
    if (!token || !code) {
      return { ok: false, reason: "INVALID_TOKEN" };
    }

    const project = await prisma.project.findFirst({
      where: { packToken: token, deletedAt: null },
      select: {
        id: true,
        assignments: { select: { deviceId: true } },
      },
    });
    if (!project) return { ok: false, reason: "INVALID_TOKEN" };

    const bookedDeviceIds = new Set(project.assignments.map((a) => a.deviceId));

    // QR-Codes können in drei Formaten kommen:
    //   1) Neu: https://.../q/<SHORTID>             — 8-Zeichen-Token
    //   2) Interim: https://.../q/(PU|DV)<cuid>     — vorheriges Kurzcode-Schema
    //   3) Legacy: https://.../public/(...)/<cuid>  — ältestes Schema
    // Plus den Plain-Token-Pfad falls jemand den QR-Inhalt direkt einklopft.
    const parsed = parseQrPayload(code);
    // Wenn shortId vorhanden — in beiden Tabellen lookupen, ID extrahieren.
    let urlPackUnitId: string | null = null;
    let urlDeviceId: string | null = null;
    if (parsed.shortId) {
      const [puByShort, devByShort] = await Promise.all([
        prisma.packUnit.findUnique({
          where: { shortId: parsed.shortId },
          select: { id: true },
        }),
        prisma.device.findUnique({
          where: { shortId: parsed.shortId },
          select: { id: true },
        }),
      ]);
      if (puByShort) urlPackUnitId = puByShort.id;
      else if (devByShort) urlDeviceId = devByShort.id;
    } else if (parsed.cuid) {
      // Legacy-cuid-Pfad — direkt verwenden, weiß ja schon den Typ.
      if (parsed.legacyKind === "PU") urlPackUnitId = parsed.cuid;
      if (parsed.legacyKind === "DV") urlDeviceId = parsed.cuid;
    }

    // 1) PackUnit über Code ODER URL-ID suchen
    const pu = await prisma.packUnit.findFirst({
      where: urlPackUnitId
        ? { id: urlPackUnitId }
        : { code },
      select: {
        id: true,
        code: true,
        name: true,
        items: { select: { deviceId: true } },
      },
    });
    if (pu) {
      // PackUnit ist relevant, wenn mindestens eines ihrer enthaltenen Geräte
      // im Projekt gebucht ist.
      const relevant = pu.items.some((i) => bookedDeviceIds.has(i.deviceId));
      if (!relevant) return { ok: false, reason: "NOT_IN_PROJECT" };

      await prisma.packingScan.create({
        data: {
          projectId: project.id,
          packUnitId: pu.id,
          scannedCode: code,
        },
      });
      revalidatePath(`/scan/${token}`);
      revalidatePath(`/projects/${project.id}`);
      return { ok: true, kind: "PACK_UNIT", name: pu.name, code: pu.code };
    }

    // 2a) Device direkt über URL-ID (QR-Code von /public/devices/<id>)
    if (urlDeviceId) {
      const device = await prisma.device.findUnique({
        where: { id: urlDeviceId },
        select: { id: true, name: true },
      });
      if (device) {
        if (!bookedDeviceIds.has(device.id)) {
          return { ok: false, reason: "NOT_IN_PROJECT" };
        }
        await prisma.packingScan.create({
          data: {
            projectId: project.id,
            deviceId: device.id,
            scannedCode: code,
          },
        });
        revalidatePath(`/scan/${token}`);
        revalidatePath(`/projects/${project.id}`);
        return { ok: true, kind: "DEVICE", name: device.name, code };
      }
    }

    // 2b) DeviceSerialNumber über barcode oder serialNumber
    const serial = await prisma.deviceSerialNumber.findFirst({
      where: { OR: [{ barcode: code }, { serialNumber: code }] },
      select: {
        id: true,
        serialNumber: true,
        device: { select: { id: true, name: true } },
      },
    });
    if (serial) {
      if (!bookedDeviceIds.has(serial.device.id)) {
        return { ok: false, reason: "NOT_IN_PROJECT" };
      }
      await prisma.packingScan.create({
        data: {
          projectId: project.id,
          deviceId: serial.device.id,
          deviceSerialId: serial.id,
          scannedCode: code,
        },
      });
      revalidatePath(`/scan/${token}`);
      revalidatePath(`/projects/${project.id}`);
      return {
        ok: true,
        kind: "DEVICE",
        name: serial.device.name,
        code,
        serial: serial.serialNumber,
      };
    }

    return { ok: false, reason: "UNKNOWN_CODE" };
  });
}

/** Position der digitalen Packliste, die per Klick abgehakt werden kann. */
export type PackTarget =
  | { kind: "PACK"; packUnitId: string }
  | { kind: "LOOSE"; deviceId: string }
  | { kind: "CABLE"; cableId: string };

/**
 * Hakt eine Position der digitalen Packliste per Klick ab bzw. nimmt einen
 * Haken wieder zurück — Alternative zum Scannen des QR-Codes. Kabel tragen
 * gar keinen Code und gehen nur so. Der Eintrag ist ein ganz normaler
 * PackingScan mit `scannedCode` = "MANUELL".
 * Auth erfolgt rein über den Token im Path-Param (wie beim Scannen).
 *
 * `delta` = +1 (abhaken) oder -1 (letzten Haken entfernen).
 */
export async function togglePackedItemWithToken(
  token: string,
  target: PackTarget,
  delta: 1 | -1
) {
  return guard(async () => {
    if (!token) return { ok: false };

    const project = await prisma.project.findFirst({
      where: { packToken: token, deletedAt: null },
      select: {
        id: true,
        assignments: { select: { deviceId: true } },
        cableAssignments: { select: { cableId: true, quantity: true } },
      },
    });
    if (!project) return { ok: false };

    // Nur Positionen, die zum Projekt gehören, sind abhakbar — gleiche Regeln
    // wie beim Scannen. Scans gehören immer zu genau einem der drei Felder.
    let where: { packUnitId: string } | { deviceId: string } | { cableId: string };
    if (target.kind === "PACK") {
      const bookedDeviceIds = new Set(project.assignments.map((a) => a.deviceId));
      const pu = await prisma.packUnit.findUnique({
        where: { id: target.packUnitId },
        select: { items: { select: { deviceId: true } } },
      });
      if (!pu || !pu.items.some((i) => bookedDeviceIds.has(i.deviceId))) {
        return { ok: false };
      }
      where = { packUnitId: target.packUnitId };
    } else if (target.kind === "LOOSE") {
      if (!project.assignments.some((a) => a.deviceId === target.deviceId)) {
        return { ok: false };
      }
      where = { deviceId: target.deviceId };
    } else {
      const cableAssignments = project.cableAssignments.filter(
        (a) => a.cableId === target.cableId
      );
      if (cableAssignments.length === 0) return { ok: false };
      if (delta === 1) {
        // Nicht über den Bedarf hinaus abhaken.
        const required = cableAssignments.reduce((s, a) => s + a.quantity, 0);
        const done = await prisma.packingScan.count({
          where: { projectId: project.id, cableId: target.cableId },
        });
        if (done >= required) return { ok: false };
      }
      where = { cableId: target.cableId };
    }

    if (delta === 1) {
      await prisma.packingScan.create({
        data: { projectId: project.id, ...where, scannedCode: "MANUELL" },
      });
    } else {
      const last = await prisma.packingScan.findFirst({
        where: { projectId: project.id, ...where },
        orderBy: { scannedAt: "desc" },
        select: { id: true },
      });
      if (!last) return { ok: false };
      await prisma.packingScan.delete({ where: { id: last.id } });
    }

    revalidatePath(`/scan/${token}`);
    revalidatePath(`/projects/${project.id}`);
    return { ok: true };
  });
}

/**
 * Setzt alle PackingScans vom Public-Endpoint aus zurück (Auth via Token).
 */
export async function resetPackingScansWithToken(
  token: string
) {
  return guard(async () => {
    const project = await prisma.project.findFirst({
      where: { packToken: token, deletedAt: null },
      select: { id: true },
    });
    if (!project) return { ok: false };
    await prisma.packingScan.deleteMany({ where: { projectId: project.id } });
    revalidatePath(`/scan/${token}`);
    revalidatePath(`/projects/${project.id}`);
    return { ok: true };
  });
}

/**
 * Löscht einen Einzelscan vom Public-Endpoint (Auth via Token).
 */
export async function deletePackingScanWithToken(
  token: string,
  scanId: string
) {
  return guard(async () => {
    const project = await prisma.project.findFirst({
      where: { packToken: token, deletedAt: null },
      select: { id: true },
    });
    if (!project) return { ok: false };
    await prisma.packingScan.deleteMany({
      where: { id: scanId, projectId: project.id },
    });
    revalidatePath(`/scan/${token}`);
    revalidatePath(`/projects/${project.id}`);
    return { ok: true };
  });
}
