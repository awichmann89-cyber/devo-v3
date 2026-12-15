"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CostKind } from "@prisma/client";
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
import { Button } from "@/components/ui/button";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { StatTile, StatTileGrid } from "@/components/ui/stat-tile";
import { ListCard } from "@/components/layout/list-card";
import {
  FilterChips,
  FilterDivider,
  FilterResetButton,
  FilterSearch,
} from "@/components/filters/filter-controls";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CheckCircle2, Loader2, PenLine, QrCode, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { toastBlocked, toastError } from "@/lib/toast";
import { useListSearch } from "@/lib/use-list-search";
import { allocationState } from "@/lib/incoming-invoices";
import {
  COST_KIND_ORDER,
  costKindLabel,
  costKindVariant,
  incomingInvoiceStatus,
  incomingInvoiceStatusLabel,
  incomingInvoiceStatusVariant,
  type IncomingInvoiceDisplayStatus,
} from "@/lib/labels";
import { daysUntil, dueLabel } from "@/lib/incoming-invoices";
import { createManualIncomingInvoice, deleteIncomingInvoice } from "./actions";
import { InvoiceUploadZone } from "./upload-zone";
import { InboxPanel } from "./inbox-panel";
import { MarkPaidDialog } from "./mark-paid-dialog";
import type {
  InboundEmailNoticeVM,
  IncomingInvoiceVM,
  PaymentAccountOption,
  PaymentMethodOption,
} from "./vm";
import { unwrap } from "@/lib/action-result";

const STATUS_ORDER: IncomingInvoiceDisplayStatus[] = [
  "inbox",
  "open",
  "overdue",
  "paid",
  "rejected",
];
/** Standard: alles, was noch Arbeit macht. Erledigtes ist einen Klick entfernt. */
const DEFAULT_STATUSES: IncomingInvoiceDisplayStatus[] = ["inbox", "open", "overdue"];

function sameSet(a: Set<string>, b: string[]) {
  return a.size === b.length && b.every((v) => a.has(v));
}

