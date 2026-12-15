"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FileArchive, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import type { VatPeriod } from "@/lib/vat-periods";
import { createTaxExport } from "./actions";
import { unwrap } from "@/lib/action-result";

type Preset = "period" | "quarter" | "year" | "custom";

const pad = (n: number) => String(n).padStart(2, "0");

function quarterOf(day: string): { start: string; end: string; label: string } {
  const year = Number(day.slice(0, 4));
  const quarter = Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
  const last = quarter * 3;
  const lastDay = new Date(Date.UTC(year, last, 0)).getUTCDate();
  return {
    start: `${year}-${pad(last - 2)}-01`,
    end: `${year}-${pad(last)}-${pad(lastDay)}`,
    label: `${quarter}. Quartal ${year}`,
  };
}

/**
 * Export fürs Steuerbüro: Zeitraum und Umfang wählen, dann entsteht ein ZIP
 * mit Excel-Tabelle und gestempelten Belegen.
 */
export function ExportDialog({
  open,
  onOpenChange,
  period,
  uncheckedCount,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  period: VatPeriod;
  uncheckedCount: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [preset, setPreset] = useState<Preset>("period");
  const [customStart, setCustomStart] = useState(period.start);
  const [customEnd, setCustomEnd] = useState(period.end);
  const [incomingFiles, setIncomingFiles] = useState(true);
  const [outgoingPdfs, setOutgoingPdfs] = useState(false);
  const [includeUnchecked, setIncludeUnchecked] = useState(false);

  const year = period.start.slice(0, 4);
  const quarter = quarterOf(period.start);
  const presets: { value: Preset; label: string; start: string; end: string }[] = [
    { value: "period", label: period.label, start: period.start, end: period.end },
    ...(period.interval === "MONTH"
      ? [{ value: "quarter" as const, label: quarter.label, start: quarter.start, end: quarter.end }]
      : []),
    { value: "year", label: `Jahr ${year}`, start: `${year}-01-01`, end: `${year}-12-31` },
    { value: "custom", label: "Frei wählen", start: customStart, end: customEnd },
  ];
  const range = presets.find((p) => p.value === preset) ?? presets[0];

  function handleExport() {
    startTransition(async () => {
      try {
        const result = unwrap(await createTaxExport({
          start: range.start,
          end: range.end,
          incomingFiles,
          outgoingPdfs,
          includeUnchecked,
        }));
        const { counts } = result;
        toast.success("Export erstellt", {
          description: `${counts.outgoing} Ausgangs- und ${counts.incoming} Eingangsrechnungen, ${counts.files} Dateien${
            counts.missing > 0 ? ` · ${counts.missing} nicht beigelegt (siehe LIESMICH.txt)` : ""
          }`,
        });
        onOpenChange(false);
        router.refresh();
        // Download starten — der Link bleibt in der Liste der Exporte.
        window.location.assign(result.url);
      } catch (e) {
        toastError(e, "Export");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export für Steuerberater</DialogTitle>
          <DialogDescription>
            Ein ZIP mit einer Excel-Datei (Ausgangsrechnungen, Eingangsrechnungen, Zuordnung,
            Voranmeldung) und den Belegen. Jeder Beleg trägt Belegnummer, Typ und zugehörige
            Ausgangsrechnung im Dateinamen und als Stempel auf Seite 1.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Zeitraum</Label>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setPreset(p.value)}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-sm transition-colors hover:border-primary",
                    preset === p.value
                      ? "border-primary bg-primary-subtle font-medium text-primary"
                      : "bg-card text-muted-foreground"
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {preset === "custom" && (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="export-start">Von</Label>
                  <Input
                    id="export-start"
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="export-end">Bis</Label>
                  <Input
                    id="export-end"
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label>Was soll rein?</Label>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked disabled className="mt-0.5" />
              <span>Excel-Tabelle</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={incomingFiles}
                onCheckedChange={(c) => setIncomingFiles(c === true)}
              />
              <span>Belege der Eingangsrechnungen, gestempelt</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={outgoingPdfs}
                onCheckedChange={(c) => setOutgoingPdfs(c === true)}
              />
              <span>PDFs der Ausgangsrechnungen beilegen</span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={includeUnchecked}
                onCheckedChange={(c) => setIncludeUnchecked(c === true)}
              />
              <span>
                Auch ungeprüfte Eingangsrechnungen aufnehmen
                {uncheckedCount > 0 && (
                  <span className="text-muted-foreground">
                    {" "}
                    ({uncheckedCount} in {period.label} noch „Zu prüfen“)
                  </span>
                )}
              </span>
            </label>
          </div>

          <p className="text-xs text-muted-foreground">
            Ausgangsrechnungen: alle mit Rechnungsdatum oder Zahlungseingang im Zeitraum.
            Eingangsrechnungen: alle mit Rechnungsdatum im Zeitraum.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Abbrechen
          </Button>
          <Button onClick={handleExport} disabled={pending || !range.start || !range.end}>
            {pending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileArchive className="h-4 w-4" />
            )}
            {pending ? "Wird erstellt …" : "ZIP erstellen"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
