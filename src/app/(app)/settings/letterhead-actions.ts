"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_ADMIN } from "@/lib/auth-helpers";
import { LetterheadKind } from "@prisma/client";
import { UserError, guard } from "@/lib/action-result";

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

export async function uploadLetterhead(
  kind: LetterheadKind,
  formData: FormData
) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new UserError("Keine Datei ausgewählt.");
    }
    if (file.type !== "application/pdf") {
      throw new UserError("Nur PDF-Dateien sind erlaubt.");
    }
    if (file.size > MAX_BYTES) {
      throw new UserError("Datei zu groß (max. 10 MB).");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    await prisma.letterheadTemplate.upsert({
      where: { kind },
      update: { fileName: file.name, mimeType: file.type, data: buffer },
      create: {
        kind,
        fileName: file.name,
        mimeType: file.type,
        data: buffer,
      },
    });
    revalidatePath("/settings");
  });
}

export async function deleteLetterhead(kind: LetterheadKind) {
  return guard(async () => {
    await requireRole(CAN_ADMIN);
    await prisma.letterheadTemplate.delete({ where: { kind } }).catch(() => null);
    revalidatePath("/settings");
  });
}
