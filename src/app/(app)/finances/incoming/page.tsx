import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_WRITE } from "@/lib/auth-helpers";
import { IncomingTable } from "./incoming-table";
import { INCOMING_INVOICE_INCLUDE, toIncomingInvoiceVM } from "./vm";
import { loadInboundNotices, loadPaymentOptions } from "./data";
import { inboxAddress } from "@/lib/incoming-invoices";
import { getSetting } from "@/lib/settings";

export default async function IncomingInvoicesPage() {
  const session = await requireAuth();

  const [invoices, options, notices, displayAddress] = await Promise.all([
    prisma.incomingInvoice.findMany({
      include: INCOMING_INVOICE_INCLUDE,
      // Neueste Eingänge oben — dort steht, was als Nächstes zu tun ist.
      orderBy: [{ receivedAt: "desc" }, { docNumber: "desc" }],
    }),
    loadPaymentOptions(),
    loadInboundNotices(),
    getSetting("invoiceInboxDisplayAddress"),
  ]);
  // Gezeigt wird die eingestellte Adresse (z.B. eine Weiterleitung); empfangen
  // wird immer über INVOICE_INBOX_ADDRESS. Ohne Empfang keine Anzeige.
  const receiving = inboxAddress();

  return (
    <IncomingTable
      rows={invoices.map((inv) => toIncomingInvoiceVM(inv))}
      accounts={options.accounts}
      methods={options.methods}
      inboxAddress={receiving ? displayAddress || receiving : null}
      inboundNotices={notices}
      canWrite={hasRole(session.user.role, CAN_WRITE)}
    />
  );
}
