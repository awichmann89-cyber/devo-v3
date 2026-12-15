"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";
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
import { AlertTriangle, Loader2, Plus, RefreshCw, ScanText } from "lucide-react";
import { toast } from "sonner";
import { formatCurrency } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import { formatIban } from "@/lib/company-footer";
import { normalizeIban } from "@/lib/giro-code";
import { normalizeCompanyName } from "@/lib/invoice-extraction/names";
import type {
  ExtractedLine,
  StoredExtraction,
  SupplierMatchReason,
} from "@/lib/invoice-extraction/types";
import { createSupplierFromExtraction, rerunInvoiceExtraction } from "../actions";
import type { IncomingInvoiceVM } from "../vm";
import { unwrap } from "@/lib/action-result";

const MATCH_LABEL: Record<SupplierMatchReason, string> = {
  vatId: "USt-ID",
  iban: "IBAN",
  name: "Namen",
  email: "E-Mail-Adresse",
};

const number = (n: number) =>
  new Intl.NumberFormat("de-DE", { maximumFractionDigits: 3 }).format(n);

/**
 * Zeigt, was die automatische Erkennung auf dem Beleg gefunden hat: Stand,
 * Rechnungssteller, Warnungen und Positionen. Die erkannten Werte stehen
 * bereits im Formular darunter — hier sieht man, woher sie kommen.
 */
export function ExtractionCard({
  invoice,
  canWrite,
  showLines,
  onSupplierCreated,
}: {
  invoice: IncomingInvoiceVM;
  canWrite: boolean;
  /** Der aus dem Beleg angelegte Lieferant — das Formular übernimmt ihn. */
  onSupplierCreated: (supplierId: string) => void;
  /** Positionen in der Karte zeigen (bei XML stehen sie in der Belegvorschau). */
  showLines: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const state = invoice.extractionState;
  const data = invoice.extraction;

  // Die Erkennung läuft nach dem Upload im Hintergrund — nachladen, bis sie fertig ist.
  useEffect(() => {
    if (state !== "running") return;
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [state, router]);

  if (!invoice.blobUrl) return null;

  function handleRerun() {
    startTransition(async () => {
      try {
        const result = unwrap(await rerunInvoiceExtraction(invoice.id));
        if (result.status === "DONE") toast.success("Beleg ausgelesen");
        else if (result.error) toast.error(result.error);
        router.refresh();
      } catch (e) {
        toastError(e, "Auslesen");
      }
    });
  }

  function handleCreateSupplier() {
    startTransition(async () => {
      try {
        const created = unwrap(await createSupplierFromExtraction(invoice.id));
        toast.success(`Lieferant „${created.name}“ angelegt`);
        onSupplierCreated(created.id);
        router.refresh();
      } catch (e) {
        toastError(e, "Lieferant anlegen");
      }
    });
  }

  const rerunButton = canWrite && invoice.status === "INBOX" && (
    <Button variant="outline" size="sm" onClick={handleRerun} disabled={pending}>
      {pending ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <RefreshCw className="h-4 w-4" />
      )}
      {state === "none" ? "Jetzt auslesen" : "Erneut auslesen"}
    </Button>
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2">
          <ScanText className="h-4 w-4" />
          Erkennung
          <InfoHint text="E-Rechnungen (XRechnung, ZUGFeRD) werden direkt gelesen, andere PDFs und Fotos per KI. Die Erkennung füllt nur leere Felder vor — geprüft und freigegeben wird weiterhin von Hand." />
          {state === "done" && data && (
            <Badge variant={invoice.extractionMethod === "AI" ? "info" : "success"} size="sm">
              {data.format}
            </Badge>
          )}
        </CardTitle>
        {state !== "running" && state !== "done" && rerunButton}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {state === "running" && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Der Beleg wird ausgelesen. Die Felder füllen sich gleich von selbst.
          </p>
        )}
        {state === "none" && (
          <p className="text-muted-foreground">
            Dieser Beleg wurde nicht automatisch ausgelesen.
          </p>
        )}
        {state === "failed" && (
          <Notice tone="warning">
            {invoice.extractionError ?? "Die Erkennung ist fehlgeschlagen."} Die Felder
            lassen sich von Hand ausfüllen.
          </Notice>
        )}
        {state === "done" && data && (
          <ExtractionResult
            invoice={invoice}
            data={data}
            showLines={showLines}
            canWrite={canWrite}
            pending={pending}
            onCreateSupplier={handleCreateSupplier}
          />
        )}
      </CardContent>
    </Card>
  );
}

