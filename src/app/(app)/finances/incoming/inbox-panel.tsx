"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Copy, Mail, X } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import { dismissInboundEmail } from "./actions";
import type { InboundEmailNoticeVM } from "./vm";
import { unwrap } from "@/lib/action-result";

/**
 * Hinweis auf das Eingangspostfach samt Adresse zum Kopieren, darunter Mails,
 * aus denen kein Beleg entstand — damit nichts stillschweigend verloren geht.
 */
export function InboxPanel({
  address,
  notices,
  canWrite,
}: {
  address: string;
  notices: InboundEmailNoticeVM[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      toast.success("Adresse kopiert");
    } catch {
      toast.error("Kopieren nicht möglich");
    }
  }

  function dismiss(id: string) {
    startTransition(async () => {
      try {
        unwrap(await dismissInboundEmail(id));
        router.refresh();
      } catch (e) {
        toastError(e, "Ausblenden");
      }
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <Mail className="h-4 w-4 shrink-0" />
        <span>Oder per E-Mail mit der Rechnung im Anhang an</span>
        <span className="font-medium text-foreground">{address}</span>
        <Button variant="ghost" size="sm" onClick={copyAddress}>
          <Copy className="h-4 w-4" /> Kopieren
        </Button>
      </div>

      {notices.length > 0 && (
        <div className="rounded-lg bg-warning-subtle p-3 text-sm">
          <div className="flex items-center gap-2 font-medium text-warning">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {notices.length === 1
              ? "Eine E-Mail im Postfach ergab keinen Beleg"
              : `${notices.length} E-Mails im Postfach ergaben keinen Beleg`}
          </div>
          <ul className="mt-2 space-y-1">
            {notices.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="font-medium">{n.fromAddress}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {formatDate(n.receivedAt)}
                    {n.subject && ` · „${n.subject}“`}
                  </span>
                  <div className="text-xs text-muted-foreground">
                    {n.note ??
                      (n.failed
                        ? "Die Anhänge konnten nicht übernommen werden."
                        : "Kein Anhang als PDF, Foto oder E-Rechnung gefunden.")}
                  </div>
                </div>
                {canWrite && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => dismiss(n.id)}
                    disabled={pending}
                    aria-label="Hinweis ausblenden"
                  >
                    <X className="h-4 w-4" /> Ausblenden
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
