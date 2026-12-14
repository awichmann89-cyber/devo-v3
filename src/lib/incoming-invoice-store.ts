import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Anlegen von Eingangsrechnungen — gemeinsam genutzt vom Upload in der App
 * und vom Postfach-Webhook.
 */

/**
 * Nächste Belegnummer „ER-JAHR-NNNN". Die Nummer wird aus dem höchsten
 * vorhandenen Eintrag des Jahres abgeleitet; zwei gleichzeitige Eingänge können
 * dieselbe Nummer ziehen — der Unique-Index fängt das ab und
 * `createIncomingInvoice` versucht es erneut.
 */
async function nextDocNumber(offset = 0): Promise<string> {
  const prefix = `ER-${new Date().getFullYear()}-`;
  const last = await prisma.incomingInvoice.findFirst({
    where: { docNumber: { startsWith: prefix } },
    orderBy: { docNumber: "desc" },
    select: { docNumber: true },
  });
  const lastSeq = last ? Number(last.docNumber.slice(prefix.length)) || 0 : 0;
  return `${prefix}${String(lastSeq + 1 + offset).padStart(4, "0")}`;
}

export async function createIncomingInvoice(
  data: Omit<Prisma.IncomingInvoiceUncheckedCreateInput, "docNumber">
): Promise<{ id: string; docNumber: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const docNumber = await nextDocNumber(attempt);
    try {
      return await prisma.incomingInvoice.create({
        data: { ...data, docNumber },
        select: { id: true, docNumber: true },
      });
    } catch (e) {
      const isDocNumberClash =
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002" &&
        Array.isArray(e.meta?.target) &&
        e.meta.target.includes("docNumber");
      if (!isDocNumberClash) throw e;
    }
  }
  throw new Error("Belegnummer konnte nicht vergeben werden — bitte erneut versuchen.");
}
