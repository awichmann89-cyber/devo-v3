"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CostKind } from "@prisma/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { DetailHeader } from "@/components/layout/detail-header";
import {
  Ban,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { formatCurrency, formatDate } from "@/lib/utils";
import { isRedirectError, toastBlocked, toastError } from "@/lib/toast";
import {
  COST_KIND_ORDER,
  costKindLabel,
  incomingInvoiceStatus,
  incomingInvoiceStatusLabel,
  incomingInvoiceStatusVariant,
} from "@/lib/labels";
import { formatIban } from "@/lib/company-footer";
import { dueLabel, payableAmount } from "@/lib/incoming-invoices";
import { SupplierDialog } from "@/app/(app)/suppliers/supplier-dialog";
import {
  approveIncomingInvoice,
  deleteIncomingInvoice,
  setIncomingInvoiceRejected,
  unmarkIncomingInvoicePaid,
  updateIncomingInvoice,
  removeMailHint,
} from "../actions";
import { GiroCode } from "../giro-code";
import { MarkPaidDialog } from "../mark-paid-dialog";
import { AllocationCard } from "./allocation-card";
import { ExtractedLinesTable, ExtractionCard } from "./extraction-card";
import type {
  AllocationProjectOption,
  AllocationSuggestion,
  IncomingInvoiceVM,
  PaymentAccountOption,
  PaymentMethodOption,
  SupplierOption,
} from "../vm";
import { unwrap } from "@/lib/action-result";
import { useAutoSave } from "@/lib/use-auto-save";
import { AutoSaveIndicator } from "@/components/ui/auto-save-indicator";

const NONE = "__none__";
const VAT_RATES = ["19", "7", "0"];

const dateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const amountInput = (n: number | null) => (n !== null ? n.toFixed(2) : "");
const round2 = (n: number) => Math.round(n * 100) / 100;

function addDays(date: string, days: number): string {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function initialForm(inv: IncomingInvoiceVM) {
  return {
    supplierId: inv.supplierId ?? "",
    number: inv.number ?? "",
    costKind: (inv.costKind ?? NONE) as CostKind | typeof NONE,
    invoiceDate: dateInput(inv.invoiceDate),
    dueDate: dateInput(inv.dueDate),
    servicePeriodStart: dateInput(inv.servicePeriodStart),
    servicePeriodEnd: dateInput(inv.servicePeriodEnd),
    totalNet: amountInput(inv.totalNet),
    totalVat: amountInput(inv.totalVat),
    totalGross: amountInput(inv.totalGross),
    vatPercent: inv.vatPercent !== null ? String(inv.vatPercent) : "19",
    reverseCharge: inv.reverseCharge,
    skontoPercent: inv.skontoPercent !== null ? String(inv.skontoPercent) : "",
    skontoUntil: dateInput(inv.skontoUntil),
    paymentReference: inv.paymentReference ?? "",
    notes: inv.notes ?? "",
  };
}

type Form = ReturnType<typeof initialForm>;

export function InvoiceDetail({
  invoice,
  suppliers,
  persons,
  projects,
  suggestions,
  accounts,
  methods,
  canWrite,
}: {
  invoice: IncomingInvoiceVM;
  suppliers: SupplierOption[];
  persons: { id: string; name: string }[];
  projects: AllocationProjectOption[];
  suggestions: AllocationSuggestion[];
  accounts: PaymentAccountOption[];
  methods: PaymentMethodOption[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState<Form>(() => initialForm(invoice));
  const [supplierDialog, setSupplierDialog] = useState(false);
  const [payDialog, setPayDialog] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [pending, startTransition] = useTransition();

  const status = incomingInvoiceStatus(invoice);
  const isPaid = !!invoice.paidAt;
  const supplier = suppliers.find((s) => s.id === form.supplierId) ?? null;

  function patch(p: Partial<Form>) {
    setForm((f) => ({ ...f, ...p }));
  }

  /** Lieferant gewählt: dessen Vorgaben übernehmen, wo noch nichts steht. */
  function onSupplierChange(id: string) {
    const s = suppliers.find((x) => x.id === id);
    setForm((f) => ({
      ...f,
      supplierId: id,
      costKind: f.costKind === NONE && s?.defaultCostKind ? s.defaultCostKind : f.costKind,
      dueDate:
        !f.dueDate && f.invoiceDate && s?.paymentTermDays != null
          ? addDays(f.invoiceDate, s.paymentTermDays)
          : f.dueDate,
    }));
  }

  function onInvoiceDateChange(value: string) {
    setForm((f) => ({
      ...f,
      invoiceDate: value,
      dueDate:
        !f.dueDate && value && supplier?.paymentTermDays != null
          ? addDays(value, supplier.paymentTermDays)
          : f.dueDate,
    }));
  }

  // ----- Beträge: Netto + Satz → USt und Brutto, bzw. Brutto → Netto -----
  function rateOf(f: Form): number {
    return f.reverseCharge ? 0 : Number(f.vatPercent) || 0;
  }
  function onNetChange(value: string) {
    setForm((f) => {
      const net = Number(value);
      if (value === "" || !isFinite(net)) return { ...f, totalNet: value };
      const vat = round2((net * rateOf(f)) / 100);
      return {
        ...f,
        totalNet: value,
        totalVat: vat.toFixed(2),
        totalGross: round2(net + vat).toFixed(2),
      };
    });
  }
  function onGrossChange(value: string) {
    setForm((f) => {
      const gross = Number(value);
      if (value === "" || !isFinite(gross)) return { ...f, totalGross: value };
      const net = round2(gross / (1 + rateOf(f) / 100));
      return {
        ...f,
        totalGross: value,
        totalNet: net.toFixed(2),
        totalVat: round2(gross - net).toFixed(2),
      };
    });
  }
  /** Satz oder § 13b geändert: vom Netto aus neu rechnen. */
  function recalcFromNet(next: Form): Form {
    const net = Number(next.totalNet);
    if (next.totalNet === "" || !isFinite(net)) return next;
    const vat = round2((net * rateOf(next)) / 100);
    return { ...next, totalVat: vat.toFixed(2), totalGross: round2(net + vat).toFixed(2) };
  }

  function payload(source: Form = form) {
    const form = source;
    const orNull = (v: string) => (v === "" ? null : v);
    return {
      supplierId: orNull(form.supplierId),
      number: form.number,
      costKind: form.costKind === NONE ? null : form.costKind,
      invoiceDate: orNull(form.invoiceDate),
      dueDate: orNull(form.dueDate),
      servicePeriodStart: orNull(form.servicePeriodStart),
      servicePeriodEnd: orNull(form.servicePeriodEnd),
      totalNet: orNull(form.totalNet),
      totalVat: orNull(form.totalVat),
      totalGross: orNull(form.totalGross),
      vatPercent: form.reverseCharge ? 0 : orNull(form.vatPercent),
      reverseCharge: form.reverseCharge,
      skontoPercent: orNull(form.skontoPercent),
      skontoUntil: orNull(form.skontoUntil),
      paymentReference: form.paymentReference,
      notes: form.notes,
    };
  }

  function run(action: () => Promise<void>, failed: string, blocked = false) {
    startTransition(async () => {
      try {
        await action();
      } catch (e) {
        if (isRedirectError(e)) throw e;
        if (blocked) toastBlocked(e, failed);
        else toastError(e, failed);
      }
    });
  }

  // Jede Änderung wird kurz nach der Eingabe gespeichert — wie im Projekt.
  const editable = canWrite && invoice.status !== "REJECTED";
  const { status: saveStatus, error: saveError } = useAutoSave(
    form,
    async (current) => {
      // Eine bereits freigegebene Rechnung bleibt freigegeben — und muss
      // deshalb weiter vollständig sein.
      if (invoice.status === "APPROVED") {
        unwrap(await approveIncomingInvoice(invoice.id, payload(current)));
      } else {
        unwrap(await updateIncomingInvoice(invoice.id, payload(current)));
      }
    },
    { enabled: editable }
  );
  /** Eingaben, die der Server noch nicht hat (unterwegs oder abgelehnt). */
  const unsaved = saveStatus === "saving" || saveStatus === "error";

  function handleApprove() {
    run(
      async () => {
        unwrap(await approveIncomingInvoice(invoice.id, payload()));
        toast.success(`${invoice.docNumber} geprüft und freigegeben`);
      },
      "Freigabe",
      true
    );
  }

  function handleReject(rejected: boolean) {
    run(
      async () => {
        unwrap(await setIncomingInvoiceRejected(invoice.id, rejected));
        toast.success(rejected ? "Eingangsrechnung abgelehnt" : "Zurück in „Zu prüfen“");
      },
      "Ändern",
      true
    );
  }

  function handleRemoveHint(hint: string) {
    run(async () => {
      unwrap(await removeMailHint(invoice.id, hint));
      toast.success(`Hinweis „${hint}“ entfernt`);
    }, "Entfernen");
  }

  function handleUnpay() {
    run(async () => {
      unwrap(await unmarkIncomingInvoicePaid(invoice.id));
      toast.success("Zahlung zurückgenommen");
    }, "Ändern");
  }

  function handleDelete() {
    run(
      async () => {
        unwrap(await deleteIncomingInvoice(invoice.id));
        toast.success(`Eingangsrechnung ${invoice.docNumber} gelöscht`);
        router.push("/finances/incoming");
      },
      "Löschen",
      true
    );
  }

  const supplierOptions = useMemo(
    () =>
      suppliers.map((s) => ({
        value: s.id,
        label: s.name,
        hint: s.iban ? formatIban(s.iban) : "IBAN fehlt",
      })),
    [suppliers]
  );

  const title = invoice.supplierName ?? invoice.fileName ?? invoice.docNumber;
  // Zahlungs-Vorschau aus den GESPEICHERTEN Werten — der QR-Code darf nie
  // einen Betrag zeigen, der noch nicht gespeichert ist.
  const payable = payableAmount(invoice);
  const reference = invoice.paymentReference || invoice.number || invoice.docNumber;

  return (
    <div className="space-y-4">
      <DetailHeader
        backHref="/finances/incoming"
        title={title}
        badges={
          <>
            <Badge variant={incomingInvoiceStatusVariant(status)}>
              {incomingInvoiceStatusLabel(status)}
            </Badge>
            {invoice.mailHints.map((hint) => (
              <Badge
                key={hint}
                variant="warning"
                title="Hinweis aus der E-Mail"
                className="gap-1"
              >
                {hint}
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => handleRemoveHint(hint)}
                    disabled={pending}
                    aria-label={`Hinweis „${hint}“ entfernen`}
                    className="-mr-0.5 rounded-full opacity-70 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </Badge>
            ))}
          </>
        }
        subtitle={
          <>
            <span className="num">{invoice.docNumber}</span> · eingegangen am{" "}
            {formatDate(invoice.receivedAt)}
            {invoice.source === "MANUAL" && " · ohne Beleg erfasst"}
            {invoice.inboundFrom && (
              <>
                {" "}
                · per E-Mail von {invoice.inboundFrom}
                {invoice.inboundSubject && ` („${invoice.inboundSubject}“)`}
              </>
            )}
          </>
        }
        actions={
          canWrite && (
            <>
              {invoice.status === "REJECTED" ? (
                <>
                  <Button
                    variant="outline"
                    onClick={() => handleReject(false)}
                    disabled={pending}
                  >
                    <RotateCcw className="h-4 w-4" /> Wieder prüfen
                  </Button>
                  <Button
                    variant="ghostDestructive"
                    onClick={() => setDeleteDialog(true)}
                    disabled={pending}
                  >
                    <Trash2 className="h-4 w-4" /> Löschen
                  </Button>
                </>
              ) : (
                <>
                  {invoice.status === "INBOX" && (
                    <Button
                      variant="ghostDestructive"
                      onClick={() => setDeleteDialog(true)}
                      disabled={pending}
                    >
                      <Trash2 className="h-4 w-4" /> Löschen
                    </Button>
                  )}
                  {!isPaid && (
                    <Button
                      variant="outline"
                      onClick={() => handleReject(true)}
                      disabled={pending}
                    >
                      <Ban className="h-4 w-4" /> Ablehnen
                    </Button>
                  )}
                  <AutoSaveIndicator status={saveStatus} error={saveError} />
                  {invoice.status === "INBOX" && (
                    <Button onClick={handleApprove} disabled={pending}>
                      {pending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" />
                      )}
                      Prüfung abschließen
                    </Button>
                  )}
                </>
              )}
            </>
          )
        }
      />

      <div className="grid items-start gap-4 xl:grid-cols-2">
        {/* ---------- Beleg ---------- */}
        <Card className="overflow-hidden xl:sticky xl:top-4">
          <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
            <CardTitle className="flex min-w-0 items-center gap-2">
              <FileText className="h-4 w-4 shrink-0" />
              <span className="truncate">{invoice.fileName ?? "Beleg"}</span>
            </CardTitle>
            {invoice.blobUrl && (
              <Button variant="outline" size="sm" asChild>
                <a href={invoice.blobUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-4 w-4" /> In neuem Tab
                </a>
              </Button>
            )}
          </CardHeader>
          <CardContent>
            <DocumentPreview invoice={invoice} />
          </CardContent>
        </Card>

        <div className="space-y-4">
          <ExtractionCard
            invoice={invoice}
            canWrite={canWrite}
            onSupplierCreated={(id) => patch({ supplierId: id })}
            showLines={invoice.mimeType === "application/pdf" || !!invoice.mimeType?.startsWith("image/")}
          />

          {/* ---------- Rechnungsdaten ---------- */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Rechnungsdaten
                <InfoHint text="Für die Freigabe nötig: Lieferant, Rechnungsnummer, Kostenart, Rechnungsdatum, Fälligkeit und Brutto-Betrag. Alles andere ist optional." />
                {saveStatus === "error" && (
                  <span className="text-xs font-normal text-warning">
                    Nicht gespeichert{saveError ? `: ${saveError}` : ""}
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <fieldset disabled={!editable || pending} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="inv-supplier">Lieferant</Label>
                  <div className="flex gap-2">
                    <Combobox
                      id="inv-supplier"
                      className="flex-1"
                      value={form.supplierId}
                      onValueChange={onSupplierChange}
                      options={supplierOptions}
                      placeholder="Lieferant suchen…"
                      emptyLabel="— Lieferant wählen —"
                      disabled={!editable || pending}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setSupplierDialog(true)}
                      title="Lieferant anlegen"
                    >
                      <Plus className="h-4 w-4" /> Neu
                    </Button>
                  </div>
                  {supplier && !supplier.iban && (
                    <p className="text-xs text-warning">
                      Beim Lieferanten ist keine IBAN hinterlegt — ohne sie gibt es keinen
                      Überweisungs-QR-Code.
                    </p>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="inv-number">Rechnungsnummer</Label>
                    <Input
                      id="inv-number"
                      className="num"
                      value={form.number}
                      onChange={(e) => patch({ number: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-kind">Kostenart</Label>
                    <Select
                      value={form.costKind}
                      onValueChange={(v) => patch({ costKind: v as CostKind | typeof NONE })}
                    >
                      <SelectTrigger id="inv-kind">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>— bitte wählen —</SelectItem>
                        {COST_KIND_ORDER.map((k) => (
                          <SelectItem key={k} value={k}>
                            {costKindLabel(k)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-date">Rechnungsdatum</Label>
                    <Input
                      id="inv-date"
                      type="date"
                      value={form.invoiceDate}
                      onChange={(e) => onInvoiceDateChange(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-due">Fällig am</Label>
                    <Input
                      id="inv-due"
                      type="date"
                      value={form.dueDate}
                      onChange={(e) => patch({ dueDate: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-sp-start">Leistungszeitraum von</Label>
                    <Input
                      id="inv-sp-start"
                      type="date"
                      value={form.servicePeriodStart}
                      onChange={(e) => patch({ servicePeriodStart: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-sp-end">bis</Label>
                    <Input
                      id="inv-sp-end"
                      type="date"
                      value={form.servicePeriodEnd}
                      onChange={(e) => patch({ servicePeriodEnd: e.target.value })}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  <div className="space-y-2">
                    <Label htmlFor="inv-net">Netto (€)</Label>
                    <Input
                      id="inv-net"
                      type="number"
                      min={0}
                      step="0.01"
                      className="num no-spinner text-right"
                      value={form.totalNet}
                      onChange={(e) => onNetChange(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-rate">USt-Satz</Label>
                    <Select
                      value={form.reverseCharge ? "0" : form.vatPercent}
                      onValueChange={(v) => {
                        setForm((f) => recalcFromNet({ ...f, vatPercent: v }));
                      }}
                      disabled={form.reverseCharge}
                    >
                      <SelectTrigger id="inv-rate">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(VAT_RATES.includes(form.vatPercent)
                          ? VAT_RATES
                          : [...VAT_RATES, form.vatPercent]
                        ).map((r) => (
                          <SelectItem key={r} value={r}>
                            {r} %
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-vat">Vorsteuer (€)</Label>
                    <Input
                      id="inv-vat"
                      type="number"
                      min={0}
                      step="0.01"
                      className="num no-spinner text-right"
                      value={form.totalVat}
                      onChange={(e) => patch({ totalVat: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-gross">Brutto (€)</Label>
                    <Input
                      id="inv-gross"
                      type="number"
                      min={0}
                      step="0.01"
                      className="num no-spinner text-right font-medium"
                      value={form.totalGross}
                      onChange={(e) => onGrossChange(e.target.value)}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Checkbox
                    id="inv-rc"
                    checked={form.reverseCharge}
                    onCheckedChange={(c) => {
                      setForm((f) => recalcFromNet({ ...f, reverseCharge: c === true }));
                    }}
                  />
                  <Label htmlFor="inv-rc" className="font-normal">
                    Reverse Charge (§ 13b) — Rechnung ohne Umsatzsteuer von einem
                    ausländischen Unternehmen
                  </Label>
                  {supplier && supplier.country !== "DE" && !form.reverseCharge && (
                    <span className="text-xs text-warning">
                      Lieferant sitzt in {supplier.country}
                    </span>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="inv-skonto">Skonto (%)</Label>
                    <Input
                      id="inv-skonto"
                      type="number"
                      min={0}
                      max={100}
                      step="0.1"
                      className="num no-spinner text-right"
                      value={form.skontoPercent}
                      onChange={(e) => patch({ skontoPercent: e.target.value })}
                      placeholder="z.B. 2"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="inv-skonto-until">Skonto bis</Label>
                    <Input
                      id="inv-skonto-until"
                      type="date"
                      value={form.skontoUntil}
                      onChange={(e) => patch({ skontoUntil: e.target.value })}
                      disabled={!form.skontoPercent}
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="inv-ref">Verwendungszweck</Label>
                    <InfoHint text="Nur ausfüllen, wenn der Lieferant etwas anderes als die Rechnungsnummer verlangt (z.B. Kundennummer). Leer = Rechnungsnummer." />
                  </div>
                  <Input
                    id="inv-ref"
                    value={form.paymentReference}
                    maxLength={140}
                    onChange={(e) => patch({ paymentReference: e.target.value })}
                    placeholder={form.number || "Rechnungsnummer"}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="inv-notes">Notizen (intern)</Label>
                  <Textarea
                    id="inv-notes"
                    rows={2}
                    value={form.notes}
                    onChange={(e) => patch({ notes: e.target.value })}
                  />
                </div>
              </fieldset>
            </CardContent>
          </Card>

          <AllocationCard
            invoice={invoice}
            projects={projects}
            suggestions={suggestions}
            editable={editable}
          />

          {/* ---------- Zahlung ---------- */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
              <CardTitle className="flex items-center gap-2">
                Zahlung
                <InfoHint text="Der QR-Code ist ein GiroCode: Mit der Banking-App scannen, und Empfänger, IBAN, Betrag und Verwendungszweck sind ausgefüllt. Er entsteht aus den gespeicherten Rechnungsdaten." />
              </CardTitle>
              {status === "open" && invoice.dueDate && (
                <Badge variant="info">fällig {dueLabel(invoice.dueDate)}</Badge>
              )}
              {status === "overdue" && invoice.dueDate && (
                <Badge variant="destructive">überfällig {dueLabel(invoice.dueDate)}</Badge>
              )}
            </CardHeader>
            <CardContent>
              {invoice.status !== "APPROVED" ? (
                <EmptyState
                  bare
                  title={
                    invoice.status === "REJECTED"
                      ? "Abgelehnte Rechnungen werden nicht bezahlt."
                      : "Nach der Prüfung erscheint hier der Überweisungs-QR-Code."
                  }
                />
              ) : isPaid ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    <dt className="text-muted-foreground">Bezahlt am</dt>
                    <dd>{formatDate(invoice.paidAt)}</dd>
                    <dt className="text-muted-foreground">Betrag</dt>
                    <dd className="num">{formatCurrency(invoice.paidAmount ?? invoice.totalGross)}</dd>
                    <dt className="text-muted-foreground">Konto</dt>
                    <dd>{invoice.paymentAccountName ?? "—"}</dd>
                    <dt className="text-muted-foreground">Weg</dt>
                    <dd>{invoice.paymentMethodName ?? "—"}</dd>
                  </dl>
                  {canWrite && (
                    <Button variant="ghost" size="sm" onClick={handleUnpay} disabled={pending}>
                      Zahlung zurücknehmen
                    </Button>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                  <GiroCode
                    input={{
                      name: invoice.supplierName ?? "",
                      iban: invoice.supplierIban ?? "",
                      bic: invoice.supplierBic,
                      amount: payable.amount ?? undefined,
                      reference,
                    }}
                  />
                  <div className="min-w-0 flex-1 space-y-3">
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">Empfänger</dt>
                      <dd>{invoice.supplierName ?? "—"}</dd>
                      <dt className="text-muted-foreground">IBAN</dt>
                      <dd className="num">
                        {invoice.supplierIban ? formatIban(invoice.supplierIban) : "—"}
                      </dd>
                      <dt className="text-muted-foreground">Betrag</dt>
                      <dd className="num-strong">
                        {formatCurrency(payable.amount)}
                        {payable.skonto && (
                          <span className="ml-2 font-sans text-xs font-normal text-warning">
                            mit {invoice.skontoPercent} % Skonto bis{" "}
                            {formatDate(invoice.skontoUntil)}
                          </span>
                        )}
                      </dd>
                      <dt className="text-muted-foreground">Zweck</dt>
                      <dd className="break-words">{reference}</dd>
                    </dl>
                    {unsaved && (
                      <p className="text-xs text-warning">
                        Der QR-Code zeigt den gespeicherten Stand — die letzte Eingabe
                        ist noch nicht gespeichert.
                      </p>
                    )}
                    {canWrite && (
                      <div className="flex flex-wrap gap-2">
                        <Button onClick={() => setPayDialog(true)} disabled={pending}>
                          <CheckCircle2 className="h-4 w-4" /> Als bezahlt markieren
                        </Button>
                        {invoice.supplierIban && (
                          <Button
                            variant="outline"
                            onClick={() => {
                              navigator.clipboard
                                .writeText(invoice.supplierIban!)
                                .then(() => toast.success("IBAN kopiert"))
                                .catch((e) => toastError(e, "Kopieren"));
                            }}
                          >
                            <Copy className="h-4 w-4" /> IBAN kopieren
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <SupplierDialog
        persons={persons}
        open={supplierDialog}
        onOpenChange={setSupplierDialog}
        onCreated={(created) => {
          // Die Auswahlliste kommt mit dem nächsten Server-Render nach; die
          // Vorgaben des neuen Lieferanten greifen dann beim Speichern.
          patch({ supplierId: created.id });
          router.refresh();
        }}
      />

      <MarkPaidDialog
        invoice={payDialog ? invoice : null}
        accounts={accounts}
        methods={methods}
        onClose={() => setPayDialog(false)}
      />

      <ConfirmDialog
        open={deleteDialog}
        onOpenChange={setDeleteDialog}
        title="Eingangsrechnung löschen?"
        description={
          <>
            <strong>{invoice.docNumber}</strong> wird samt Beleg unwiderruflich gelöscht.
          </>
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function DocumentPreview({ invoice }: { invoice: IncomingInvoiceVM }) {
  if (!invoice.blobUrl) {
    return (
      <EmptyState
        bare
        icon={FileText}
        title="Kein Beleg hinterlegt"
        hint="Diese Rechnung wurde ohne Datei von Hand erfasst."
      />
    );
  }
  if (invoice.mimeType?.startsWith("image/")) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={invoice.blobUrl}
        alt={`Beleg ${invoice.fileName ?? invoice.docNumber}`}
        className="max-h-[75vh] w-full rounded-md border object-contain"
      />
    );
  }
  if (invoice.mimeType === "application/pdf") {
    return (
      <iframe
        src={invoice.blobUrl}
        title={`Beleg ${invoice.fileName ?? invoice.docNumber}`}
        className="h-[75vh] w-full rounded-md border bg-secondary"
      />
    );
  }
  // E-Rechnung als XML: Es gibt kein Bild des Belegs — die Positionen aus den
  // strukturierten Daten sind die lesbare Ansicht.
  if (invoice.extraction && invoice.extraction.lines.length > 0) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">
          E-Rechnung ohne Bildansicht. Das sind die Positionen aus den Rechnungsdaten:
        </p>
        <ExtractedLinesTable lines={invoice.extraction.lines} />
      </div>
    );
  }
  return (
    <EmptyState
      bare
      icon={FileText}
      title="Für dieses Format gibt es keine Vorschau"
      hint="Die Datei lässt sich in einem neuen Tab öffnen."
    />
  );
}
