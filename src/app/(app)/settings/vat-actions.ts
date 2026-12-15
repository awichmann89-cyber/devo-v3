"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_ADMIN } from "@/lib/auth-helpers";
import { UserError, guard } from "@/lib/action-result";

const ruleSchema = z.object({
  fromYear: z.coerce.number().int().min(2015).max(2100),
  interval: z.enum(["MONTH", "QUARTER"]),
  extension: z.boolean(),
});

/**
 * Für Jahre mit bereits abgegebenen Voranmeldungen darf sich der Rhythmus
 * nicht mehr ändern — die abgegebenen Zeiträume passten sonst nicht mehr.
 */
async function assertNoFiledReturns(fromYear: number) {
  const filed = await prisma.vatReturn.count({
    where: { periodStart: { gte: `${fromYear}-01-01` } },
  });
  if (filed > 0) {
    throw new UserError(
      `Ab ${fromYear} sind schon Voranmeldungen abgegeben — der Rhythmus lässt sich dafür nicht mehr ändern.`
    );
  }
}

function revalidate() {
  revalidatePath("/settings");
  revalidatePath("/finances/tax");
}

export async function saveVatRule(input: unknown) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const data = ruleSchema.parse(input);
    await assertNoFiledReturns(data.fromYear);
    await prisma.vatPeriodRule.upsert({
      where: { fromYear: data.fromYear },
      create: data,
      update: { interval: data.interval, extension: data.extension },
    });
    revalidate();
  });
}

export async function deleteVatRule(id: string) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const rule = await prisma.vatPeriodRule.findUnique({
      where: { id },
      select: { fromYear: true },
    });
    if (!rule) return;
    await assertNoFiledReturns(rule.fromYear);
    await prisma.vatPeriodRule.delete({ where: { id } });
    revalidate();
  });
}
