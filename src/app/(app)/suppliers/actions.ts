"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { supplierSchema } from "@/lib/validators";
import { isValidIban, normalizeIban } from "@/lib/giro-code";
import { UserError, guard } from "@/lib/action-result";

function normalize(input: unknown) {
  const data = supplierSchema.parse(input);
  const iban = normalizeIban(data.iban);
  // Eine falsche IBAN führt direkt zu einer fehlgeleiteten Überweisung —
  // deshalb hier hart ablehnen statt nur warnen.
  if (iban && !isValidIban(iban)) {
    throw new UserError("IBAN ungültig — bitte Tippfehler prüfen.");
  }
  return {
    name: data.name.trim(),
    contactPerson: data.contactPerson?.trim() || null,
    email: data.email?.trim() || null,
    phone: data.phone?.trim() || null,
    address: data.address?.trim() || null,
    iban: iban || null,
    bic: data.bic?.replace(/\s+/g, "").toUpperCase() || null,
    vatId: data.vatId?.replace(/\s+/g, "").toUpperCase() || null,
    country: data.country.toUpperCase(),
    defaultCostKind: data.defaultCostKind ?? null,
    paymentTermDays: data.paymentTermDays ?? null,
    personId: data.personId || null,
    notes: data.notes?.trim() || null,
  };
}

function rethrowUnique(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    const target = Array.isArray(e.meta?.target) ? e.meta.target : [];
    if (target.includes("personId")) {
      throw new UserError("Diese Person ist bereits mit einem anderen Lieferanten verknüpft.");
    }
    throw new UserError("Ein Lieferant mit diesem Namen existiert bereits.");
  }
  throw e;
}

function revalidate() {
  revalidatePath("/suppliers");
  revalidatePath("/finances/incoming", "layout");
}

export async function createSupplier(
  input: unknown
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = normalize(input);
    try {
      const created = await prisma.supplier.create({
        data,
        select: { id: true, name: true },
      });
      revalidate();
      return created;
    } catch (e) {
      rethrowUnique(e);
    }
  });
}

export async function updateSupplier(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = normalize(input);
    try {
      await prisma.supplier.update({ where: { id }, data, select: { id: true } });
      revalidate();
    } catch (e) {
      rethrowUnique(e);
    }
  });
}

export async function deleteSupplier(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const count = await prisma.incomingInvoice.count({ where: { supplierId: id } });
    if (count > 0) {
      throw new UserError(
        `Lieferant hat noch ${count} Eingangsrechnung(en) und kann nicht gelöscht werden.`
      );
    }
    await prisma.supplier.delete({ where: { id } });
    revalidate();
  });
}
