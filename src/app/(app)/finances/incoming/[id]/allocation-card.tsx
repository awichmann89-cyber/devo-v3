"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import type { CostKind } from "@prisma/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Combobox } from "@/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyState } from "@/components/ui/empty-state";
import { Lightbulb, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import { COST_KIND_ORDER, costKindLabel } from "@/lib/labels";
import { saveCostAllocations } from "../actions";
import type {
  AllocationProjectOption,
  AllocationSuggestion,
  IncomingInvoiceVM,
} from "../vm";
import { unwrap } from "@/lib/action-result";

const AUTO = "__auto__";
/** Kostenarten, die ein Projekt tragen kann (Gemeinkosten haben keins). */
const PROJECT_KINDS = COST_KIND_ORDER.filter((k) => k !== "OVERHEAD");

interface Row {
  key: string;
  projectId: string;
  costKind: CostKind;
  amount: string;
  invoiceId: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const parseAmount = (s: string) => {
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

let rowSeq = 0;
const newKey = () => `new-${++rowSeq}`;

/**
 * Verteilt den Nettobetrag der Rechnung auf Projekte oder Gemeinkosten.
 * Eigener Speichern-Knopf, unabhängig vom Rechnungsformular: Die Zuordnung
 * rechnet gegen den GESPEICHERTEN Nettobetrag.
 */
export function AllocationCard({
  invoice,
  projects,
  suggestions,
  editable,
}: {
  invoice: IncomingInvoiceVM;
  projects: AllocationProjectOption[];
  suggestions: AllocationSuggestion[];
  editable: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    invoice.allocations.map((a) => ({
      key: a.id,
      projectId: a.projectId ?? "",
      costKind: a.costKind,
      amount: a.amountNet.toFixed(2),
      invoiceId: a.invoiceId ?? AUTO,
    }))
  );
  const [dirty, setDirty] = useState(false);
  const [pending, startTransition] = useTransition();

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const projectOptions = useMemo(
    () =>
      projects.map((p) => ({
        value: p.id,
        label: p.name,
        hint: [p.customerName, formatDate(p.planningStart)].filter(Boolean).join(" · "),
      })),
    [projects]
  );

  const total = invoice.totalNet;
  const allocated = round2(rows.reduce((s, r) => s + parseAmount(r.amount), 0));
  const rest = total !== null ? round2(total - allocated) : null;
  const over = rest !== null && total !== null && Math.abs(allocated) - Math.abs(total) >= 0.01;

  /** Kostenart für eine neue Projekt-Zeile: die der Rechnung, sonst „Sonstiges". */
  const defaultKind: CostKind =
    invoice.costKind && invoice.costKind !== "OVERHEAD" ? invoice.costKind : "OTHER";

  function update(key: string, patch: Partial<Row>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setDirty(true);
  }

  function setProject(row: Row, projectId: string) {
    update(row.key, {
      projectId,
      // Ohne Projekt sind es Gemeinkosten; mit Projekt nie.
      costKind: !projectId
        ? "OVERHEAD"
        : row.costKind === "OVERHEAD"
          ? defaultKind
          : row.costKind,
      invoiceId: AUTO,
    });
  }

  function addRow(patch: Partial<Row> = {}) {
    setRows((rs) => [
      ...rs,
      {
        key: newKey(),
        projectId: "",
        costKind: invoice.costKind === "OVERHEAD" ? "OVERHEAD" : defaultKind,
        // Der noch offene Rest ist der wahrscheinlichste Betrag.
        amount: rest !== null && rest > 0 ? rest.toFixed(2) : "",
        invoiceId: AUTO,
        ...patch,
      },
    ]);
    setDirty(true);
  }

  function removeRow(key: string) {
    setRows((rs) => rs.filter((r) => r.key !== key));
    setDirty(true);
  }

  function handleSave() {
    if (rows.some((r) => Math.abs(parseAmount(r.amount)) < 0.01)) {
      toast.error("Jede Zeile braucht einen Betrag");
      return;
    }
    startTransition(async () => {
      try {
        unwrap(await saveCostAllocations(
          invoice.id,
          rows.map((r) => ({
            projectId: r.projectId || null,
            costKind: r.costKind,
            amountNet: parseAmount(r.amount),
            invoiceId: r.projectId && r.invoiceId !== AUTO ? r.invoiceId : null,
          }))
        ));
        toast.success("Zuordnung gespeichert");
        setDirty(false);
      } catch (e) {
        toastError(e, "Speichern");
      }
    });
  }

  // Vorschläge, die noch nicht als Zeile übernommen sind.
  const openSuggestions = suggestions.filter(
    (s) => !rows.some((r) => r.projectId === s.projectId && r.costKind === s.costKind)
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2">
          Zuordnung
          <InfoHint text="Verteilt den Netto-Betrag auf Projekte — dort erscheint er als Ist-Kosten in der Nachkalkulation. Eine Zeile ohne Projekt zählt als Gemeinkosten und geht in keine Projektmarge ein." />
          {dirty && (
            <span className="text-xs font-normal text-warning">Ungespeicherte Änderungen</span>
          )}
        </CardTitle>
        {rest !== null && rows.length > 0 && (
          <Badge variant={over ? "destructive" : Math.abs(rest) < 0.01 ? "success" : "warning"}>
            {over
              ? `${formatCurrency(Math.abs(rest))} zu viel`
              : Math.abs(rest) < 0.01
                ? "vollständig zugeordnet"
                : `${formatCurrency(rest)} nicht zugeordnet`}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {total === null ? (
          <EmptyState
            bare
            title="Noch kein Netto-Betrag"
            hint="Trage oben den Netto-Betrag ein und speichere — dann lässt er sich auf Projekte verteilen."
          />
        ) : (
          <>
            {editable && openSuggestions.length > 0 && (
              <div className="space-y-1.5">
                {openSuggestions.map((s) => (
                  <div
                    key={`${s.projectId}:${s.costKind}`}
                    className="flex items-center gap-3 rounded-md border border-dashed bg-info-subtle px-3 py-2 text-sm"
                  >
                    <Lightbulb className="h-4 w-4 shrink-0 text-info" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{s.projectName}</div>
                      <div className="text-xs text-muted-foreground">
                        {s.reason}
                        {s.planned !== null && (
                          <>
                            {" · geplant "}
                            <span className="num">{formatCurrency(s.planned)}</span>
                          </>
                        )}
                        {s.alreadyAllocated > 0 && (
                          <>
                            {" · davon schon belegt "}
                            <span className="num">{formatCurrency(s.alreadyAllocated)}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        addRow({ projectId: s.projectId, costKind: s.costKind })
                      }
                    >
                      Übernehmen
                    </Button>
                  </div>
                ))}
              </div>
            )}

            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {invoice.costKind === "OVERHEAD"
                  ? "Als Gemeinkosten erfasst — ohne Zeilen zählt der ganze Betrag zu den Gemeinkosten."
                  : "Noch keinem Projekt zugeordnet."}
              </p>
            ) : (
              <div className="space-y-2">
                {rows.map((row) => {
                  const project = row.projectId ? projectById.get(row.projectId) : undefined;
                  const invoices = project?.invoices ?? [];
                  return (
                    <div
                      key={row.key}
                      className="space-y-2 rounded-md border bg-muted/30 p-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <Combobox
                          className="min-w-0 flex-1"
                          value={row.projectId}
                          onValueChange={(v) => setProject(row, v)}
                          options={projectOptions}
                          placeholder="Projekt suchen…"
                          emptyLabel="Gemeinkosten (ohne Projekt)"
                          clearable
                          disabled={!editable || pending}
                        />
                        <Input
                          type="number"
                          step="0.01"
                          inputMode="decimal"
                          className="num w-32 text-right"
                          value={row.amount}
                          onChange={(e) => update(row.key, { amount: e.target.value })}
                          disabled={!editable || pending}
                          aria-label="Betrag netto"
                        />
                        {editable && (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => removeRow(row.key)}
                            disabled={pending}
                            aria-label="Zeile entfernen"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                      {row.projectId && (
                        <div className="grid grid-cols-2 gap-2">
                          <Select
                            value={row.costKind}
                            onValueChange={(v) => update(row.key, { costKind: v as CostKind })}
                            disabled={!editable || pending}
                          >
                            <SelectTrigger aria-label="Kostenart">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {PROJECT_KINDS.map((k) => (
                                <SelectItem key={k} value={k}>
                                  {costKindLabel(k)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Select
                            value={row.invoiceId}
                            onValueChange={(v) => update(row.key, { invoiceId: v })}
                            disabled={!editable || pending || invoices.length === 0}
                          >
                            <SelectTrigger aria-label="Ausgangsrechnung">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={AUTO}>
                                {invoices.length === 0
                                  ? "Noch keine Ausgangsrechnung"
                                  : "Schlussrechnung (automatisch)"}
                              </SelectItem>
                              {invoices.map((i) => (
                                <SelectItem key={i.id} value={i.id}>
                                  {i.number}
                                  {i.isPrepayment ? " · Vorkasse" : ""}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                      {project && (
                        <Link
                          href={`/projects/${project.id}`}
                          className="block text-xs text-primary hover:underline"
                        >
                          Zum Projekt (Nachkalkulation im Tab Finanzen)
                        </Link>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 text-sm",
                rows.length > 0 && "border-t pt-3"
              )}
            >
              <span className="text-muted-foreground">
                Zugeordnet <span className="num-strong text-foreground">{formatCurrency(allocated)}</span>{" "}
                von <span className="num">{formatCurrency(total)}</span> netto
              </span>
              {editable && (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => addRow()} disabled={pending}>
                    <Plus className="h-4 w-4" /> Zeile
                  </Button>
                  <Button size="sm" onClick={handleSave} disabled={pending || !dirty || over}>
                    {pending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                    Zuordnung speichern
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
