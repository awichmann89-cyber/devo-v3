"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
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
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast";
import { formatCurrency, formatDate } from "@/lib/utils";
import { payableAmount } from "@/lib/incoming-invoices";
import { markIncomingInvoicePaid } from "./actions";
import type {
  IncomingInvoiceVM,
  PaymentAccountOption,
  PaymentMethodOption,
} from "./vm";
import { unwrap } from "@/lib/action-result";

/** Heutiges Datum als YYYY-MM-DD in lokaler Zeit (nicht UTC). */
export function todayInputValue(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Vorbelegung: Standard-Konto bzw. „Überweisung“, sonst der erste Eintrag. */
export function defaultAccountId(accounts: PaymentAccountOption[]): string {
  return (accounts.find((a) => a.isDefault) ?? accounts[0])?.id ?? "";
}
export function defaultMethodId(methods: PaymentMethodOption[]): string {
  return (
    methods.find((m) => m.name.toLowerCase() === "überweisung") ?? methods[0]
  )?.id ?? "";
}

export function MarkPaidDialog({
  invoice,
  accounts,
  methods,
  onClose,
}: {
  /** null = geschlossen. */
  invoice: IncomingInvoiceVM | null;
  accounts: PaymentAccountOption[];
  methods: PaymentMethodOption[];
  onClose: () => void;
}) {
  const [date, setDate] = useState(todayInputValue);
  const [amount, setAmount] = useState("");
  const [accountId, setAccountId] = useState("");
  const [methodId, setMethodId] = useState("");
  const [pending, startTransition] = useTransition();

  const payable = invoice ? payableAmount(invoice) : { amount: null, skonto: false };

  useEffect(() => {
    if (!invoice) return;
    setDate(todayInputValue());
    setAmount(payable.amount !== null ? payable.amount.toFixed(2) : "");
    setAccountId(defaultAccountId(accounts));
    setMethodId(defaultMethodId(methods));
    // Nur beim Öffnen für eine andere Rechnung neu vorbelegen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice?.id]);

  const noOptions = accounts.length === 0 || methods.length === 0;

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!invoice) return;
    const target = invoice;
    startTransition(async () => {
      try {
        unwrap(await markIncomingInvoicePaid(target.id, {
          paidAt: date,
          paidAmount: amount,
          paymentAccountId: accountId,
          paymentMethodId: methodId,
        }));
        toast.success(`${target.docNumber} als bezahlt markiert`);
        onClose();
      } catch (err) {
        toastError(err, "Speichern");
      }
    });
  }

  return (
    <Dialog open={invoice !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Als bezahlt markieren</DialogTitle>
          <DialogDescription>
            {invoice && (
              <>
                {invoice.supplierName ?? "Rechnung"}
                {invoice.number ? ` · ${invoice.number}` : ""} über{" "}
                <strong>{formatCurrency(invoice.totalGross)}</strong> brutto. Wann und
                worüber wurde bezahlt?
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {noOptions ? (
          <p className="text-sm text-muted-foreground">
            Es ist noch kein aktives Zahlungskonto oder kein Zahlungsweg angelegt.{" "}
            <Link href="/settings" className="text-primary hover:underline">
              In den Einstellungen unter „Zahlungen“ anlegen
            </Link>
            .
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="paid-date">Bezahlt am</Label>
                <Input
                  id="paid-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="paid-amount">Gezahlter Betrag (€)</Label>
                <Input
                  id="paid-amount"
                  type="number"
                  min={0.01}
                  step="0.01"
                  className="num text-right"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </div>
            </div>
            {payable.skonto && invoice && (
              <p className="text-xs text-muted-foreground">
                Vorbelegt mit {invoice.skontoPercent} % Skonto (Frist bis{" "}
                {formatDate(invoice.skontoUntil)}). Ohne Skonto:{" "}
                <span className="num">{formatCurrency(invoice.totalGross)}</span>.
              </p>
            )}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="paid-account">Konto</Label>
                <Select value={accountId} onValueChange={setAccountId}>
                  <SelectTrigger id="paid-account">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="paid-method">Zahlungsweg</Label>
                <Select value={methodId} onValueChange={setMethodId}>
                  <SelectTrigger id="paid-method">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {methods.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
                Abbrechen
              </Button>
              <Button type="submit" disabled={pending}>
                {pending && <Loader2 className="h-4 w-4 animate-spin" />}
                Speichern
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
