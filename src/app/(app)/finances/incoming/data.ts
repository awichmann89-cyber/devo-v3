import { prisma } from "@/lib/prisma";
import type {
  AllocationProjectOption,
  AllocationSuggestion,
  InboundEmailNoticeVM,
  PaymentAccountOption,
  PaymentMethodOption,
  SupplierOption,
} from "./vm";

/** Lädt die Auswahllisten, die Liste, Detailseite und Zahllauf gemeinsam brauchen. */
export async function loadPaymentOptions(): Promise<{
  accounts: PaymentAccountOption[];
  methods: PaymentMethodOption[];
}> {
  const [accounts, methods] = await Promise.all([
    prisma.paymentAccount.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, kind: true, isDefault: true },
    }),
    prisma.paymentMethod.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true },
    }),
  ]);
  return { accounts, methods };
}

export async function loadSupplierOptions(): Promise<SupplierOption[]> {
  return prisma.supplier.findMany({
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      iban: true,
      defaultCostKind: true,
      paymentTermDays: true,
      country: true,
    },
  });
}

/** Projekte für die Zuordnungs-Auswahl — neueste zuerst, ohne stornierte. */
export async function loadAllocationProjects(): Promise<AllocationProjectOption[]> {
  const projects = await prisma.project.findMany({
    where: { deletedAt: null, status: { not: "CANCELLED" } },
    orderBy: { planningStart: "desc" },
    select: {
      id: true,
      name: true,
      planningStart: true,
      customer: { select: { name: true } },
      invoices: {
        where: { kind: "INVOICE" },
        orderBy: { date: "asc" },
        select: { id: true, number: true, isPrepayment: true },
      },
    },
  });
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    customerName: p.customer?.name ?? null,
    planningStart: p.planningStart.toISOString(),
    invoices: p.invoices,
  }));
}

/** Wie weit zurück geplante Kosten noch als Vorschlag taugen. */
const SUGGESTION_LOOKBACK_DAYS = 365;

/**
 * Vorschläge für die Zuordnung einer Rechnung: Projekte, in denen dieser
 * Lieferant als Vermieter einer Zumietung steht oder — wenn er mit einer
 * Person verknüpft ist — als Freelancer eingeplant war. Was durch andere
 * Rechnungen desselben Lieferanten schon gedeckt ist, fällt weg.
 */
export async function loadAllocationSuggestions(invoice: {
  id: string;
  supplierId: string | null;
  invoiceDate: Date | null;
  receivedAt: Date;
}): Promise<AllocationSuggestion[]> {
  if (!invoice.supplierId) return [];
  const supplier = await prisma.supplier.findUnique({
    where: { id: invoice.supplierId },
    select: { name: true, personId: true },
  });
  if (!supplier) return [];

  const anchor = invoice.invoiceDate ?? invoice.receivedAt;
  const since = new Date(anchor.getTime() - SUGGESTION_LOOKBACK_DAYS * 86_400_000);
  const projectWhere = {
    deletedAt: null,
    status: { not: "CANCELLED" as const },
    planningEnd: { gte: since },
  };

  const [subhires, assignments, others] = await Promise.all([
    prisma.projectSubhire.findMany({
      where: {
        supplier: { equals: supplier.name, mode: "insensitive" },
        project: projectWhere,
      },
      select: {
        quantity: true,
        unitCost: true,
        project: { select: { id: true, name: true, planningEnd: true } },
      },
    }),
    supplier.personId
      ? prisma.personAssignment.findMany({
          where: { personId: supplier.personId, project: projectWhere },
          select: {
            agreedRate: true,
            project: { select: { id: true, name: true, planningEnd: true } },
          },
        })
      : Promise.resolve([]),
    // Was andere Rechnungen dieses Lieferanten schon abdecken.
    prisma.costAllocation.findMany({
      where: {
        projectId: { not: null },
        incomingInvoiceId: { not: invoice.id },
        incomingInvoice: { supplierId: invoice.supplierId, status: { not: "REJECTED" } },
      },
      select: { projectId: true, costKind: true, amountNet: true },
    }),
  ]);

  type Agg = AllocationSuggestion & { count: number; end: Date; unknown: boolean };
  const byKey = new Map<string, Agg>();
  const add = (
    project: { id: string; name: string; planningEnd: Date },
    costKind: "SUBHIRE" | "FREELANCER",
    amount: number | null
  ) => {
    const key = `${project.id}:${costKind}`;
    const agg =
      byKey.get(key) ??
      ({
        projectId: project.id,
        projectName: project.name,
        costKind,
        reason: "",
        planned: 0,
        alreadyAllocated: 0,
        count: 0,
        end: project.planningEnd,
        unknown: false,
      } satisfies Agg);
    agg.count += 1;
    if (amount === null) agg.unknown = true;
    else agg.planned = (agg.planned ?? 0) + amount;
    byKey.set(key, agg);
  };
  for (const s of subhires) add(s.project, "SUBHIRE", Number(s.unitCost) * s.quantity);
  for (const a of assignments) {
    add(a.project, "FREELANCER", a.agreedRate !== null ? Number(a.agreedRate) : null);
  }
  for (const o of others) {
    const agg = byKey.get(`${o.projectId}:${o.costKind}`);
    if (agg) agg.alreadyAllocated += Number(o.amountNet);
  }

  return [...byKey.values()]
    .filter((a) => a.unknown || (a.planned ?? 0) - a.alreadyAllocated >= 0.01)
    .sort(
      (a, b) =>
        Math.abs(a.end.getTime() - anchor.getTime()) -
        Math.abs(b.end.getTime() - anchor.getTime())
    )
    .slice(0, 4)
    .map(({ count, end: _end, unknown, ...s }) => ({
      ...s,
      // Fehlt bei einem Einsatz der Satz, ist die Summe unvollständig.
      planned: unknown ? null : s.planned,
      reason:
        s.costKind === "SUBHIRE"
          ? count === 1
            ? "1 geplante Zumietung"
            : `${count} geplante Zumietungen`
          : count === 1
            ? "1 geplanter Einsatz"
            : `${count} geplante Einsätze`,
    }));
}

/** So lange bleiben Mails ohne Beleg in der Hinweisliste stehen. */
const NOTICE_DAYS = 30;

/** Postfach-Mails, aus denen kein Beleg entstand und die niemand ausgeblendet hat. */
export async function loadInboundNotices(): Promise<InboundEmailNoticeVM[]> {
  const mails = await prisma.inboundEmail.findMany({
    where: {
      status: { in: ["NO_ATTACHMENT", "FAILED"] },
      dismissedAt: null,
      receivedAt: { gte: new Date(Date.now() - NOTICE_DAYS * 86_400_000) },
    },
    orderBy: { receivedAt: "desc" },
    take: 20,
  });
  return mails.map((n) => ({
    id: n.id,
    fromAddress: n.fromAddress,
    subject: n.subject,
    receivedAt: n.receivedAt.toISOString(),
    failed: n.status === "FAILED",
    note: n.note,
  }));
}
