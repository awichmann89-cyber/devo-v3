"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, AlertTriangle, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ProjectKind } from "@prisma/client";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableEmpty } from "@/components/ui/table-empty";
import { ListCard } from "@/components/layout/list-card";
import { RowAction, RowActions } from "@/components/ui/row-actions";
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
import { formatDate, formatDateTime } from "@/lib/utils";
import { toastBlocked, toastError } from "@/lib/toast";
import { UserError, unwrap } from "@/lib/action-result";
import { purgeProject, restoreProject } from "../actions";

interface TrashRow {
  id: string;
  name: string;
  kind: ProjectKind;
  planningStart: string;
  planningEnd: string;
  deletedAt: string;
  customerName: string | null;
  deletedByName: string | null;
  counts: {
    quotes: number;
    orderConfirmations: number;
    invoices: number;
    timeEntries: number;
    files: number;
  };
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Was am Projekt hängt und beim endgültigen Löschen mit verloren geht. */
function contents(c: TrashRow["counts"]): string[] {
  const parts: string[] = [];
  if (c.quotes) parts.push(plural(c.quotes, "Angebot", "Angebote"));
  if (c.orderConfirmations) {
    parts.push(plural(c.orderConfirmations, "Auftragsbestätigung", "Auftragsbestätigungen"));
  }
  if (c.invoices) parts.push(plural(c.invoices, "Rechnung", "Rechnungen"));
  if (c.timeEntries) parts.push(plural(c.timeEntries, "Arbeitszeit", "Arbeitszeiten"));
  if (c.files) parts.push(plural(c.files, "Datei", "Dateien"));
  return parts;
}

export function TrashTable({
  projects,
  canRestore,
  canPurge,
}: {
  projects: TrashRow[];
  canRestore: boolean;
  canPurge: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [purging, setPurging] = useState<TrashRow | null>(null);
  const [typedName, setTypedName] = useState("");

  function restore(p: TrashRow) {
    startTransition(async () => {
      try {
        unwrap(await restoreProject(p.id));
        toast.success("Projekt wiederhergestellt", {
          action: { label: "Öffnen", onClick: () => router.push(`/projects/${p.id}`) },
        });
      } catch (e) {
        toastError(e, "Wiederherstellen");
      }
    });
  }

  function openPurge(p: TrashRow) {
    setTypedName("");
    setPurging(p);
  }

  function purge() {
    if (!purging) return;
    const target = purging;
    startTransition(async () => {
      try {
        unwrap(await purgeProject(target.id, typedName));
        toast.success("Projekt endgültig gelöscht");
        setPurging(null);
      } catch (e) {
        if (e instanceof UserError) toastBlocked(e, "Löschen");
        else toastError(e, "Löschen");
      }
    });
  }

  const nameMatches = purging !== null && typedName.trim() === purging.name.trim();
  const purgeContents = purging ? contents(purging.counts) : [];

  return (
    <>
      <ListCard
        title="Papierkorb"
        info="Gelöschte Projekte bleiben hier samt Angeboten, Rechnungen, Buchungen und Arbeitszeiten erhalten, bis ein Admin sie endgültig löscht — das wird unten protokolliert. Sie blocken kein Material und zählen in keiner Auswertung mit; ihre Dokumentnummern bleiben vergeben."
        secondaryAction={
          <Button asChild variant="outline">
            <Link href="/projects">
              <ArrowLeft className="h-4 w-4" /> Zu den Projekten
            </Link>
          </Button>
        }
      >
        <Table density="comfortable">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Kunde</TableHead>
              <TableHead>Planungszeitraum</TableHead>
              <TableHead>Enthält</TableHead>
              <TableHead>Gelöscht am</TableHead>
              <TableHead>Gelöscht von</TableHead>
              <TableHead className="text-right">Aktionen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {projects.length === 0 && (
              <TableEmpty
                colSpan={7}
                hasData={false}
                entity="Projekte"
                emptyText="Der Papierkorb ist leer."
              />
            )}
            {projects.map((p) => {
              const parts = contents(p.counts);
              return (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">{p.name}</TableCell>
                  <TableCell className="text-muted-foreground">{p.customerName ?? "—"}</TableCell>
                  <TableCell>
                    {p.kind === "VERKAUF" ? (
                      <span className="text-muted-foreground">
                        Verkauf · erstellt {formatDate(p.planningStart)}
                      </span>
                    ) : (
                      <>
                        {formatDate(p.planningStart)} – {formatDate(p.planningEnd)}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {parts.length > 0 ? parts.join(" · ") : "—"}
                  </TableCell>
                  <TableCell>{formatDateTime(p.deletedAt)}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {p.deletedByName ?? "—"}
                  </TableCell>
                  <TableCell>
                    <RowActions density="comfortable">
                      {canRestore && (
                        <RowAction
                          icon={RotateCcw}
                          label="Wiederherstellen"
                          disabled={pending}
                          onClick={() => restore(p)}
                        />
                      )}
                      {canPurge && (
                        <RowAction
                          icon={Trash2}
                          label="Endgültig löschen"
                          destructive
                          disabled={pending}
                          onClick={() => openPurge(p)}
                        />
                      )}
                    </RowActions>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </ListCard>

      <Dialog open={purging !== null} onOpenChange={(o) => !o && !pending && setPurging(null)}>
        <DialogContent size="sm">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (nameMatches) purge();
            }}
            className="contents"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-destructive" />
                Projekt endgültig löschen?
              </DialogTitle>
              <DialogDescription asChild>
                <div className="space-y-2">
                  <p>
                    <strong>{purging?.name}</strong> wird unwiderruflich gelöscht
                    {purgeContents.length > 0 ? (
                      <>
                        {" "}
                        — zusammen mit <strong>{purgeContents.join(", ")}</strong> sowie allen
                        Buchungen und Notizen.
                      </>
                    ) : (
                      <> — zusammen mit allen Buchungen und Notizen.</>
                    )}
                  </p>
                  <p>Das lässt sich nicht rückgängig machen.</p>
                </div>
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="purge-confirm-name">
                Zur Bestätigung den Projektnamen eingeben
              </Label>
              <Input
                id="purge-confirm-name"
                autoFocus
                autoComplete="off"
                value={typedName}
                onChange={(e) => setTypedName(e.target.value)}
                placeholder={purging?.name}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setPurging(null)}
                disabled={pending}
              >
                Abbrechen
              </Button>
              <Button type="submit" variant="destructive" disabled={pending || !nameMatches}>
                {pending && <Loader2 className="h-4 w-4 animate-spin" />}
                Endgültig löschen
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
