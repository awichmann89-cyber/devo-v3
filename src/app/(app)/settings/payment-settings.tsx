"use client";

import { useEffect, useState, useTransition } from "react";
import type { PaymentAccountKind } from "@prisma/client";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Eye, EyeOff, Loader2, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast";
import { PAYMENT_ACCOUNT_KIND_ORDER, paymentAccountKindLabel } from "@/lib/labels";
import {
  deletePaymentAccount,
  deletePaymentMethod,
  savePaymentAccount,
  savePaymentMethod,
  setDefaultPaymentAccount,
  setPaymentAccountActive,
  setPaymentMethodActive,
} from "./payment-actions";
import { unwrap } from "@/lib/action-result";

export interface PaymentAccountVM {
  id: string;
  name: string;
  kind: PaymentAccountKind;
  identifier: string | null;
  active: boolean;
  isDefault: boolean;
}

export interface PaymentMethodVM {
  id: string;
  name: string;
  active: boolean;
}

// ---------- Zahlungskonten ----------

export function PaymentAccountsCard({ accounts }: { accounts: PaymentAccountVM[] }) {
  // undefined = Dialog zu, null = neues Konto, sonst das zu bearbeitende.
  const [editing, setEditing] = useState<PaymentAccountVM | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<PaymentAccountVM | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<void>, failed: string) {
    startTransition(async () => {
      try {
        await action();
      } catch (e) {
        toastError(e, failed);
      }
    });
  }

  function onDelete() {
    if (!deleting) return;
    const target = deleting;
    run(async () => {
      const { deactivated } = unwrap(await deletePaymentAccount(target.id));
      if (deactivated) {
        toast.info(`${target.name} wurde schon benutzt — auf inaktiv gesetzt`);
      } else {
        toast.success("Konto gelöscht");
      }
      setDeleting(null);
    }, "Löschen");
  }

  return (
    <div className="space-y-3">
      <Table density="comfortable">
        <TableHeader>
          <TableRow>
            <TableHead>Konto</TableHead>
            <TableHead>Art</TableHead>
            <TableHead>Kennung</TableHead>
            <TableHead className="w-[150px]"></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.length === 0 && (
            <TableEmpty colSpan={4} hasData={false} entity="Konten" />
          )}
          {accounts.map((a) => (
            <TableRow key={a.id} className={a.active ? undefined : "opacity-60"}>
              <TableCell className="font-medium">
                <span className="flex flex-wrap items-center gap-2">
                  {a.name}
                  {a.isDefault && <Badge>Standard</Badge>}
                  {!a.active && <Badge variant="outline">Inaktiv</Badge>}
                </span>
              </TableCell>
              <TableCell>
                <Badge variant={a.kind === "PRIVATE" ? "warning" : "outline"}>
                  {paymentAccountKindLabel(a.kind)}
                </Badge>
              </TableCell>
              <TableCell className="num text-muted-foreground">
                {a.identifier ?? "—"}
              </TableCell>
              <TableCell>
                <RowActions density="comfortable">
                  {!a.isDefault && a.active && (
                    <RowAction
                      icon={Star}
                      label="Als Standard festlegen"
                      disabled={pending}
                      onClick={() =>
                        run(async () => {
                          unwrap(await setDefaultPaymentAccount(a.id));
                          toast.success(`${a.name} ist jetzt Standard`);
                        }, "Speichern")
                      }
                    />
                  )}
                  <RowAction
                    icon={a.active ? EyeOff : Eye}
                    label={a.active ? "Deaktivieren" : "Aktivieren"}
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        unwrap(await setPaymentAccountActive(a.id, !a.active));
                        toast.success(a.active ? "Konto deaktiviert" : "Konto aktiviert");
                      }, "Speichern")
                    }
                  />
                  <RowAction icon={Pencil} label="Bearbeiten" onClick={() => setEditing(a)} />
                  <RowAction
                    icon={Trash2}
                    label="Löschen"
                    destructive
                    disabled={pending}
                    onClick={() => setDeleting(a)}
                  />
                </RowActions>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="flex justify-end">
        <Button variant="outline" onClick={() => setEditing(null)}>
          <Plus className="h-4 w-4" /> Konto anlegen
        </Button>
      </div>

      <AccountDialog account={editing} onClose={() => setEditing(undefined)} />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Konto löschen?"
        description={
          deleting && (
            <>
              <strong>{deleting.name}</strong> wird gelöscht. Wurde über das Konto schon
              eine Rechnung bezahlt, bleibt es als Nachweis erhalten und wird nur
              deaktiviert.
            </>
          )
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={onDelete}
      />
    </div>
  );
}

