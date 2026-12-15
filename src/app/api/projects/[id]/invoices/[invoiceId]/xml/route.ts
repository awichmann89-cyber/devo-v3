import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { auth } from "@/auth";
import { buildInvoiceXml } from "@/lib/invoice-xml";

/**
 * E-Rechnung (XML nach EN 16931 / XRechnung) zu einer Ausgangsrechnung.
 * Fehlen Pflichtangaben, antwortet die Route mit 422 und der Liste dessen,
 * was noch einzutragen ist — eine ungültige Datei wird nie ausgeliefert.
 */
export async function GET(
  _req: Request,
  props: { params: Promise<{ id: string; invoiceId: string }> }
) {
  const session = await auth();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });

  const { id, invoiceId } = await props.params;
  const authCheck = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: { projectId: true },
  });
  if (!authCheck || authCheck.projectId !== id) {
    return new NextResponse("Not found", { status: 404 });
  }

  const built = await buildInvoiceXml(invoiceId);
  if (!built) return new NextResponse("Not found", { status: 404 });
  if (!built.ok) {
    return NextResponse.json({ missing: built.missing }, { status: 422 });
  }

  return new NextResponse(built.xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="invoice.xml"; filename*=UTF-8''${encodeURIComponent(built.filename)}`,
      "X-E-Invoice-Profile": built.profile,
      "X-E-Invoice-Hints": encodeURIComponent(built.hints.join(", ")),
    },
  });
}
