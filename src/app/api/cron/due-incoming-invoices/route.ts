import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendIncomingInvoicesDueEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

/** So viele Tage vor der Fälligkeit wird erinnert. */
const REMIND_DAYS_AHEAD = 3;

/**
 * Cron-Route: erinnert an geprüfte, unbezahlte Eingangsrechnungen, die
 * überfällig sind oder in den nächsten Tagen fällig werden. Alle Treffer gehen
 * als EINE Sammel-Mail an die Admins der Instanz (Eingangsrechnungen haben —
 * anders als Ausgangsrechnungen — keinen Projekt-Verantwortlichen).
 *
 * Jede Rechnung wird genau einmal gemeldet: `dueNotifiedAt` wird nur bei
 * erfolgreichem Versand gesetzt, sonst versucht es der nächste Lauf erneut.
 * Danach steht sie in der App als fällig bzw. überfällig — eine tägliche
 * Wiederholung wäre nur Rauschen.
 *
 * Auth: Vercel Cron sendet CRON_SECRET als Bearer-Token mit. Ohne gesetztes
 * CRON_SECRET ist die Route gesperrt.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  const horizon = new Date(now.getTime() + REMIND_DAYS_AHEAD * 86_400_000);

  const due = await prisma.incomingInvoice.findMany({
    where: {
      status: "APPROVED",
      paidAt: null,
      dueNotifiedAt: null,
      dueDate: { lte: horizon },
    },
    orderBy: { dueDate: "asc" },
    select: {
      id: true,
      docNumber: true,
      number: true,
      dueDate: true,
      totalGross: true,
      supplier: { select: { name: true } },
    },
  });
  if (due.length === 0) {
    return NextResponse.json({ ok: true, checked: 0, sent: 0 });
  }

  const admins = await prisma.user.findMany({
    where: { role: "ADMIN" },
    select: { email: true },
  });
  const to = admins.map((a) => a.email).filter(Boolean);
  if (to.length === 0) {
    console.warn("[cron] Eingangsrechnungen fällig, aber kein Admin mit E-Mail — übersprungen.");
    return NextResponse.json({ ok: true, checked: due.length, sent: 0 });
  }

  // Origin für den Link in der Mail — siehe overdue-invoices/route.ts.
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "")
    .split(",")[0]
    .trim();
  const proto =
    (req.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim() ||
    (host.startsWith("localhost") ? "http" : "https");
  const baseUrl =
    process.env.AUTH_URL?.replace(/\/+$/, "") || (host ? `${proto}://${host}` : null);

  const ok = await sendIncomingInvoicesDueEmail({
    to,
    invoices: due.map((inv) => ({
      docNumber: inv.docNumber,
      supplierName: inv.supplier?.name ?? "Unbekannter Lieferant",
      number: inv.number,
      // Durch den Filter oben nie null.
      dueDate: inv.dueDate!,
      amount: Number(inv.totalGross ?? 0),
    })),
    baseUrl,
  });

  if (ok) {
    await prisma.incomingInvoice.updateMany({
      where: { id: { in: due.map((d) => d.id) } },
      data: { dueNotifiedAt: now },
    });
  }

  return NextResponse.json({ ok: true, checked: due.length, sent: ok ? due.length : 0 });
}
