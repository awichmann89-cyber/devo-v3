"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatTile, StatTileGrid } from "@/components/ui/stat-tile";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileArchive,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { cn, formatCurrency, formatDateTime } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import type { VatFormRow, VatPurchaseItem, VatSaleItem } from "@/lib/vat";
import { formatDay, type VatPeriod } from "@/lib/vat-periods";
import { fileVatReturn, unfileVatReturn } from "./actions";
import { ExportDialog } from "./export-dialog";
import { unwrap } from "@/lib/action-result";

export interface TaxExportVM {
  id: string;
  rangeStart: string;
  rangeEnd: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  url: string;
  createdAt: string;
}

const signed = (n: number) => formatCurrency(n);

function daysBetween(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) /
      86_400_000
  );
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
}

export function TaxView({
  period,
  previousKey,
  nextKey,
  currentKey,
  yearPeriods,
  extension,
  today,
  ended,
  filed,
  rows,
  payable,
  sales,
  purchases,
  uncheckedCount,
  exports,
  canWrite,
}: {
  period: VatPeriod;
  previousKey: string;
  nextKey: string;
  currentKey: string;
  yearPeriods: { key: string; label: string; filed: boolean }[];
  extension: boolean;
  today: string;
  ended: boolean;
  filed: { id: string; filedDay: string; canUndo: boolean } | null;
  rows: VatFormRow[];
  payable: number;
  sales: VatSaleItem[];
  purchases: VatPurchaseItem[];
  uncheckedCount: number;
  exports: TaxExportVM[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [fileDialog, setFileDialog] = useState(false);
  const [undoDialog, setUndoDialog] = useState(false);
  const [exportDialog, setExportDialog] = useState(false);

  const outputTax = sales.reduce((s, i) => s + i.tax, 0);
  const inputTax = purchases.filter((p) => !p.reverseCharge).reduce((s, p) => s + p.tax, 0);
  const lateCount = sales.filter((s) => s.late).length + purchases.filter((p) => p.late).length;
  const dueIn = daysBetween(today, period.dueDay);

  function run(action: () => Promise<void>, done: string, failed: string) {
    startTransition(async () => {
      try {
        await action();
        toast.success(done);
        setFileDialog(false);
        setUndoDialog(false);
        // Beim angezeigten Zeitraum bleiben — ohne Schlüssel spränge die Seite
        // nach der Abgabe zum nächsten offenen.
        router.replace(`/finances/tax?p=${period.key}`);
        router.refresh();
      } catch (e) {
        toastError(e, failed);
      }
    });
  }

  const dueHint = filed
    ? `abgegeben am ${formatDay(filed.filedDay)}`
    : !ended
      ? "Zeitraum läuft noch"
      : dueIn < 0
        ? `seit ${-dueIn} ${dueIn === -1 ? "Tag" : "Tagen"} überfällig`
        : dueIn === 0
          ? "heute fällig"
          : `in ${dueIn} ${dueIn === 1 ? "Tag" : "Tagen"}`;

  return (
    <div className="space-y-4">
      {/* ---------- Zeitraum ---------- */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" asChild aria-label="Vorheriger Zeitraum">
            <Link href={`/finances/tax?p=${previousKey}`}>
              <ChevronLeft className="h-4 w-4" />
            </Link>
          </Button>
          <div className="min-w-44 text-center">
            <div className="text-lg font-semibold">{period.label}</div>
            <div className="text-xs text-muted-foreground">
              {period.interval === "QUARTER" ? "vierteljährlich" : "monatlich"} ·
              Ist-Versteuerung{extension && " · Dauerfristverlängerung"}
            </div>
          </div>
          <Button variant="outline" size="icon" asChild aria-label="Nächster Zeitraum">
            <Link href={`/finances/tax?p=${nextKey}`}>
              <ChevronRight className="h-4 w-4" />
            </Link>
          </Button>
          {filed ? (
            <Badge variant="success">abgegeben</Badge>
          ) : ended ? (
            <Badge variant={dueIn < 0 ? "destructive" : "default"}>offen</Badge>
          ) : (
            <Badge variant="outline">läuft noch</Badge>
          )}
          {period.key !== currentKey && (
            <Button variant="ghost" size="sm" asChild>
              <Link href={`/finances/tax?p=${currentKey}`}>Laufender Zeitraum</Link>
            </Button>
          )}
        </div>
        <Button variant="outline" onClick={() => setExportDialog(true)} disabled={!canWrite}>
          <FileArchive className="h-4 w-4" /> Export für Steuerberater
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {yearPeriods.map((p) => (
          <Link
            key={p.key}
            href={`/finances/tax?p=${p.key}`}
            className={cn(
              "rounded-md border px-2 py-1 text-xs transition-colors hover:border-primary",
              p.key === period.key
                ? "border-primary bg-primary-subtle font-medium text-primary"
                : "bg-card text-muted-foreground"
            )}
          >
            {p.label.replace(/ \d{4}$/, "")}
            {p.filed && <CheckCircle2 className="ml-1 inline h-3 w-3 text-success" />}
          </Link>
        ))}
      </div>

      <StatTileGrid className="lg:grid-cols-4">
        <StatTile
          label="Umsatzsteuer"
          value={formatCurrency(outputTax)}
          hint={`${sales.length} ${sales.length === 1 ? "Zahlungseingang" : "Zahlungseingänge"}`}
          tone="info"
        />
        <StatTile
          label="Vorsteuer"
          value={formatCurrency(inputTax)}
          hint={`${purchases.length} ${purchases.length === 1 ? "Eingangsrechnung" : "Eingangsrechnungen"}`}
          tone="success"
        />
        <StatTile
          label={payable < 0 ? "Erstattung" : "Vorauszahlung"}
          value={formatCurrency(Math.abs(payable))}
          hint={filed ? "Stand bei Abgabe" : "vorläufig"}
          tone={payable < 0 ? "success" : "default"}
        />
        <StatTile
          label="Abgabefrist"
          value={formatDay(period.dueDay)}
          hint={dueHint}
          tone={filed ? "success" : ended && dueIn < 0 ? "destructive" : ended && dueIn <= 3 ? "warning" : "muted"}
        />
      </StatTileGrid>

      {(uncheckedCount > 0 || lateCount > 0) && (
        <div className="space-y-2">
          {uncheckedCount > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-warning-subtle p-3 text-sm text-warning">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {uncheckedCount === 1
                  ? "Eine Eingangsrechnung mit Datum in diesem Zeitraum ist noch „Zu prüfen“ und fehlt hier."
                  : `${uncheckedCount} Eingangsrechnungen mit Datum in diesem Zeitraum sind noch „Zu prüfen“ und fehlen hier.`}
              </span>
              <Link href="/finances/incoming" className="font-medium underline">
                Jetzt prüfen
              </Link>
            </div>
          )}
          {lateCount > 0 && (
            <div className="rounded-lg bg-info-subtle p-3 text-sm text-info">
              {lateCount === 1 ? "Ein Vorgang stammt" : `${lateCount} Vorgänge stammen`} aus
              früheren, bereits abgegebenen Zeiträumen und {lateCount === 1 ? "zählt" : "zählen"}{" "}
              deshalb hier mit (unten als „Nachzügler“ markiert).
            </div>
          )}
        </div>
      )}

      {/* ---------- Kennziffern ---------- */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <CardTitle className="flex items-center gap-2">
            Umsatzsteuer-Voranmeldung
            <InfoHint text="Ist-Versteuerung: Die Umsatzsteuer zählt im Zeitraum des Zahlungseingangs einer Ausgangsrechnung. Die Vorsteuer zählt nach dem Rechnungsdatum der geprüften Eingangsrechnung. Die Werte stehen nach Kennziffern zum Übertragen in ELSTER bereit; Cratel übermittelt nichts selbst." />
          </CardTitle>
          {canWrite &&
            (filed ? (
              filed.canUndo && (
                <Button variant="outline" size="sm" onClick={() => setUndoDialog(true)} disabled={pending}>
                  <RotateCcw className="h-4 w-4" /> Abgabe zurücknehmen
                </Button>
              )
            ) : (
              <Button size="sm" onClick={() => setFileDialog(true)} disabled={pending || !ended}>
                <CheckCircle2 className="h-4 w-4" /> Als abgegeben markieren
              </Button>
            ))}
        </CardHeader>
        <CardContent className="p-0">
          <Table density="dense" className="border-t">
            <TableHeader>
              <TableRow>
                <TableHead className="w-24">Kennziffer</TableHead>
                <TableHead>Bezeichnung</TableHead>
                <TableHead className="text-right">Bemessung</TableHead>
                <TableHead className="text-right">Steuer</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, i) => (
                <TableRow key={i} className={cn(row.total && "bg-secondary font-medium")}>
                  <TableCell className="num">{row.code}</TableCell>
                  <TableCell>
                    {row.label}
                    {row.hint && (
                      <span className="block text-[11px] text-muted-foreground">{row.hint}</span>
                    )}
                  </TableCell>
                  <TableCell className="num text-right">
                    {row.base !== null ? formatCurrency(row.base) : "—"}
                  </TableCell>
                  <TableCell className={cn("text-right", row.total ? "num-strong" : "num")}>
                    {row.tax !== null ? signed(row.tax) : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="border-t px-4 py-3 text-xs text-muted-foreground">
            ELSTER erwartet die Bemessungsgrundlagen in vollen Euro (abgerundet); die Steuer
            wird dort neu berechnet und kann um Cent abweichen. Die Zuordnung der Kennziffern
            bitte einmal mit dem Steuerbüro abstimmen.
          </p>
        </CardContent>
      </Card>

      {/* ---------- Vorgänge ---------- */}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Zahlungseingänge</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {sales.length === 0 ? (
              <EmptyState bare title="Keine Zahlungseingänge in diesem Zeitraum." />
            ) : (
              <Table density="dense" className="border-t">
                <TableHeader>
                  <TableRow>
                    <TableHead>Rechnung</TableHead>
                    <TableHead>Bezahlt am</TableHead>
                    <TableHead className="text-right">Netto</TableHead>
                    <TableHead className="text-right">USt</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sales.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        <Link href={`/projects/${s.projectId}?tab=finances`} className="font-medium hover:underline">
                          {s.number}
                        </Link>
                        {s.isPrepayment && " · Vorkasse"}
                        <span className="block text-[11px] text-muted-foreground">
                          {s.customerName ?? s.projectName}
                        </span>
                      </TableCell>
                      <TableCell>
                        {formatDay(s.day)}
                        {s.late && (
                          <Badge variant="info" size="sm" className="ml-1.5">
                            Nachzügler
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="num text-right">{formatCurrency(s.net)}</TableCell>
                      <TableCell className="num text-right">
                        {formatCurrency(s.tax)}
                        <span className="block text-[11px] text-muted-foreground">
                          {String(s.rate).replace(".", ",")} %
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Eingangsrechnungen</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {purchases.length === 0 ? (
              <EmptyState bare title="Keine geprüften Eingangsrechnungen in diesem Zeitraum." />
            ) : (
              <Table density="dense" className="border-t">
                <TableHeader>
                  <TableRow>
                    <TableHead>Beleg</TableHead>
                    <TableHead>Rechnungsdatum</TableHead>
                    <TableHead className="text-right">Netto</TableHead>
                    <TableHead className="text-right">Vorsteuer</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {purchases.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell>
                        <Link href={`/finances/incoming/${p.id}`} className="font-medium hover:underline">
                          {p.docNumber}
                        </Link>
                        <span className="block text-[11px] text-muted-foreground">
                          {p.supplierName ?? "ohne Lieferant"}
                          {p.number && ` · ${p.number}`}
                        </span>
                      </TableCell>
                      <TableCell>
                        {formatDay(p.day)}
                        {p.late && (
                          <Badge variant="info" size="sm" className="ml-1.5">
                            Nachzügler
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="num text-right">{formatCurrency(p.net)}</TableCell>
                      <TableCell className="num text-right">
                        {formatCurrency(p.tax)}
                        {p.reverseCharge && (
                          <span className="block text-[11px] text-muted-foreground">§ 13b</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ---------- Exporte ---------- */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Exporte fürs Steuerbüro
            <InfoHint text="Jeder Export wird mit Zeitraum, Zeitpunkt und Prüfsumme festgehalten und lässt sich erneut herunterladen. Das ZIP enthält eine Excel-Datei und die gestempelten Belege." />
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {exports.length === 0 ? (
            <EmptyState
              bare
              icon={FileArchive}
              title="Noch kein Export erstellt."
              hint="„Export für Steuerberater“ erzeugt ein ZIP mit Excel-Tabelle und allen Belegen des gewählten Zeitraums."
            />
          ) : (
            <Table density="dense" className="border-t">
              <TableHeader>
                <TableRow>
                  <TableHead>Zeitraum</TableHead>
                  <TableHead>Erstellt</TableHead>
                  <TableHead>Datei</TableHead>
                  <TableHead>Prüfsumme (SHA-256)</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {exports.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      {formatDay(e.rangeStart)} – {formatDay(e.rangeEnd)}
                    </TableCell>
                    <TableCell>{formatDateTime(e.createdAt)}</TableCell>
                    <TableCell>
                      {e.fileName}
                      <span className="block text-[11px] text-muted-foreground">
                        {megabytes(e.sizeBytes)}
                      </span>
                    </TableCell>
                    <TableCell className="num text-muted-foreground" title={e.sha256}>
                      {e.sha256.slice(0, 16)}…
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" asChild>
                        <a href={e.url}>
                          <Download className="h-4 w-4" /> Herunterladen
                        </a>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={fileDialog}
        onOpenChange={setFileDialog}
        variant="default"
        title={`${period.label} als abgegeben markieren?`}
        description={
          <>
            Die Kennziffern werden so festgehalten, wie sie jetzt hier stehen (
            {payable < 0 ? "Erstattung" : "Vorauszahlung"}{" "}
            <strong>{formatCurrency(Math.abs(payable))}</strong>). Zahlungen und Rechnungen, die
            danach noch für diesen Zeitraum erfasst werden, zählen im nächsten offenen Zeitraum
            mit.
            {uncheckedCount > 0 && (
              <>
                {" "}
                <strong>
                  Achtung: {uncheckedCount}{" "}
                  {uncheckedCount === 1 ? "Eingangsrechnung ist" : "Eingangsrechnungen sind"} noch
                  ungeprüft.
                </strong>
              </>
            )}
          </>
        }
        confirmLabel="Als abgegeben markieren"
        pending={pending}
        onConfirm={() =>
          run(() => fileVatReturn(period.key).then(unwrap), `${period.label} als abgegeben markiert`, "Markieren")
        }
      />
      <ConfirmDialog
        open={undoDialog}
        onOpenChange={setUndoDialog}
        title="Abgabe zurücknehmen?"
        description={`${period.label} wird wieder offen und neu berechnet. Die bei der Abgabe festgehaltenen Kennziffern gehen verloren.`}
        confirmLabel="Zurücknehmen"
        pending={pending}
        onConfirm={() =>
          filed && run(() => unfileVatReturn(filed.id).then(unwrap), "Abgabe zurückgenommen", "Zurücknehmen")
        }
      />
      <ExportDialog
        open={exportDialog}
        onOpenChange={setExportDialog}
        period={period}
        uncheckedCount={uncheckedCount}
      />
    </div>
  );
}
