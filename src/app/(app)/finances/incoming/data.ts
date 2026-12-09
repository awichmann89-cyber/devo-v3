import { prisma } from "@/lib/prisma";
import type { PaymentAccountOption, PaymentMethodOption, SupplierOption } from "./vm";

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