function AccountDialog({
  account,
  onClose,
}: {
  account: PaymentAccountVM | null | undefined;
  onClose: () => void;
}) {
  const open = account !== undefined;
  const isEdit = !!account;
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PaymentAccountKind>("BANK");
  const [identifier, setIdentifier] = useState("");
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (open) {
      setName(account?.name ?? "");
      setKind(account?.kind ?? "BANK");
      setIdentifier(account?.identifier ?? "");
    }
  }, [open, account]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        unwrap(await savePaymentAccount(account?.id ?? null, { name, kind, identifier }));
        toast.success(isEdit ? "Konto aktualisiert" : "Konto angelegt");
        onClose();
      } catch (err) {
        toastError(err, "Speichern");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Konto bearbeiten" : "Konto anlegen"}</DialogTitle>
          <DialogDescription>
            Konto, von dem Eingangsrechnungen bezahlt werden. Wird beim Bezahlen
            ausgewählt und im Export ausgewiesen.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="pa-name">Name</Label>
            <Input
              id="pa-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="z.B. Geschäftskonto Sparkasse"
              required
              autoFocus
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="pa-kind">Art</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as PaymentAccountKind)}>
                <SelectTrigger id="pa-kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAYMENT_ACCOUNT_KIND_ORDER.map((k) => (
                    <SelectItem key={k} value={k}>
                      {paymentAccountKindLabel(k)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pa-identifier">Kennung (optional)</Label>
              <Input
                id="pa-identifier"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="z.B. DE12 … 4471"
              />
            </div>
          </div>
          {kind === "PRIVATE" && (
            <p className="text-xs text-muted-foreground">
              „Privat ausgelegt“ kennzeichnet Zahlungen aus eigener Tasche, die noch
              erstattet werden müssen.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {isEdit ? "Speichern" : "Anlegen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Zahlungswege ----------

export function PaymentMethodsCard({ methods }: { methods: PaymentMethodVM[] }) {
  const [editing, setEditing] = useState<PaymentMethodVM | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<PaymentMethodVM | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<void>, failed: string) {
    startTransition(async () => {
      try {
        await action();
      } catch (e) {
        toastError(e, failed);
      }
    });
  }

  function onDelete() {
    if (!deleting) return;
    const target = deleting;
    run(async () => {
      const { deactivated } = unwrap(await deletePaymentMethod(target.id));
      if (deactivated) {
        toast.info(`${target.name} wurde schon benutzt — auf inaktiv gesetzt`);
      } else {
        toast.success("Zahlungsweg gelöscht");
      }
      setDeleting(null);
    }, "Löschen");
  }

  return (
    <div className="space-y-3">
      <Table density="comfortable">
        <TableHeader>
          <TableRow>
            <TableHead>Zahlungsweg</TableHead>
            <TableHead className="w-[112px]"></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {methods.length === 0 && (
            <TableEmpty colSpan={2} hasData={false} entity="Zahlungswege" />
          )}
          {methods.map((m) => (
            <TableRow key={m.id} className={m.active ? undefined : "opacity-60"}>
              <TableCell className="font-medium">
                <span className="flex flex-wrap items-center gap-2">
                  {m.name}
                  {!m.active && <Badge variant="outline">Inaktiv</Badge>}
                </span>
              </TableCell>
              <TableCell>
                <RowActions density="comfortable">
                  <RowAction
                    icon={m.active ? EyeOff : Eye}
                    label={m.active ? "Deaktivieren" : "Aktivieren"}
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        unwrap(await setPaymentMethodActive(m.id, !m.active));
                        toast.success(
                          m.active ? "Zahlungsweg deaktiviert" : "Zahlungsweg aktiviert"
                        );
                      }, "Speichern")
                    }
                  />
                  <RowAction icon={Pencil} label="Bearbeiten" onClick={() => setEditing(m)} />
                  <RowAction
                    icon={Trash2}
                    label="Löschen"
                    destructive
                    disabled={pending}
                    onClick={() => setDeleting(m)}
                  />
                </RowActions>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="flex justify-end">
        <Button variant="outline" onClick={() => setEditing(null)}>
          <Plus className="h-4 w-4" /> Zahlungsweg anlegen
        </Button>
      </div>

      <MethodDialog method={editing} onClose={() => setEditing(undefined)} />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Zahlungsweg löschen?"
        description={
          deleting && (
            <>
              <strong>{deleting.name}</strong> wird gelöscht. Wurde er schon bei einer
              Zahlung verwendet, bleibt er als Nachweis erhalten und wird nur
              deaktiviert.
            </>
          )
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={onDelete}
      />
    </div>
  );
}

function MethodDialog({
  method,
  onClose,
}: {
  method: PaymentMethodVM | null | undefined;
  onClose: () => void;
}) {
  const open = method !== undefined;
  const isEdit = !!method;
  const [name, setName] = useState("");
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (open) setName(method?.name ?? "");
  }, [open, method]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        unwrap(await savePaymentMethod(method?.id ?? null, { name }));
        toast.success(isEdit ? "Zahlungsweg aktualisiert" : "Zahlungsweg angelegt");
        onClose();
      } catch (err) {
        toastError(err, "Speichern");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Zahlungsweg bearbeiten" : "Zahlungsweg anlegen"}
          </DialogTitle>
          <DialogDescription>
            Auf welchem Weg bezahlt wurde, z.B. Überweisung oder Lastschrift.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="pm-name">Name</Label>
            <Input
              id="pm-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {isEdit ? "Speichern" : "Anlegen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
