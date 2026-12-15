"use client";

import { useState, useTransition } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableEmpty } from "@/components/ui/table-empty";
import { RowAction, RowActions } from "@/components/ui/row-actions";
import { Badge } from "@/components/ui/badge";
import { ListCard } from "@/components/layout/list-card";
import { FilterResetButton, FilterSearch } from "@/components/filters/filter-controls";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Mail, Pencil, Phone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { toastBlocked } from "@/lib/toast";
import { useListSearch } from "@/lib/use-list-search";
import { costKindLabel, costKindVariant } from "@/lib/labels";
import { formatIban } from "@/lib/company-footer";
import { SupplierDialog, type SupplierVM } from "./supplier-dialog";
import { deleteSupplier } from "./actions";
import { unwrap } from "@/lib/action-result";

type Row = SupplierVM & { personName: string | null; invoiceCount: number };

export function SuppliersTable({
  suppliers,
  persons,
}: {
  suppliers: Row[];
  persons: { id: string; name: string }[];
}) {
  const [editing, setEditing] = useState<Row | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [search, setSearch] = useListSearch("suppliers");
  const [pending, startTransition] = useTransition();

  const filtered = suppliers.filter((s) => {
    if (!search) return true;
    const q = search.toLowerCase();
    const hay =
      `${s.name} ${s.contactPerson ?? ""} ${s.email ?? ""} ${s.iban ?? ""} ${s.personName ?? ""}`.toLowerCase();
    return hay.includes(q);
  });

  function onConfirmDelete() {
    if (!deleting) return;
    const id = deleting.id;
    startTransition(async () => {
      try {
        unwrap(await deleteSupplier(id));
        toast.success("Lieferant gelöscht");
        setDeleting(null);
      } catch (e) {
        toastBlocked(e, "Löschen");
      }
    });
  }

  return (
    <>
      <ListCard
        title="Lieferanten"
        info="Vermieter, Händler und Freelancer, von denen Rechnungen eingehen. Die IBAN wird für den Überweisungs-QR-Code gebraucht. Lieferanten mit Rechnungen können nicht gelöscht werden."
        action={<SupplierDialog persons={persons} />}
        count={{ shown: filtered.length, total: suppliers.length }}
        filters={
          <>
            <FilterSearch
              value={search}
              onChange={setSearch}
              placeholder="Name, Ansprechpartner oder IBAN…"
            />
            {search && <FilterResetButton onClick={() => setSearch("")} />}
          </>
        }
      >
        <Table density="comfortable">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Kostenart</TableHead>
              <TableHead>Kontakt</TableHead>
              <TableHead>IBAN</TableHead>
              <TableHead className="text-right">Zahlungsziel</TableHead>
              <TableHead className="text-right">Rechnungen</TableHead>
              <TableHead className="w-[76px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 && (
              <TableEmpty
                colSpan={7}
                hasData={suppliers.length > 0}
                entity="Lieferanten"
              />
            )}
            {filtered.map((s) => (
              <TableRow key={s.id}>
                <TableCell>
                  <div className="font-medium">{s.name}</div>
                  {s.personName && (
                    <div className="text-xs text-muted-foreground">
                      Personalstamm: {s.personName}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  {s.defaultCostKind ? (
                    <Badge variant={costKindVariant(s.defaultCostKind)}>
                      {costKindLabel(s.defaultCostKind)}
                    </Badge>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    {s.email && (
                      <a
                        href={`mailto:${s.email}`}
                        className="flex items-center gap-1 hover:underline"
                      >
                        <Mail className="h-3 w-3 text-muted-foreground" />
                        <span className="truncate">{s.email}</span>
                      </a>
                    )}
                    {s.phone && (
                      <a
                        href={`tel:${s.phone}`}
                        className="flex items-center gap-1 hover:underline"
                      >
                        <Phone className="h-3 w-3 text-muted-foreground" />
                        <span>{s.phone}</span>
                      </a>
                    )}
                    {!s.email && !s.phone && (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="num">
                  {s.iban ? (
                    formatIban(s.iban)
                  ) : (
                    <span className="font-sans text-warning">fehlt</span>
                  )}
                </TableCell>
                <TableCell className="num text-right">
                  {s.paymentTermDays != null ? `${s.paymentTermDays} Tage` : "—"}
                </TableCell>
                <TableCell className="num text-right">{s.invoiceCount}</TableCell>
                <TableCell>
                  <RowActions density="comfortable">
                    <RowAction icon={Pencil} label="Bearbeiten" onClick={() => setEditing(s)} />
                    <RowAction
                      icon={Trash2}
                      label={
                        s.invoiceCount > 0
                          ? "Löschen nicht möglich — Lieferant hat Rechnungen"
                          : "Löschen"
                      }
                      destructive
                      disabled={pending || s.invoiceCount > 0}
                      onClick={() => setDeleting(s)}
                    />
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ListCard>

      {editing && (
        <SupplierDialog
          supplier={editing}
          persons={persons}
          open
          onOpenChange={(o) => !o && setEditing(null)}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Lieferant löschen?"
        description={
          deleting && (
            <>
              <strong>{deleting.name}</strong> wird unwiderruflich gelöscht.
            </>
          )
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
