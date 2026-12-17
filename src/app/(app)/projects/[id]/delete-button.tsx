"use client";

import { Button } from "@/components/ui/button";
import { Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { trashProject } from "../actions";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { isRedirectError, toastError } from "@/lib/toast";
import { unwrap } from "@/lib/action-result";

export function TrashProjectButton({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      try {
        unwrap(await trashProject(id));
      } catch (e) {
        if (isRedirectError(e)) throw e;
        toastError(e, "Löschen");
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
        title="Projekt in den Papierkorb verschieben?"
        description={
          <>
            <strong>{name}</strong> verschwindet samt Angeboten, Rechnungen,
            Buchungen und Arbeitszeiten aus allen Listen und Auswertungen und
            gibt sein Material frei. Im Papierkorb bleibt alles erhalten und
            lässt sich jederzeit wiederherstellen.
          </>
        }
        confirmLabel="In den Papierkorb"
        pending={pending}
        onConfirm={onConfirm}
      />
    </>
  );
}
