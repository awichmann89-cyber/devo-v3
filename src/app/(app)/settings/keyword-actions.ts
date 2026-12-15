"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_ADMIN } from "@/lib/auth-helpers";
import { guard } from "@/lib/action-result";

const ruleSchema = z.object({
  phrase: z
    .string()
    .trim()
    .min(3, "Das Schlagwort braucht mindestens 3 Zeichen.")
    .max(120, "Das Schlagwort ist zu lang."),
  label: z
    .string()
    .trim()
    .min(1, "Bitte einen Hinweis angeben.")
    .max(60, "Der Hinweis ist zu lang (höchstens 60 Zeichen)."),
});

export async function saveMailKeywordRule(id: string | null, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const data = ruleSchema.parse(input);
    if (id) await prisma.mailKeywordRule.update({ where: { id }, data });
    else await prisma.mailKeywordRule.create({ data });
    revalidatePath("/settings");
  });
}

export async function setMailKeywordRuleActive(id: string, active: boolean) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    await prisma.mailKeywordRule.update({ where: { id }, data: { active } });
    revalidatePath("/settings");
  });
}

/** Bereits vergebene Hinweise an Belegen bleiben stehen. */
export async function deleteMailKeywordRule(id: string) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    await prisma.mailKeywordRule.delete({ where: { id } });
    revalidatePath("/settings");
  });
}
