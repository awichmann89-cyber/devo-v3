"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { RowAction, RowActions } from "@/components/ui/row-actions";
import { Loader2, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast";
import { deleteVatRule, saveVatRule } from "./vat-actions";
import { unwrap } from "@/lib/action-result";

export interface VatRuleVM {
  id: string;
  fromYear: number;
  interval: "MONTH" | "QUARTER";
  extension: boolean;
}

const INTERVAL_LABEL = { MONTH: "monatlich", QUARTER: "vierteljährlich" } as const;

/**
 * Abgabe-Rhythmus der Umsatzsteuer-Voranmeldung. Das Finanzamt legt ihn je
 * Kalenderjahr fest — eine Zeile gilt ab ihrem Jahr, bis eine spätere greift.
 */
export function VatRulesCard({ rules, currentYear }: { rules: VatRuleVM[]; currentYear: number }) {
  const [pending, startTransition] = useTransition();
  const [fromYear, setFromYear] = useState(String(currentYear));
  const [interval, setInterval] = useState<"MONTH" | "QUARTER">("MONTH");
  const [extension, setExtension] = useState(false);

  function handleSave() {
    startTransition(async () => {
      try {
        unwrap(await saveVatRule({ fromYear, interval, extension }));
        toast.success(`Rhythmus ab ${fromYear} gespeichert`);
      } catch (e) {
        toastError(e, "Speichern");
      }
    });
  }

  function handleDelete(rule: VatRuleVM) {
    startTransition(async () => {
      try {
        unwrap(await deleteVatRule(rule.id));
        toast.success(`Regel ab ${rule.fromYear} gelöscht`);
      } catch (e) {
        toastError(e, "Löschen");
      }
    });
  }

  return (
    <div className="space-y-4">
      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Noch nichts hinterlegt — Cratel rechnet monatlich und ohne Dauerfristverlängerung.
        </p>
      ) : (
        <Table density="dense" className="rounded-md border">
          <TableHeader>
            <TableRow>
              <TableHead>Gilt ab</TableHead>
              <TableHead>Rhythmus</TableHead>
              <TableHead>Dauerfristverlängerung</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.map((rule) => (
              <TableRow key={rule.id}>
                <TableCell className="num">{rule.fromYear}</TableCell>
                <TableCell>{INTERVAL_LABEL[rule.interval]}</TableCell>
                <TableCell>{rule.extension ? "ja (Abgabe einen Monat später)" : "nein"}</TableCell>
                <TableCell>
                  <RowActions>
                    <RowAction
                      icon={Trash2}
                      label="Regel löschen"
                      destructive
                      onClick={() => handleDelete(rule)}
                    />
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <fieldset disabled={pending} className="flex flex-wrap items-end gap-3">
        <div className="space-y-2">
          <Label htmlFor="vat-year">Gilt ab Jahr</Label>
          <Input
            id="vat-year"
            type="number"
            className="w-28"
            value={fromYear}
            onChange={(e) => setFromYear(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="vat-interval">Rhythmus</Label>
          <Select value={interval} onValueChange={(v) => setInterval(v as "MONTH" | "QUARTER")}>
            <SelectTrigger id="vat-interval" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="MONTH">monatlich</SelectItem>
              <SelectItem value="QUARTER">vierteljährlich</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label className="flex h-9 items-center gap-2 text-sm">
          <Checkbox checked={extension} onCheckedChange={(c) => setExtension(c === true)} />
          Dauerfristverlängerung
        </label>
        <Button onClick={handleSave}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Speichern
        </Button>
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Eine Zeile für ein Jahr, das schon hinterlegt ist, ersetzt die bisherige.
      </p>
    </div>
  );
}
