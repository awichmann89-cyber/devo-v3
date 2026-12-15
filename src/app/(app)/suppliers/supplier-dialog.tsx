"use client";

import { useEffect, useState, useTransition } from "react";
import type { CostKind } from "@prisma/client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast";
import { COST_KIND_ORDER, costKindLabel } from "@/lib/labels";
import { formatIban } from "@/lib/company-footer";
import { isValidIban, normalizeIban } from "@/lib/giro-code";
import { joinAddress, splitAddress } from "@/lib/utils";
import { createSupplier, updateSupplier } from "./actions";
import { unwrap } from "@/lib/action-result";

export interface SupplierVM {
  id: string;
  name: string;
  contactPerson: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  iban: string | null;
  bic: string | null;
  vatId: string | null;
  country: string;
  defaultCostKind: CostKind | null;
  paymentTermDays: number | null;
  personId: string | null;
  notes: string | null;
}

interface Props {
  supplier?: SupplierVM;
  /** Freelancer aus dem Personalstamm für die optionale Verknüpfung. */
  persons: { id: string; name: string }[];
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Bei Create: wird mit dem neuen Lieferanten aufgerufen. */
  onCreated?: (supplier: { id: string; name: string }) => void;
  /** Vorbelegung des Namens beim Anlegen aus einer Rechnung heraus. */
  initialName?: string;
}

const NONE = "__none__";

function initialForm(supplier: SupplierVM | undefined, initialName: string) {
  const a = splitAddress(supplier?.address);
  return {
    name: supplier?.name ?? initialName,
    contactPerson: supplier?.contactPerson ?? "",
    email: supplier?.email ?? "",
    phone: supplier?.phone ?? "",
    addressStreet: a.street,
    addressZipCity: a.zipCity,
    iban: supplier?.iban ? formatIban(supplier.iban) : "",
    bic: supplier?.bic ?? "",
    vatId: supplier?.vatId ?? "",
    country: supplier?.country ?? "DE",
    defaultCostKind: (supplier?.defaultCostKind ?? NONE) as CostKind | typeof NONE,
    paymentTermDays:
      supplier?.paymentTermDays != null ? String(supplier.paymentTermDays) : "",
    personId: supplier?.personId ?? NONE,
    notes: supplier?.notes ?? "",
  };
}