export function IncomingTable({
  rows,
  accounts,
  methods,
  inboxAddress,
  inboundNotices,
  canWrite,
}: {
  rows: IncomingInvoiceVM[];
  accounts: PaymentAccountOption[];
  methods: PaymentMethodOption[];
  /** Adresse des Eingangspostfachs; null = nicht eingerichtet. */
  inboxAddress: string | null;
  inboundNotices: InboundEmailNoticeVM[];
  canWrite: boolean;
}) {
  const router = useRouter();

  // Solange Belege im Hintergrund ausgelesen werden, die Liste nachladen.
  const extracting = rows.some((r) => r.extractionState === "running");
  useEffect(() => {
    if (!extracting) return;
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [extracting, router]);
  const [search, setSearch] = useListSearch("incoming-invoices");
  const [statuses, setStatuses] = useState<Set<string>>(() => new Set(DEFAULT_STATUSES));
  const [kinds, setKinds] = useState<Set<string>>(() => new Set());
  const [payDialog, setPayDialog] = useState<IncomingInvoiceVM | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<IncomingInvoiceVM | null>(null);
  const [pending, startTransition] = useTransition();

  const withStatus = useMemo(
    () => rows.map((inv) => ({ inv, status: incomingInvoiceStatus(inv) })),
    [rows]
  );

  const stats = useMemo(() => {
    const now = new Date();
    const s = {
      inbox: 0,
      openSum: 0,
      openCount: 0,
      overdueSum: 0,
      overdueCount: 0,
      soonSum: 0,
      soonCount: 0,
      paidMonthSum: 0,
      paidMonthCount: 0,
      counts: {} as Record<string, number>,
    };
    for (const { inv, status } of withStatus) {
      s.counts[status] = (s.counts[status] ?? 0) + 1;
      const gross = inv.totalGross ?? 0;
      if (status === "inbox") s.inbox += 1;
      if (status === "open" || status === "overdue") {
        s.openSum += gross;
        s.openCount += 1;
      }
      if (status === "overdue") {
        s.overdueSum += gross;
        s.overdueCount += 1;
      }
      if (status === "open" && inv.dueDate && daysUntil(inv.dueDate) <= 7) {
        s.soonSum += gross;
        s.soonCount += 1;
      }
      if (status === "paid" && inv.paidAt) {
        const paid = new Date(inv.paidAt);
        if (
          paid.getFullYear() === now.getFullYear() &&
          paid.getMonth() === now.getMonth()
        ) {
          s.paidMonthSum += inv.paidAmount ?? gross;
          s.paidMonthCount += 1;
        }
      }
    }
    return s;
  }, [withStatus]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return withStatus.filter(({ inv, status }) => {
      if (!statuses.has(status)) return false;
      if (kinds.size > 0 && !(inv.costKind && kinds.has(inv.costKind))) return false;
      if (!q) return true;
      const projects = inv.allocations.map((a) => a.projectName ?? "").join(" ");
      return `${inv.docNumber} ${inv.supplierName ?? ""} ${inv.number ?? ""} ${inv.fileName ?? ""} ${projects}`
        .toLowerCase()
        .includes(q);
    });
  }, [withStatus, statuses, kinds, search]);

  const payableCount = stats.openCount;
  const filtersChanged =
    !!search || kinds.size > 0 || !sameSet(statuses, DEFAULT_STATUSES);

  function toggle(set: Set<string>, value: string): Set<string> {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  }

  /** Kachel-Klick: genau diesen Status zeigen; erneuter Klick → Standard. */
  function focusStatus(only: IncomingInvoiceDisplayStatus[]) {
    setStatuses(sameSet(statuses, only) ? new Set(DEFAULT_STATUSES) : new Set(only));
  }

  function handleCreateManual() {
    startTransition(async () => {
      try {
        const created = unwrap(await createManualIncomingInvoice({}));
        router.push(`/finances/incoming/${created.id}`);
      } catch (e) {
        toastError(e, "Anlegen");
      }
    });
  }

  function handleDelete() {
    if (!deleteDialog) return;
    const target = deleteDialog;
    startTransition(async () => {
      try {
        unwrap(await deleteIncomingInvoice(target.id));
        toast.success(`Eingangsrechnung ${target.docNumber} gelöscht`);
        setDeleteDialog(null);
      } catch (e) {
        toastBlocked(e, "Löschen");
      }
    });
  }

  return (
    <div className="space-y-4">
      {canWrite && <InvoiceUploadZone />}
      {inboxAddress && (
        <InboxPanel address={inboxAddress} notices={inboundNotices} canWrite={canWrite} />
      )}

      <StatTileGrid className="lg:grid-cols-5">
        <StatTile
          label="Zu prüfen"
          value={stats.inbox}
          hint="neu eingegangen"
          active={sameSet(statuses, ["inbox"])}
          onClick={() => focusStatus(["inbox"])}
        />
        <StatTile
          label="Überfällig"
          value={formatCurrency(stats.overdueSum)}
          hint={`${stats.overdueCount} Rechnung(en)`}
          tone={stats.overdueCount > 0 ? "destructive" : "muted"}
          active={sameSet(statuses, ["overdue"])}
          onClick={() => focusStatus(["overdue"])}
        />
        <StatTile
          label="Fällig in 7 Tagen"
          value={formatCurrency(stats.soonSum)}
          hint={`${stats.soonCount} Rechnung(en)`}
          tone={stats.soonCount > 0 ? "warning" : "muted"}
        />
        <StatTile
          label="Offen gesamt"
          value={formatCurrency(stats.openSum)}
          hint={`${stats.openCount} geprüfte Rechnung(en)`}
          tone="info"
          active={sameSet(statuses, ["open", "overdue"])}
          onClick={() => focusStatus(["open", "overdue"])}
        />
        <StatTile
          label="Bezahlt diesen Monat"
          value={formatCurrency(stats.paidMonthSum)}
          hint={`${stats.paidMonthCount} Rechnung(en)`}
          tone="success"
          active={sameSet(statuses, ["paid"])}
          onClick={() => focusStatus(["paid"])}
        />
      </StatTileGrid>

      <ListCard
        title="Eingangsrechnungen"
        info="Rechnungen von Lieferanten und Freelancern. Neue Belege stehen als „Zu prüfen“ oben; erst nach der Prüfung zählen sie als offen und erscheinen im Zahllauf."
        count={{ shown: filtered.length, total: rows.length }}
        secondaryAction={
          canWrite && (
            <Button variant="outline" onClick={handleCreateManual} disabled={pending}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PenLine className="h-4 w-4" />}
              Ohne Beleg erfassen
            </Button>
          )
        }
        action={
          canWrite &&
          (payableCount > 0 ? (
            <Button asChild>
              <Link href="/finances/incoming/pay">
                <QrCode className="h-4 w-4" /> Zahllauf starten
              </Link>
            </Button>
          ) : (
            <Button disabled title="Keine geprüften, offenen Rechnungen">
              <QrCode className="h-4 w-4" /> Zahllauf starten
            </Button>
          ))
        }
        filters={
          <>
            <FilterSearch
              value={search}
              onChange={setSearch}
              placeholder="Lieferant, Rechnungs- oder Belegnummer…"
            />
            <FilterDivider />
            <FilterChips
              selected={statuses}
              onToggle={(v) => setStatuses(toggle(statuses, v))}
              items={STATUS_ORDER.map((s) => ({
                value: s,
                label: incomingInvoiceStatusLabel(s),
                tone: badgeVariants({ variant: incomingInvoiceStatusVariant(s) }),
                count: stats.counts[s] ?? 0,
              }))}
            />
            <FilterDivider />
            <FilterChips
              selected={kinds}
              onToggle={(v) => setKinds(toggle(kinds, v))}
              items={COST_KIND_ORDER.map((k) => ({
                value: k,
                label: costKindLabel(k),
                tone: badgeVariants({ variant: costKindVariant(k) }),
              }))}
            />
            {filtersChanged && (
              <FilterResetButton
                onClick={() => {
                  setSearch("");
                  setKinds(new Set());
                  setStatuses(new Set(DEFAULT_STATUSES));
                }}
              />
            )}
          </>
        }
      >
        <Table density="compact">
          <TableHeader>
            <TableRow>
              <TableHead>Beleg</TableHead>
              <TableHead>Eingang</TableHead>
              <TableHead>Lieferant</TableHead>
              <TableHead>Rechnungsnr.</TableHead>
              <TableHead>Kostenart / Projekt</TableHead>
              <TableHead>Fällig</TableHead>
              <TableHead className="text-right">Brutto</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-[150px]"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 && (
              <TableEmpty
                colSpan={9}
                hasData={rows.length > 0}
                entity="Eingangsrechnungen"
                emptyText="Noch keine Eingangsrechnungen. Zieh eine Rechnung auf die Fläche oben oder erfasse sie ohne Beleg."
              />
            )}
            {filtered.map(({ inv, status }) => (
              <InvoiceRow
                key={inv.id}
                inv={inv}
                status={status}
                canWrite={canWrite}
                pending={pending}
                onOpen={() => router.push(`/finances/incoming/${inv.id}`)}
                onPay={() => setPayDialog(inv)}
                onDelete={() => setDeleteDialog(inv)}
              />
            ))}
          </TableBody>
        </Table>
      </ListCard>

      <MarkPaidDialog
        invoice={payDialog}
        accounts={accounts}
        methods={methods}
        onClose={() => setPayDialog(null)}
      />

      <ConfirmDialog
        open={deleteDialog !== null}
        onOpenChange={(o) => !o && setDeleteDialog(null)}
        title="Eingangsrechnung löschen?"
        description={
          deleteDialog && (
            <>
              <strong>{deleteDialog.docNumber}</strong>
              {deleteDialog.supplierName ? ` von ${deleteDialog.supplierName}` : ""} wird
              samt Beleg unwiderruflich gelöscht.
            </>
          )
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function InvoiceRow({
  inv,
  status,
  canWrite,
  pending,
  onOpen,
  onPay,
  onDelete,
}: {
  inv: IncomingInvoiceVM;
  status: IncomingInvoiceDisplayStatus;
  canWrite: boolean;
  pending: boolean;
  onOpen: () => void;
  onPay: () => void;
  onDelete: () => void;
}) {
  const payable = status === "open" || status === "overdue";
  const deletable = status === "inbox" || status === "rejected";
  const days = inv.dueDate ? daysUntil(inv.dueDate) : null;

  return (
    <TableRow
      onClick={onOpen}
      className={cn(
        "cursor-pointer",
        status === "inbox" && "shadow-[inset_3px_0_0_hsl(var(--primary))]",
        status === "overdue" && "bg-destructive-subtle/60",
        status === "rejected" && "opacity-60"
      )}
    >
      <TableCell className="num">{inv.docNumber}</TableCell>
      <TableCell>{formatDate(inv.receivedAt)}</TableCell>
      <TableCell>
        {inv.supplierName ? (
          <span className="font-medium">{inv.supplierName}</span>
        ) : (
          <span className="text-muted-foreground">{inv.fileName ?? "noch nicht zugeordnet"}</span>
        )}
        {inv.extractionState === "running" && (
          <div className="text-[11px] text-muted-foreground">wird ausgelesen …</div>
        )}
        {inv.inboundFrom && (
          <div className="text-[11px] text-muted-foreground">per E-Mail von {inv.inboundFrom}</div>
        )}
        {inv.mailHints.length > 0 && (
          <div className="mt-0.5 flex flex-wrap gap-1">
            {inv.mailHints.map((hint) => (
              <Badge key={hint} variant="warning" size="sm" title="Hinweis aus der E-Mail">
                {hint}
              </Badge>
            ))}
          </div>
        )}
        {inv.reverseCharge && (
          <div className="text-[11px] text-muted-foreground">§ 13b · Reverse Charge</div>
        )}
      </TableCell>
      <TableCell className="num">
        {inv.number ?? <span className="text-muted-foreground">—</span>}
      </TableCell>
      <TableCell>
        {inv.costKind ? (
          <Badge variant={costKindVariant(inv.costKind as CostKind)} size="sm">
            {costKindLabel(inv.costKind as CostKind)}
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
        <AllocationHint inv={inv} />
      </TableCell>
      <TableCell>
        {status === "paid" ? (
          <span className="text-muted-foreground">
            bezahlt {formatDate(inv.paidAt)}
            {inv.paymentMethodName && (
              <span className="block text-[11px]">
                {inv.paymentMethodName}
                {inv.paymentAccountName ? ` · ${inv.paymentAccountName}` : ""}
              </span>
            )}
          </span>
        ) : inv.dueDate ? (
          <>
            {formatDate(inv.dueDate)}
            {status !== "rejected" && (
              <span
                className={cn(
                  "block text-[11px]",
                  status === "overdue"
                    ? "font-medium text-destructive"
                    : days !== null && days <= 7 && status === "open"
                      ? "font-medium text-warning"
                      : "text-muted-foreground"
                )}
              >
                {dueLabel(inv.dueDate)}
              </span>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="num-strong text-right">
        {formatCurrency(inv.totalGross)}
        {inv.skontoPercent !== null &&
          inv.skontoUntil &&
          payable &&
          daysUntil(inv.skontoUntil) >= 0 && (
            <span className="block font-sans text-[11px] font-normal text-warning">
              {inv.skontoPercent} % Skonto bis {formatDate(inv.skontoUntil)}
            </span>
          )}
      </TableCell>
      <TableCell>
        <Badge variant={incomingInvoiceStatusVariant(status)} size="sm">
          {incomingInvoiceStatusLabel(status)}
        </Badge>
      </TableCell>
      <TableCell>
        {canWrite && (
          <div
            className="flex items-center justify-end gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            {payable && (
              <Button variant="outline" size="sm" onClick={onPay} disabled={pending}>
                <CheckCircle2 className="h-4 w-4" /> Bezahlt
              </Button>
            )}
            {status === "inbox" && (
              <Button variant="outline" size="sm" onClick={onOpen}>
                Prüfen
              </Button>
            )}
            {deletable && (
              <RowActions density="compact">
                <RowAction
                  icon={Trash2}
                  label="Eingangsrechnung löschen"
                  destructive
                  disabled={pending}
                  onClick={onDelete}
                />
              </RowActions>
            )}
          </div>
        )}
      </TableCell>
    </TableRow>
  );
}

/** Zweite Zeile unter der Kostenart: wohin der Betrag zugeordnet ist. */
function AllocationHint({ inv }: { inv: IncomingInvoiceVM }) {
  if (inv.status === "REJECTED") return null;
  const state = allocationState(inv);
  if (state === "overhead") return null;
  const names = [
    ...new Set(inv.allocations.flatMap((a) => (a.projectName ? [a.projectName] : []))),
  ];
  return (
    <div className="mt-0.5 max-w-[220px] truncate text-[11px]">
      {names.length > 0 && (
        <span className="text-muted-foreground" title={names.join(", ")}>
          {names[0]}
          {names.length > 1 ? ` +${names.length - 1}` : ""}
        </span>
      )}
      {state === "none" && inv.totalNet !== null && (
        <span className="text-warning">kein Projekt zugeordnet</span>
      )}
      {state === "partial" && <span className="text-warning"> · teilweise zugeordnet</span>}
    </div>
  );
}
