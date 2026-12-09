"use client";

import { useTransition } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CheckCircle2, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import {
  marginPercent,
  projectCosting,
  type CostingInput,
  type CostingRowKey,
} from "@/lib/project-costing";
import { setProjectCostsFinal } from "./costs-actions";

/** Eine zugeordnete Eingangsrechnung als Beleg einer Kostenzeile. */
export interface CostDocVM {
  row: CostingRowKey;
  invoiceId: string;
  /** Lieferant, sonst Belegnummer */
  label: string;
  amount: number;
  /** Noch nicht geprüft (Status „Zu prüfen"). */
  unchecked: boolean;
}

const HINTS: Record<CostingRowKey, string> = {
  subhire: "Plan: Zumietungen im Kosten-Tab",
  freelancer: "Plan: Freelancer laut Einsatzplan",
  ownPersonnel: "aus Zeiterfassung und Einsatzplan",
  other: "Plan: Extrakosten · Ist: Handelsware, Transport, Sonstiges",
};

const minus = (n: number) => (n > 0 ? "−" + formatCurrency(n) : "—");

/**
 * Nachkalkulation im Finanzen-Tab: geplante Kosten gegen zugeordnete
 * Eingangsrechnungen. Die Rechenregeln liegen in lib/project-costing.ts.
 */
export function RecalculationCard({
  projectId,
  revenue,
  costing: input,
  docs,
  costsFinalAt,
}: {
  projectId: string;
  /** Umsatz netto laut Kalkulation. */
  revenue: number;
  costing: CostingInput;
  docs: CostDocVM[];
  costsFinalAt: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const costing = projectCosting(input);
  const final = input.costsFinal;

  const planResult = revenue - costing.plan;
  const result = revenue - costing.effective;
  const margin = marginPercent(revenue, costing.effective);
  const planMargin = marginPercent(revenue, costing.plan);
  const rows = costing.rows.filter((r) => r.plan > 0 || r.actual > 0);

  function toggleFinal() {
    startTransition(async () => {
      try {
        await setProjectCostsFinal(projectId, !final);
        toast.success(final ? "Kosten wieder offen" : "Kosten als vollständig markiert");
      } catch (e) {
        toastError(e, "Speichern");
      }
    });
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2">
          Nachkalkulation
          <InfoHint text="Interne Gewinnkontrolle: geplante Kosten gegen zugeordnete Eingangsrechnungen. Solange Rechnungen fehlen, zählt je Zeile der höhere Wert aus Plan und Ist. Mit „Kosten vollständig“ zählt nur noch das Ist. Nichts davon erscheint auf Angeboten oder Rechnungen." />
          <Badge variant={final ? "success" : "outline"}>
            {final ? "endgültig" : "vorläufig"}
          </Badge>
        </CardTitle>
        <div className="flex items-center gap-3">
          {final && costsFinalAt && (
            <span className="text-xs text-muted-foreground">
              vollständig seit {formatDate(costsFinalAt)}
            </span>
          )}
          <Button variant="outline" size="sm" onClick={toggleFinal} disabled={pending}>
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : final ? (
              <RotateCcw className="h-4 w-4" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            {final ? "Wieder öffnen" : "Kosten vollständig"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <Table density="dense" className="border-t">
          <TableHeader>
            <TableRow>
              <TableHead>Position</TableHead>
              <TableHead className="text-right">Plan</TableHead>
              <TableHead className="text-right">Ist</TableHead>
              <TableHead className="text-right">Abweichung</TableHead>
              <TableHead>Belege</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell className="font-medium">Umsatz (Netto)</TableCell>
              <TableCell className="num text-right">{formatCurrency(revenue)}</TableCell>
              <TableCell className="num-strong text-right">{formatCurrency(revenue)}</TableCell>
              <TableCell />
              <TableCell />
            </TableRow>
            {rows.map((r) => {
              const rowDocs = docs.filter((d) => d.row === r.key);
              // Positiv = günstiger als geplant.
              const diff = r.plan - r.actual;
              const open = r.expected > 0;
              return (
                <TableRow key={r.key}>
                  <TableCell>
                    <span className="text-muted-foreground">{r.label}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {HINTS[r.key]}
                    </span>
                  </TableCell>
                  <TableCell className="num text-right text-muted-foreground">
                    {minus(r.plan)}
                  </TableCell>
                  <TableCell className="num text-right">{minus(r.actual)}</TableCell>
                  <TableCell className="text-right">
                    {r.key === "ownPersonnel" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : open ? (
                      <span className="text-xs text-warning">
                        noch <span className="num">{formatCurrency(r.expected)}</span> erwartet
                      </span>
                    ) : Math.abs(diff) < 0.005 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <span className={cn("num", diff > 0 ? "text-success" : "text-destructive")}>
                        {diff > 0 ? "+" : "−"}
                        {formatCurrency(Math.abs(diff))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">
                    {rowDocs.length === 0 ? (
                      <span className="text-muted-foreground">
                        {r.key === "ownPersonnel" ? "Zeiteinträge" : "—"}
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                        {rowDocs.map((d) => (
                          <Link
                            key={d.invoiceId}
                            href={`/finances/incoming/${d.invoiceId}`}
                            className="text-primary hover:underline"
                            title={d.unchecked ? "noch nicht geprüft" : undefined}
                          >
                            {d.label}
                            {d.unchecked ? " (ungeprüft)" : ""}
                          </Link>
                        ))}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            <TableRow
              className={cn(
                "border-t-2",
                result >= 0 ? "bg-success-subtle" : "bg-destructive-subtle"
              )}
            >
              <TableCell className="text-base font-bold">
                Ergebnis
                {margin !== null && (
                  <span
                    className={cn(
                      "ml-2 text-xs font-medium",
                      result >= 0 ? "text-success" : "text-destructive"
                    )}
                  >
                    Marge {margin.toFixed(1)} %
                  </span>
                )}
              </TableCell>
              <TableCell className="num text-right text-muted-foreground">
                {formatCurrency(planResult)}
                {planMargin !== null && (
                  <span className="block font-sans text-[11px]">{planMargin.toFixed(1)} %</span>
                )}
              </TableCell>
              <TableCell
                className={cn(
                  "num text-right text-base font-bold",
                  result >= 0 ? "text-success" : "text-destructive"
                )}
              >
                {formatCurrency(result)}
              </TableCell>
              <TableCell className="text-right">
                {Math.abs(result - planResult) >= 0.005 && (
                  <span
                    className={cn(
                      "num",
                      result >= planResult ? "text-success" : "text-destructive"
                    )}
                  >
                    {result >= planResult ? "+" : "−"}
                    {formatCurrency(Math.abs(result - planResult))}
                  </span>
                )}
              </TableCell>
              <TableCell />
            </TableRow>
          </TableBody>
        </Table>
        {costing.expected > 0 && (
          <p className="border-t px-2 py-1.5 text-xs text-muted-foreground">
            <span className="num">{formatCurrency(costing.expected)}</span> geplante Kosten sind
            noch nicht durch Eingangsrechnungen gedeckt und zählen als erwartet. Sind alle
            Rechnungen da, macht „Kosten vollständig“ die Marge endgültig.
          </p>
        )}
        {result < 0 && (
          <p className="border-t px-2 py-1.5 text-xs font-medium text-destructive">
            Achtung: Die Kosten übersteigen den Umsatz — dieses Projekt ist aktuell nicht
            profitabel.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
