import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_WRITE } from "@/lib/auth-helpers";
import { PayRun } from "./pay-run";
import { INCOMING_INVOICE_INCLUDE, toIncomingInvoiceVM } from "../vm";
import { loadPaymentOptions } from "../data";

export default async function PayRunPage() {
  const session = await requireAuth();
  // Der Zahllauf verbucht Zahlungen — ohne Schreibrecht gibt es hier nichts zu tun.
  if (!hasRole(session.user.role, CAN_WRITE)) redirect("/finances/incoming");

  const [invoices, options] = await Promise.all([
    prisma.incomingInvoice.findMany({
      where: { status: "APPROVED", paidAt: null },
      include: INCOMING_INVOICE_INCLUDE,
      // Dringendstes zuerst; Rechnungen ohne Fälligkeit ans Ende.
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { docNumber: "asc" }],
    }),
    loadPaymentOptions(),
  ]);

  return (
    <PayRun
      invoices={invoices.map((inv) => toIncomingInvoiceVM(inv))}
      accounts={options.accounts}
      methods={options.methods}
    />
  );
}
