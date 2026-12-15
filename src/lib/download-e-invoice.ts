import { toast } from "sonner";

/**
 * Lädt die E-Rechnung (XML) zu einer Ausgangsrechnung herunter. Fehlen
 * Pflichtangaben, nennt ein Hinweis, was noch einzutragen ist.
 */
export async function downloadEInvoice(projectId: string, invoiceId: string): Promise<void> {
  try {
    const res = await fetch(`/api/projects/${projectId}/invoices/${invoiceId}/xml`);
    if (res.status === 422) {
      const { missing } = (await res.json()) as { missing: string[] };
      toast.error("E-Rechnung nicht möglich", {
        description: `Es fehlt noch: ${missing.join("; ")}.`,
        duration: 12000,
      });
      return;
    }
    if (!res.ok) throw new Error(String(res.status));

    const disposition = res.headers.get("Content-Disposition") ?? "";
    const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
    const fileName = encoded ? decodeURIComponent(encoded) : "E-Rechnung.xml";
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    if (res.headers.get("X-E-Invoice-Profile") === "EN16931") {
      toast.info("E-Rechnung im Format EN 16931 erstellt", {
        description: `Die Datei ist eine gültige E-Rechnung. Für das strengere XRechnung-Format fehlt noch: ${decodeURIComponent(res.headers.get("X-E-Invoice-Hints") ?? "")}.`,
        duration: 9000,
      });
    }
  } catch {
    toast.error("E-Rechnung konnte nicht geladen werden");
  }
}
