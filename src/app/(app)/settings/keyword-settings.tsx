"use client";

import { useEffect, useState, useTransition } from "react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Eye, EyeOff, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast";
import { unwrap } from "@/lib/action-result";
import {
  deleteMailKeywordRule,
  saveMailKeywordRule,
  setMailKeywordRuleActive,
} from "./keyword-actions";

export interface MailKeywordRuleVM {
  id: string;
  phrase: string;
  label: string;
  active: boolean;
}

/**
 * Schlagwörter für das Eingangspostfach: Steht die Wortfolge in Betreff oder
 * Text einer Mail, tragen die Belege daraus den Hinweis.
 */
export function MailKeywordRulesCard({ rules }: { rules: MailKeywordRuleVM[] }) {
  const [editing, setEditing] = useState<MailKeywordRuleVM | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<MailKeywordRuleVM | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<void>, failed: string) {
    startTransition(async () => {
      try {
        await action();
      } catch (e) {
        toastError(e, failed);
      }
    });
  }

  return (
    <div className="space-y-3">
      <Table density="comfortable">
        <TableHeader>
          <TableRow>
            <TableHead>Schlagwort in der E-Mail</TableHead>
            <TableHead>Hinweis am Beleg</TableHead>
            <TableHead className="w-[112px]"></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rules.length === 0 && (
            <TableEmpty colSpan={3} hasData={false} entity="Schlagwörter" />
          )}
          {rules.map((r) => (
            <TableRow key={r.id} className={r.active ? undefined : "opacity-60"}>
              <TableCell className="font-medium">
                <span className="flex flex-wrap items-center gap-2">
                  „{r.phrase}“
                  {!r.active && <Badge variant="outline">Inaktiv</Badge>}
                </span>
              </TableCell>
              <TableCell>
                <Badge variant="warning">{r.label}</Badge>
              </TableCell>
              <TableCell>
                <RowActions density="comfortable">
                  <RowAction
                    icon={r.active ? EyeOff : Eye}
                    label={r.active ? "Deaktivieren" : "Aktivieren"}
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        unwrap(await setMailKeywordRuleActive(r.id, !r.active));
                        toast.success(r.active ? "Schlagwort deaktiviert" : "Schlagwort aktiviert");
                      }, "Speichern")
                    }
                  />
                  <RowAction icon={Pencil} label="Bearbeiten" onClick={() => setEditing(r)} />
                  <RowAction
                    icon={Trash2}
                    label="Löschen"
                    destructive
                    disabled={pending}
                    onClick={() => setDeleting(r)}
                  />
                </RowActions>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="flex justify-end">
        <Button variant="outline" onClick={() => setEditing(null)}>
          <Plus className="h-4 w-4" /> Schlagwort anlegen
        </Button>
      </div>

      <RuleDialog rule={editing} onClose={() => setEditing(undefined)} />

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Schlagwort löschen?"
        description={
          deleting && (
            <>
              „<strong>{deleting.phrase}</strong>“ wird nicht mehr gesucht. Hinweise an
              bereits eingegangenen Belegen bleiben stehen.
            </>
          )
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={() => {
          if (!deleting) return;
          const target = deleting;
          run(async () => {
            unwrap(await deleteMailKeywordRule(target.id));
            toast.success("Schlagwort gelöscht");
            setDeleting(null);
          }, "Löschen");
        }}
      />
    </div>
  );
}

function RuleDialog({
  rule,
  onClose,
}: {
  rule: MailKeywordRuleVM | null | undefined;
  onClose: () => void;
}) {
  const open = rule !== undefined;
  const isEdit = !!rule;
  const [phrase, setPhrase] = useState("");
  const [label, setLabel] = useState("");
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!open) return;
    setPhrase(rule?.phrase ?? "");
    setLabel(rule?.label ?? "");
  }, [open, rule]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        unwrap(await saveMailKeywordRule(rule?.id ?? null, { phrase, label }));
        toast.success(isEdit ? "Schlagwort aktualisiert" : "Schlagwort angelegt");
        onClose();
      } catch (err) {
        toastError(err, "Speichern");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Schlagwort bearbeiten" : "Schlagwort anlegen"}</DialogTitle>
          <DialogDescription>
            Gesucht wird in Betreff und Text der E-Mail, Groß- und Kleinschreibung
            spielen keine Rolle. Die Regel gilt für Mails, die ab jetzt eingehen.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="kw-phrase">Schlagwort oder Wortfolge</Label>
            <Input
              id="kw-phrase"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder="bereits bezahlt"
              required
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="kw-label">Hinweis am Beleg</Label>
            <Input
              id="kw-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Bereits bezahlt"
              required
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Abbrechen
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {isEdit ? "Speichern" : "Anlegen"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