export function SupplierDialog({
  supplier,
  persons,
  open: controlledOpen,
  onOpenChange,
  onCreated,
  initialName = "",
}: Props) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const isEdit = !!supplier;

  const [form, setForm] = useState(() => initialForm(supplier, initialName));
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (open) setForm(initialForm(supplier, initialName));
  }, [open, supplier, initialName]);

  const ibanEntered = normalizeIban(form.iban).length > 0;
  const ibanInvalid = ibanEntered && !isValidIban(form.iban);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Der Dialog kann aus der Rechnungs-Detailseite heraus geöffnet werden —
    // das Submit darf nicht in deren Formular hochblubbern.
    e.stopPropagation();
    if (ibanInvalid) return;
    startTransition(async () => {
      try {
        const payload = {
          name: form.name,
          contactPerson: form.contactPerson,
          email: form.email,
          phone: form.phone,
          address: joinAddress(form.addressStreet, form.addressZipCity),
          iban: form.iban,
          bic: form.bic,
          vatId: form.vatId,
          country: form.country.trim().toUpperCase() || "DE",
          defaultCostKind: form.defaultCostKind === NONE ? null : form.defaultCostKind,
          paymentTermDays: form.paymentTermDays === "" ? null : form.paymentTermDays,
          personId: form.personId === NONE ? null : form.personId,
          notes: form.notes,
        };
        if (supplier) {
          unwrap(await updateSupplier(supplier.id, payload));
          toast.success("Lieferant aktualisiert");
        } else {
          const created = unwrap(await createSupplier(payload));
          toast.success("Lieferant angelegt");
          onCreated?.(created);
        }
        setOpen(false);
      } catch (err) {
        toastError(err, "Speichern");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!supplier && controlledOpen === undefined && (
        <DialogTrigger asChild>
          <Button>
            <Plus className="h-4 w-4" /> Lieferant anlegen
          </Button>
        </DialogTrigger>
      )}
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Lieferant bearbeiten" : "Lieferant anlegen"}</DialogTitle>
          <DialogDescription>
            Vermieter, Händler oder Freelancer, von dem Rechnungen eingehen. Die
            Bankverbindung wird für den Überweisungs-QR-Code verwendet.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
          <DialogBody className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sup-name">Name / Firma</Label>
              <Input
                id="sup-name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
                autoFocus
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
              <div className="space-y-2">
                <Label htmlFor="sup-iban">IBAN</Label>
                <Input
                  id="sup-iban"
                  className="num"
                  value={form.iban}
                  onChange={(e) => setForm({ ...form, iban: e.target.value })}
                  onBlur={() =>
                    setForm((f) => ({ ...f, iban: f.iban ? formatIban(f.iban) : "" }))
                  }
                  placeholder="DE12 3456 7890 1234 5678 90"
                  aria-invalid={ibanInvalid}
                />
                {ibanInvalid && (
                  <p className="text-xs text-destructive">
                    IBAN ungültig — bitte Tippfehler prüfen.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="sup-bic">BIC (optional)</Label>
                <Input
                  id="sup-bic"
                  className="num"
                  value={form.bic}
                  onChange={(e) => setForm({ ...form, bic: e.target.value })}
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="sup-kind">Übliche Kostenart</Label>
                <Select
                  value={form.defaultCostKind}
                  onValueChange={(v) =>
                    setForm({ ...form, defaultCostKind: v as CostKind | typeof NONE })
                  }
                >
                  <SelectTrigger id="sup-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>— keine Vorgabe —</SelectItem>
                    {COST_KIND_ORDER.map((k) => (
                      <SelectItem key={k} value={k}>
                        {costKindLabel(k)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="sup-term">Zahlungsziel (Tage)</Label>
                <Input
                  id="sup-term"
                  type="number"
                  min={0}
                  max={365}
                  value={form.paymentTermDays}
                  onChange={(e) => setForm({ ...form, paymentTermDays: e.target.value })}
                  placeholder="z.B. 14"
                />
              </div>
            </div>

            {(persons.length > 0 || form.defaultCostKind === "FREELANCER") && (
              <div className="space-y-2">
                <Label htmlFor="sup-person">Person im Personalstamm</Label>
                <Select
                  value={form.personId}
                  onValueChange={(v) => setForm({ ...form, personId: v })}
                >
                  <SelectTrigger id="sup-person">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>— nicht verknüpft —</SelectItem>
                    {persons.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Nur für Freelancer: verbindet die Rechnungen mit den Einsätzen der
                  Person.
                </p>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="sup-contact">Ansprechpartner</Label>
                <Input
                  id="sup-contact"
                  value={form.contactPerson}
                  onChange={(e) => setForm({ ...form, contactPerson: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sup-email">E-Mail</Label>
                <Input
                  id="sup-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sup-phone">Telefon</Label>
                <Input
                  id="sup-phone"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-[2fr_1fr] gap-4">
                <div className="space-y-2">
                  <Label htmlFor="sup-vat">USt-IdNr.</Label>
                  <Input
                    id="sup-vat"
                    value={form.vatId}
                    onChange={(e) => setForm({ ...form, vatId: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="sup-country">Land</Label>
                  <Input
                    id="sup-country"
                    value={form.country}
                    maxLength={2}
                    onChange={(e) => setForm({ ...form, country: e.target.value })}
                    placeholder="DE"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <Label>Anschrift</Label>
              <Input
                value={form.addressStreet}
                onChange={(e) => setForm({ ...form, addressStreet: e.target.value })}
                placeholder="Straße, Hausnummer"
              />
              <Input
                value={form.addressZipCity}
                onChange={(e) => setForm({ ...form, addressZipCity: e.target.value })}
                placeholder="PLZ, Ort"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="sup-notes">Notizen (intern)</Label>
              <Textarea
                id="sup-notes"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                rows={2}
              />
            </div>
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button type="submit" disabled={pending || ibanInvalid}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {isEdit ? "Speichern" : "Anlegen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