function ExtractionResult({
  invoice,
  data,
  showLines,
  canWrite,
  pending,
  onCreateSupplier,
}: {
  invoice: IncomingInvoiceVM;
  data: StoredExtraction;
  showLines: boolean;
  canWrite: boolean;
  pending: boolean;
  onCreateSupplier: () => void;
}) {
  const seller = data.seller;
  const sellerIban = normalizeIban(seller.iban);
  const supplierIban = normalizeIban(invoice.supplierIban);
  const ibanDiffers = Boolean(sellerIban && supplierIban && sellerIban !== supplierIban);
  const addressLine = [seller.street, [seller.zip, seller.city].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  const foreignCurrency = data.currency && data.currency.toUpperCase() !== "EUR";
  const nameDiffers = Boolean(
    seller.name &&
      invoice.supplierName &&
      normalizeCompanyName(seller.name) !== normalizeCompanyName(invoice.supplierName)
  );

  return (
    <>
      {!data.isInvoice && (
        <Notice tone="warning">
          Das Dokument sieht nicht nach einer Rechnung aus. Es wurden keine Felder
          vorbefüllt.
        </Notice>
      )}
      {ibanDiffers && (
        <Notice tone="destructive">
          Die IBAN auf dem Beleg ({formatIban(sellerIban)}) weicht von der beim Lieferanten
          hinterlegten ab ({formatIban(supplierIban)}). Der GiroCode nutzt die hinterlegte
          IBAN. Vor der Zahlung beim Lieferanten auf bekanntem Weg nachfragen — geänderte
          Bankdaten sind ein typisches Betrugsmuster.
        </Notice>
      )}
      {foreignCurrency && (
        <Notice tone="warning">
          Die Rechnung lautet auf {data.currency}. Die Beträge wurden unverändert
          übernommen und nicht in Euro umgerechnet.
        </Notice>
      )}
      {data.isCreditNote && (
        <p className="text-muted-foreground">
          Als Gutschrift erkannt — die Beträge sind negativ.
        </p>
      )}
      {invoice.extractionMethod === "AI" && data.isInvoice && (
        <p className="text-muted-foreground">
          Per KI gelesen. Bitte Beträge, Rechnungsnummer und Datum mit dem Beleg
          vergleichen.
        </p>
      )}

      {data.isInvoice && (
        <div className="rounded-md border p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">Rechnungssteller laut Beleg</div>
              <div className="font-medium">{seller.name ?? "nicht erkannt"}</div>
              {addressLine && <div className="text-muted-foreground">{addressLine}</div>}
              <div className="text-muted-foreground">
                {[
                  seller.vatId && `USt-ID ${seller.vatId}`,
                  sellerIban && `IBAN ${formatIban(sellerIban)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            {!invoice.supplierId && seller.name && canWrite && invoice.status === "INBOX" && (
              <Button variant="outline" size="sm" onClick={onCreateSupplier} disabled={pending}>
                <Plus className="h-4 w-4" /> Als Lieferant anlegen
              </Button>
            )}
          </div>
          {invoice.supplierId && data.supplierMatchedBy && (
            <div className="mt-2 text-xs text-muted-foreground">
              Lieferant erkannt über {MATCH_LABEL[data.supplierMatchedBy]}.
            </div>
          )}
          {nameDiffers && (
            <div className="mt-2 text-xs text-warning">
              Der Name auf dem Beleg weicht vom eingetragenen Lieferanten „
              {invoice.supplierName}“ ab — bitte prüfen, ob die Zuordnung stimmt.
            </div>
          )}
          {!invoice.supplierId && seller.name && (
            <div className="mt-2 text-xs text-muted-foreground">
              Kein passender Lieferant im Stamm gefunden.
            </div>
          )}
        </div>
      )}

      {data.paymentTerms && (
        <div>
          <div className="text-xs text-muted-foreground">Zahlungsbedingungen</div>
          <div>{data.paymentTerms}</div>
        </div>
      )}

      {showLines && data.lines.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            {data.lines.length === 1 ? "1 Position" : `${data.lines.length} Positionen`}
          </summary>
          <div className="mt-2">
            <ExtractedLinesTable lines={data.lines} />
          </div>
        </details>
      )}
    </>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: "warning" | "destructive";
  children: React.ReactNode;
}) {
  return (
    <div
      className={
        tone === "destructive"
          ? "flex gap-2 rounded-md bg-destructive-subtle p-3 text-destructive"
          : "flex gap-2 rounded-md bg-warning-subtle p-3 text-warning"
      }
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>{children}</div>
    </div>
  );
}

/** Positionen einer Rechnung, wie sie die Erkennung gelesen hat. */
export function ExtractedLinesTable({ lines }: { lines: ExtractedLine[] }) {
  return (
    <Table density="dense" className="rounded-md border">
      <TableHeader>
        <TableRow>
          <TableHead>Position</TableHead>
          <TableHead className="text-right">Menge</TableHead>
          <TableHead className="text-right">Einzelpreis</TableHead>
          <TableHead className="text-right">Netto</TableHead>
          <TableHead className="text-right">USt</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line, i) => (
          <TableRow key={i}>
            <TableCell>{line.description}</TableCell>
            <TableCell className="num text-right">
              {line.quantity !== null ? number(line.quantity) : "—"}
            </TableCell>
            <TableCell className="num text-right">
              {line.unitPrice !== null ? formatCurrency(line.unitPrice) : "—"}
            </TableCell>
            <TableCell className="num text-right">
              {line.netAmount !== null ? formatCurrency(line.netAmount) : "—"}
            </TableCell>
            <TableCell className="num text-right text-muted-foreground">
              {line.vatPercent !== null ? `${number(line.vatPercent)} %` : "—"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
