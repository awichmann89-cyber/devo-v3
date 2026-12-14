import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_WRITE } from "@/lib/auth-helpers";
import { IncomingTable } from "./incoming-table";
import { INCOMING_INVOICE_INCLUDE, toIncomingInvoiceVM } from "./vm";
import { loadInboundNotices, loadPaymentOptions } from "./data";
import { inboxAddress } from "@/lib/incoming-invoices";

export default async function IncomingInvoicesPage() {
  const session = await requireAuth();

  const [invoices, options, notices] = await Promise.all([
    prisma.incomingInvoice.findMany({
      include: INCOMING_INVOICE_INCLUDE,
      // Neueste Eingänge oben — dort steht, was als Nächstes zu tun ist.
      orderBy: [{ receivedAt: "desc" }, { docNumber: "desc" }],
    }),
    loadPaymentOptions(),
    loadInboundNotices(),
  ]);

  return (
    <IncomingTable
      rows={invoices.map((inv) => toIncomingInvoiceVM(inv))}
      accounts={options.accounts}
      methods={options.methods}
      inboxAddress={inboxAddress()}
      inboundNotices={notices}
      canWrite={hasRole(session.user.role, CAN_WRITE)}
    />
  );
}
