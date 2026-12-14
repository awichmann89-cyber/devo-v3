import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-helpers";
import { SuppliersTable } from "./suppliers-table";

export default async function SuppliersPage() {
  await requireAuth();

  const [suppliers, persons] = await Promise.all([
    prisma.supplier.findMany({
      include: {
        _count: { select: { invoices: true } },
        person: { select: { name: true } },
      },
      orderBy: { name: "asc" },
    }),
    // Nur Freelancer stellen Rechnungen — Mitarbeiter und Minijobber laufen
    // über die Lohnabrechnung.
    prisma.person.findMany({
      where: { employmentType: "FREELANCER" },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const rows = suppliers.map((s) => ({
    id: s.id,
    name: s.name,
    contactPerson: s.contactPerson,
    email: s.email,
    phone: s.phone,
    address: s.address,
    iban: s.iban,
    bic: s.bic,
    vatId: s.vatId,
    country: s.country,
    defaultCostKind: s.defaultCostKind,
    paymentTermDays: s.paymentTermDays,
    personId: s.personId,
    personName: s.person?.name ?? null,
    notes: s.notes,
    invoiceCount: s._count.invoices,
  }));

  return <SuppliersTable suppliers={rows} persons={persons} />;
}
