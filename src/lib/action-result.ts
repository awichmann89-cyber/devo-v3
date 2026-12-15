/**
 * Fachliche Fehler aus Server-Actions bis in die Oberfläche bringen.
 *
 * Next.js ersetzt im Produktivbetrieb die Meldung jedes Fehlers, den eine
 * Server-Action wirft, durch einen allgemeinen Hinweis („An error occurred in
 * the Server Components render …“). Eine Meldung wie „Für die Freigabe fehlt
 * noch: Kostenart“ käme so nie beim Nutzer an. Deshalb werfen Actions
 * fachliche Fehler als `UserError`, `guard` gibt sie als Ergebnis zurück, und
 * `unwrap` macht daraus im Browser wieder einen Fehler für die üblichen
 * Toasts.
 *
 * Alles andere (Datenbank, Speicher, Weiterleitungen) wird unverändert
 * weitergeworfen und bleibt im Produktivbetrieb verdeckt.
 */

export class UserError extends Error {}

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

function zodMessage(e: unknown): string | null {
  if (!(e instanceof Error) || e.name !== "ZodError") return null;
  const issues = (e as { issues?: { message?: string }[] }).issues;
  return issues?.[0]?.message || "Eingabe ungültig";
}

/** Server: umschließt den Rumpf einer Action. */
export async function guard<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    const invalid = zodMessage(e);
    if (invalid) return { ok: false, error: invalid };
    throw e;
  }
}

/** Browser: gibt die Daten zurück oder wirft die fachliche Meldung. */
export function unwrap<T>(result: ActionResult<T>): T {
  if (!result.ok) throw new UserError(result.error);
  return result.data;
}
