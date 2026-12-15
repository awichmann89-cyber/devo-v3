"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_ADMIN } from "@/lib/auth-helpers";
import { paymentAccountSchema, paymentMethodSchema } from "@/lib/validators";
import { UserError, guard } from "@/lib/action-result";

function revalidate() {
  revalidatePath("/settings");
  revalidatePath("/finances/incoming", "layout");
}

function rethrowUniqueName(e: unknown, what: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    throw new UserError(`${what} mit diesem Namen existiert bereits.`);
  }
  throw e;
}

// ---------- Zahlungskonten ----------

export async function savePaymentAccount(id: string | null, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const parsed = paymentAccountSchema.parse(input);
    const data = {
      name: parsed.name.trim(),
      kind: parsed.kind,
      identifier: parsed.identifier?.trim() || null,
    };
    try {
      if (id) {
        await prisma.paymentAccount.update({ where: { id }, data });
      } else {
        const [count, hasDefault] = await Promise.all([
          prisma.paymentAccount.count(),
          prisma.paymentAccount.count({ where: { isDefault: true, active: true } }),
        ]);
        await prisma.paymentAccount.create({
          // Das erste Konto wird automatisch Standard.
          data: { ...data, sortOrder: count, isDefault: hasDefault === 0 },
        });
      }
    } catch (e) {
      rethrowUniqueName(e, "Ein Konto");
    }
    revalidate();
  });
}

/** Genau ein Konto ist Standard — Vorbelegung beim „Als bezahlt markieren". */
export async function setDefaultPaymentAccount(id: string) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    await prisma.$transaction([
      prisma.paymentAccount.updateMany({ data: { isDefault: false } }),
      prisma.paymentAccount.update({
        where: { id },
        data: { isDefault: true, active: true },
      }),
    ]);
    revalidate();
  });
}

export async function setPaymentAccountActive(id: string, active: boolean) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    await prisma.paymentAccount.update({
      where: { id },
      // Ein deaktiviertes Konto kann nicht Standard bleiben.
      data: active ? { active } : { active, isDefault: false },
    });
    revalidate();
  });
}

/**
 * Löscht ein Konto. Wurde darüber schon bezahlt, bleibt es als Nachweis an den
 * Rechnungen hängen und wird stattdessen deaktiviert.
 */
export async function deletePaymentAccount(
  id: string
) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const used = await prisma.incomingInvoice.count({ where: { paymentAccountId: id } });
    if (used > 0) {
      await prisma.paymentAccount.update({
        where: { id },
        data: { active: false, isDefault: false },
      });
      revalidate();
      return { deactivated: true };
    }
    await prisma.paymentAccount.delete({ where: { id } });
    revalidate();
    return { deactivated: false };
  });
}

// ---------- Zahlungswege ----------

export async function savePaymentMethod(id: string | null, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const name = paymentMethodSchema.parse(input).name.trim();
    try {
      if (id) {
        await prisma.paymentMethod.update({ where: { id }, data: { name } });
      } else {
        const count = await prisma.paymentMethod.count();
        await prisma.paymentMethod.create({ data: { name, sortOrder: count } });
      }
    } catch (e) {
      rethrowUniqueName(e, "Ein Zahlungsweg");
    }
    revalidate();
  });
}

export async function setPaymentMethodActive(id: string, active: boolean) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    await prisma.paymentMethod.update({ where: { id }, data: { active } });
    revalidate();
  });
}

/** Wie beim Konto: benutzte Zahlungswege werden deaktiviert statt gelöscht. */
export async function deletePaymentMethod(
  id: string
) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const used = await prisma.incomingInvoice.count({ where: { paymentMethodId: id } });
    if (used > 0) {
      await prisma.paymentMethod.update({ where: { id }, data: { active: false } });
      revalidate();
      return { deactivated: true };
    }
    await prisma.paymentMethod.delete({ where: { id } });
    revalidate();
    return { deactivated: false };
  });
}
