"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import { DetailHeader } from "@/components/layout/detail-header";
import { CheckCircle2, Loader2, PartyPopper, SkipForward } from "lucide-react";
import { toast } from "sonner";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import { formatIban } from "@/lib/company-footer";
import { giroCodeProblem } from "@/lib/giro-code";
import { daysUntil, dueLabel, payableAmount } from "@/lib/incoming-invoices";
import { markIncomingInvoicePaid } from "../actions";
import { GiroCode } from "../giro-code";
import {
  defaultAccountId,
  defaultMethodId,
  todayInputValue,
} from "../mark-paid-dialog";
import type {
  IncomingInvoiceVM,
  PaymentAccountOption,
  PaymentMethodOption,
} from "../vm";
import { unwrap } from "@/lib/action-result";

/**
 * Zahllauf: alle geprüften, offenen Rechnungen nacheinander per GiroCode
 * überweisen. Die Liste ist ein Schnappschuss vom Seitenaufruf — bezahlte
 * Einträge bleiben als erledigt stehen, damit man sieht, wie weit man ist.
 */
export function PayRun({
  invoices,
  accounts,
  methods,
}: {
  invoices: IncomingInvoiceVM[];
  accounts: PaymentAccountOption[];
  methods: PaymentMethodOption[];
}) {
  // Schnappschuss festhalten: Nach jedem „Bezahlt“ liefert der Server eine
  // kürzere Liste — die Reihenfolge des Laufs soll dabei nicht springen.
  const [run] = useState(() =>
    invoices.map((inv) => {
      const giro = {
        name: inv.supplierName ?? "",
        iban: inv.supplierIban ?? "",
        bic: inv.supplierBic,
        amount: payableAmount(inv).amount ?? undefined,
        reference: inv.paymentReference || inv.number || inv.docNumber,
      };
      return { inv, giro, problem: giroCodeProblem(giro), ...payableAmount(inv) };
    })
  );
  // Vorausgewählt: alles, was sich überweisen lässt und fällig oder bald fällig ist.
  const [selected, setSelected] = useState<Set<string>>(
    () =>
      new Set(
        run
          .filter(
            (r) =>
              !r.problem &&
              (r.skonto || !r.inv.dueDate || daysUntil(r.inv.dueDate) <= 7)
          )
          .map((r) => r.inv.id)
      )
  );
  const [paid, setPaid] = useState<Set<string>>(() => new Set());
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState(() => defaultAccountId(accounts));
  const [methodId, setMethodId] = useState(() => defaultMethodId(methods));
  const [pending, startTransition] = useTransition();

  const queue = useMemo(
    () => run.filter((r) => selected.has(r.inv.id) && !paid.has(r.inv.id)),
    [run, selected, paid]
  );
  const current = queue.find((r) => r.inv.id === currentId) ?? queue[0] ?? null;

  const selectedRows = run.filter((r) => selected.has(r.inv.id));
  const selectedSum = selectedRows.reduce((s, r) => s + (r.amount ?? 0), 0);
  const paidSum = run
    .filter((r) => paid.has(r.inv.id))
    .reduce((s, r) => s + (r.amount ?? 0), 0);
  const doneCount = selectedRows.filter((r) => paid.has(r.inv.id)).length;

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function advance(afterId: string, remaining: typeof queue) {
    const idx = remaining.findIndex((r) => r.inv.id === afterId);
    const rest = remaining.filter((r) => r.inv.id !== afterId);
    setCurrentId(rest.length ? rest[idx % rest.length].inv.id : null);
  }

  function handleSkip() {
    if (!current || queue.length < 2) return;
    const idx = queue.findIndex((r) => r.inv.id === current.inv.id);
    setCurrentId(queue[(idx + 1) % queue.length].inv.id);
  }

  function handlePaid() {
    if (!current || current.amount === null) return;
    const target = current;
    startTransition(async () => {
      try {
        unwrap(await markIncomingInvoicePaid(target.inv.id, {
          paidAt: todayInputValue(),
          paidAmount: target.amount,
          paymentAccountId: accountId,
          paymentMethodId: methodId,
        }));
        toast.success(`${target.inv.supplierName ?? target.inv.docNumber} bezahlt`);
        setPaid((prev) => new Set(prev).add(target.inv.id));
        advance(target.inv.id, queue);
      } catch (e) {
        toastError(e, "Speichern");
      }
    });
  }

  if (run.length === 0) {
    return (
      <div className="space-y-4">
        <DetailHeader backHref="/finances/incoming" title="Zahllauf" />
        <EmptyState
          icon={CheckCircle2}
          title="Keine offenen Rechnungen"
          hint="Im Zahllauf erscheinen geprüfte Eingangsrechnungen, die noch nicht bezahlt sind."
          action={
            <Button asChild variant="outline">
              <Link href="/finances/incoming">Zu den Eingangsrechnungen</Link>
            </Button>
          }
        />
      </div>
    );
  }

  const noOptions = accounts.length === 0 || methods.length === 0;

  return (
    <div className="space-y-4">
      <DetailHeader
        backHref="/finances/incoming"
        title="Zahllauf"
        subtitle={`${selectedRows.length} Rechnung(en) ausgewählt · ${formatCurrency(selectedSum)}`}
      />

      <div className="grid items-start gap-4 xl:grid-cols-[1.2fr_1fr]">
        {/* ---------- Auswahl ---------- */}
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Offene Rechnungen
              <InfoHint text="Vorausgewählt ist alles, was fällig ist, in den nächsten 7 Tagen fällig wird oder noch Skonto bietet. Rechnungen ohne IBAN lassen sich hier nicht überweisen." />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table density="compact">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8"></TableHead>
                  <TableHead>Lieferant</TableHead>
                  <TableHead>Fällig</TableHead>
                  <TableHead className="text-right">Betrag</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {run.map((r) => {
                  const isPaid = paid.has(r.inv.id);
                  const isCurrent = current?.inv.id === r.inv.id;
                  const days = r.inv.dueDate ? daysUntil(r.inv.dueDate) : null;
                  return (
                    <TableRow
                      key={r.inv.id}
                      className={cn(
                        isCurrent && "bg-primary-subtle",
                        isPaid && "opacity-60"
                      )}
                    >
                      <TableCell>
                        {isPaid ? (
                          <CheckCircle2 className="h-4 w-4 text-success" aria-label="bezahlt" />
                        ) : (
                          <Checkbox
                            checked={selected.has(r.inv.id)}
                            onCheckedChange={() => toggle(r.inv.id)}
                            disabled={!!r.problem || pending}
                            aria-label={`${r.inv.supplierName ?? r.inv.docNumber} auswählen`}
                          />
                        )}
                      </TableCell>
                      <TableCell>
                        <Link
                          href={`/finances/incoming/${r.inv.id}`}
                          className="font-medium hover:underline"
                        >
                          {r.inv.supplierName ?? r.inv.docNumber}
                        </Link>
                        <div className="text-[11px] text-muted-foreground">
                          <span className="num">{r.inv.number ?? r.inv.docNumber}</span>
                          {r.problem && (
                            <span className="ml-2 text-warning">{r.problem}</span>
                          )}
                        </div>
                        {r.inv.mailHints.length > 0 && (
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {r.inv.mailHints.map((hint) => (
                              <Badge key={hint} variant="warning" size="sm" title="Hinweis aus der E-Mail">
                                {hint}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        {r.inv.dueDate ? (
                          <>
                            {formatDate(r.inv.dueDate)}
                            <span
                              className={cn(
                                "block text-[11px]",
                                days !== null && days < 0
                                  ? "font-medium text-destructive"
                                  : days !== null && days <= 7
                                    ? "font-medium text-warning"
                                    : "text-muted-foreground"
                              )}
                            >
                              {dueLabel(r.inv.dueDate)}
                            </span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="num-strong text-right">
                        {formatCurrency(r.amount)}
                        {r.skonto && (
                          <span className="block font-sans text-[11px] font-normal text-warning">
                            mit {r.inv.skontoPercent} % Skonto statt{" "}
                            <span className="num">{formatCurrency(r.inv.totalGross)}</span>
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3}>Ausgewählt</TableCell>
                  <TableCell className="num-strong text-right">
                    {formatCurrency(selectedSum)}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          </CardContent>
        </Card>

        {/* ---------- Aktuelle Überweisung ---------- */}
        <Card className="xl:sticky xl:top-4">
          <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
            <CardTitle>
              {current ? "Jetzt überweisen" : doneCount > 0 ? "Zahllauf erledigt" : "Nichts ausgewählt"}
            </CardTitle>
            {selectedRows.length > 0 && (
              <Badge variant={current ? "default" : "success"}>
                {doneCount} von {selectedRows.length} bezahlt
              </Badge>
            )}
          </CardHeader>
          <CardContent>
            {noOptions ? (
              <p className="text-sm text-muted-foreground">
                Es ist noch kein aktives Zahlungskonto oder kein Zahlungsweg angelegt.{" "}
                <Link href="/settings" className="text-primary hover:underline">
                  In den Einstellungen unter „Zahlungen“ anlegen
                </Link>
                .
              </p>
            ) : current ? (
              <div className="flex flex-col items-center gap-4 text-center">
                <GiroCode input={current.giro} size={232} />
                <div>
                  <div className="text-base font-bold">{current.inv.supplierName}</div>
                  {current.inv.mailHints.length > 0 && (
                    <div className="mt-1 flex flex-wrap justify-center gap-1">
                      {current.inv.mailHints.map((hint) => (
                        <Badge key={hint} variant="warning" title="Hinweis aus der E-Mail">
                          {hint}
                        </Badge>
                      ))}
                    </div>
                  )}
                  <div className="num text-sm text-muted-foreground">
                    {current.inv.supplierIban ? formatIban(current.inv.supplierIban) : ""}
                  </div>
                </div>
                <div className="num text-3xl font-extrabold tracking-tight">
                  {formatCurrency(current.amount)}
                </div>
                <div className="text-sm text-muted-foreground">
                  Zweck: {current.giro.reference}
                </div>

                <div className="grid w-full grid-cols-2 gap-3 text-left">
                  <div className="space-y-1.5">
                    <Label htmlFor="run-account">Bezahlt von</Label>
                    <Select value={accountId} onValueChange={setAccountId}>
                      <SelectTrigger id="run-account">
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
                  <div className="space-y-1.5">
                    <Label htmlFor="run-method">Zahlungsweg</Label>
                    <Select value={methodId} onValueChange={setMethodId}>
                      <SelectTrigger id="run-method">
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

                <div className="flex w-full flex-wrap justify-center gap-2">
                  <Button
                    variant="outline"
                    onClick={handleSkip}
                    disabled={pending || queue.length < 2}
                  >
                    <SkipForward className="h-4 w-4" /> Überspringen
                  </Button>
                  <Button size="lg" onClick={handlePaid} disabled={pending}>
                    {pending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    {queue.length > 1 ? "Bezahlt · nächste" : "Bezahlt"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Mit der Banking-App scannen und dort freigeben. „Bezahlt“ verbucht die
                  Zahlung mit heutigem Datum.
                </p>
              </div>
            ) : doneCount > 0 ? (
              <EmptyState
                bare
                icon={PartyPopper}
                title={`${doneCount} Rechnung(en) über ${formatCurrency(paidSum)} bezahlt`}
                action={
                  <Button asChild variant="outline">
                    <Link href="/finances/incoming">Zurück zur Liste</Link>
                  </Button>
                }
              />
            ) : (
              <EmptyState
                bare
                title="Wähle links die Rechnungen aus, die du jetzt überweisen möchtest."
              />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
