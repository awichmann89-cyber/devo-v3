import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_WRITE } from "@/lib/auth-helpers";
import { InvoiceDetail } from "./invoice-detail";
import { INCOMING_INVOICE_INCLUDE, toIncomingInvoiceVM } from "../vm";
import { loadPaymentOptions, loadSupplierOptions } from "../data";

export default async function IncomingInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requireAuth();
  const { id } = await params;

  const [invoice, options, suppliers, persons] = await Promise.all([
    prisma.incomingInvoice.findUnique({
      where: { id },
      include: INCOMING_INVOICE_INCLUDE,
    }),
    loadPaymentOptions(),
    loadSupplierOptions(),
    prisma.person.findMany({
      where: { employmentType: "FREELANCER" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);
  if (!invoice) notFound();

  return (
    <InvoiceDetail
      // Nach dem Speichern liefert der Server frische Daten — der Key setzt
      // das Formular dann auf den gespeicherten Stand zurück.
      key={`${invoice.id}-${invoice.updatedAt.getTime()}`}
      invoice={toIncomingInvoiceVM(invoice)}
      suppliers={suppliers}
      persons={persons}
      accounts={options.accounts}
      methods={options.methods}
      canWrite={hasRole(session.user.role, CAN_WRITE)}
    />
  );
}
