"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { personSchema } from "@/lib/validators";
import { Prisma } from "@prisma/client";
import { UserError, guard } from "@/lib/action-result";

/** P2002 nach betroffenem Unique-Constraint in eine deutsche Meldung übersetzen. */
function personUniqueError(err: unknown): Error | null {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") {
    return null;
  }
  const target = String(err.meta?.target ?? "");
  if (target.includes("userId")) {
    return new Error("Dieser Cratel-Account ist bereits mit einer anderen Person verknüpft.");
  }
  return new Error("Eine Person mit diesem Namen existiert bereits.");
}

export async function createPerson(input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = personSchema.parse(input);
    try {
      const created = await prisma.person.create({
        data: {
          name: data.name.trim(),
          employmentType: data.employmentType,
          email: data.email || null,
          phone: data.phone || null,
          address: data.address || null,
          notes: data.notes || null,
          active: data.active,
          hourlyWage: data.hourlyWage ?? null,
          defaultDayRate: data.defaultDayRate ?? null,
          userId: data.userId || null,
        },
        select: { id: true },
      });
      revalidatePath("/persons");
      return created;
    } catch (err) {
      throw personUniqueError(err) ?? err;
    }
  });
}

export async function updatePerson(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = personSchema.parse(input);
    try {
      await prisma.person.update({
        where: { id },
        data: {
          name: data.name.trim(),
          employmentType: data.employmentType,
          email: data.email || null,
          phone: data.phone || null,
          address: data.address || null,
          notes: data.notes || null,
          active: data.active,
          hourlyWage: data.hourlyWage ?? null,
          defaultDayRate: data.defaultDayRate ?? null,
          userId: data.userId || null,
        },
        select: { id: true },
      });
      revalidatePath("/persons");
      revalidatePath(`/persons/${id}`);
      revalidatePath("/calendar");
    } catch (err) {
      throw personUniqueError(err) ?? err;
    }
  });
}

export async function deletePerson(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    // Personen mit Einsätzen, erfassten Zeiten oder Fahrer-Einträgen nur
    // deaktivieren — Historie (Lohn-Belege!) bleibt erhalten. Restrict-FKs sind
    // der DB-Backstop; der Fahrer-Verweis hängt per SetNull und wäre sonst
    // still weg.
    const [assignmentCount, timeEntryCount, drivenCount] = await Promise.all([
      prisma.personAssignment.count({ where: { personId: id } }),
      prisma.timeEntry.count({ where: { personId: id } }),
      prisma.vehicleAssignment.count({ where: { driverId: id } }),
    ]);
    if (assignmentCount + timeEntryCount + drivenCount > 0) {
      await prisma.person.update({
        where: { id },
        data: { active: false },
        select: { id: true },
      });
      revalidatePath("/persons");
      return { deactivated: true };
    }
    await prisma.person.delete({ where: { id } });
    revalidatePath("/persons");
    return { deactivated: false };
  });
}

export async function togglePersonActive(id: string, active: boolean) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    await prisma.person.update({
      where: { id },
      data: { active },
      select: { id: true },
    });
    revalidatePath("/persons");
    revalidatePath(`/persons/${id}`);
  });
}

/**
 * Erzeugt oder liefert den persönlichen Token einer Person. Er speist BEIDE
 * Public-URLs: den ICS-Feed (/api/calendar/person.ics?token=…) und die
 * Zeiterfassungs-Seite (/einsatz/[token]). Lazy wie Project.packToken.
 */
export async function getOrCreatePersonToken(personId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const person = await prisma.person.findUnique({
      where: { id: personId },
      select: { personalToken: true },
    });
    if (!person) throw new UserError("Person nicht gefunden");
    if (person.personalToken) return person.personalToken;

    const fresh = crypto.randomUUID().replace(/-/g, "");
    await prisma.person.update({
      where: { id: personId },
      data: { personalToken: fresh },
    });
    return fresh;
  });
}

/**
 * Erzeugt einen neuen Token (z.B. wenn der Link rumgereicht wurde).
 * Achtung: invalidiert Kalender-Abo UND Zeiterfassungs-Link gleichzeitig.
 */
export async function regeneratePersonToken(personId: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const fresh = crypto.randomUUID().replace(/-/g, "");
    await prisma.person.update({
      where: { id: personId },
      data: { personalToken: fresh },
    });
    revalidatePath(`/persons/${personId}`);
    return fresh;
  });
}
