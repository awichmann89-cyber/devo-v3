import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_WRITE } from "@/lib/auth-helpers";
import { InvoiceDetail } from "./invoice-detail";
import { INCOMING_INVOICE_INCLUDE, toIncomingInvoiceVM } from "../vm";
import {
  loadAllocationProjects,
  loadAllocationSuggestions,
  loadPaymentOptions,
  loadSupplierOptions,
} from "../data";

export default async function IncomingInvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await requireAuth();
  const { id } = await params;

  const [invoice, options, suppliers, persons, projects] = await Promise.all([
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
    loadAllocationProjects(),
  ]);
  if (!invoice) notFound();
  const suggestions = await loadAllocationSuggestions(invoice);

  return (
    <InvoiceDetail
      // Das Formular speichert selbst und behält seinen Stand. Neu aufgebaut
      // wird es nur, wenn der Server die Felder ändert: Statuswechsel, Zahlung
      // oder eine (erneute) Erkennung des Belegs.
      key={[
        invoice.id,
        invoice.status,
        invoice.paidAt?.getTime() ?? "",
        invoice.extractionStatus,
        invoice.extractionStartedAt?.getTime() ?? "",
      ].join("-")}
      invoice={toIncomingInvoiceVM(invoice, true)}
      suppliers={suppliers}
      persons={persons}
      projects={projects}
      suggestions={suggestions}
      accounts={options.accounts}
      methods={options.methods}
      canWrite={hasRole(session.user.role, CAN_WRITE)}
    />
  );
}
