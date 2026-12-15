"use client";

import { Button } from "@/components/ui/button";
import { Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { deleteProject } from "../actions";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toastError } from "@/lib/toast";
import { unwrap } from "@/lib/action-result";

export function DeleteProjectButton({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      try {
        unwrap(await deleteProject(id));
      } catch (e) {
        if (e instanceof Error && e.message === "NEXT_REDIRECT") throw e;
        toastError(e, "Speichern");
      }
    });
  }

  return (
    <>
      <Button variant="destructive" size="sm" onClick={() => setOpen(true)}>
        <Trash2 className="h-4 w-4" /> Löschen
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Projekt löschen?"
        description={
          <>
            <strong>{name}</strong> wird unwiderruflich gelöscht — inklusive
            aller zugewiesenen Packeinheiten, aller Angebote und Rechnungen
            sowie aller erfassten Arbeitszeiten dieses Projekts.
          </>
        }
        confirmLabel="Löschen"
        pending={pending}
        onConfirm={onConfirm}
      />
    </>
  );
}
