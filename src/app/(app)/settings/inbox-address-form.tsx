"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/toast";
import { unwrap } from "@/lib/action-result";
import { saveInvoiceInboxDisplayAddress } from "./settings-actions";

interface Props {
  /** Gespeicherte Anzeige-Adresse; leer = es wird die Empfangsadresse gezeigt. */
  initial: string;
  /** Technische Empfangsadresse (Env INVOICE_INBOX_ADDRESS), null = Empfang aus. */
  receivingAddress: string | null;
}

/**
 * Adresse, die bei den Eingangsrechnungen zum Weitergeben angezeigt wird —
 * z.B. eine eigene Adresse, die an das Empfangspostfach weiterleitet.
 */
export function InboxAddressForm({ initial, receivingAddress }: Props) {
  const [address, setAddress] = useState(initial);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        unwrap(await saveInvoiceInboxDisplayAddress(address));
        toast.success("Adresse gespeichert");
      } catch (err) {
        toastError(err, "Speichern");
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="max-w-md space-y-2">
        <Label htmlFor="inbox-display-address">Angezeigte Adresse</Label>
        <Input
          id="inbox-display-address"
          type="email"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder={receivingAddress ?? "rechnung@beispiel.de"}
        />
        <p className="text-xs text-muted-foreground">
          {receivingAddress
            ? `Empfangen wird weiterhin über ${receivingAddress}. Die angezeigte Adresse muss dorthin weiterleiten. Leer lassen, um die Empfangsadresse selbst anzuzeigen.`
            : "Der Empfang per E-Mail ist für diese Instanz nicht eingerichtet; die Adresse wird erst angezeigt, wenn er es ist."}
        </p>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Speichern
        </Button>
      </div>
    </form>
  );
}
