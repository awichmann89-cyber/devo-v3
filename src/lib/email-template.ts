/**
 * Füllt eine E-Mail-Vorlage. Wird beim Vorbefüllen des Sende-Dialogs
 * (Angebot/Auftragsbestätigung/Rechnung) auf die in den Einstellungen
 * hinterlegten Texte angewandt — die Vorlage selbst bleibt unersetzt
 * gespeichert.
 *
 * Syntax:
 *   {{kunde}}                         Wert des Platzhalters
 *   {{ansprechpartner|kunde}}         erster nicht leerer Wert; ein Teil, der
 *   {{ansprechpartner|Damen und Herren}}   kein Platzhalter ist, gilt als Text
 *   {{wenn ansprechpartner}}…{{sonst}}…{{ende}}
 *                                     Abschnitt je nachdem, ob der Platzhalter
 *                                     gefüllt ist; {{sonst}} ist optional
 *
 * Unbekannte Platzhalter bleiben stehen, damit Tippfehler im Dialog auffallen.
 */
export function fillTemplate(text: string, vars: Record<string, string>): string {
  const lookup = new Map(Object.entries(vars).map(([k, v]) => [k.toLowerCase(), v]));
  const filled = (key: string) => (lookup.get(key.trim().toLowerCase()) ?? "").trim() !== "";

  // Bedingte Abschnitte zuerst — innen dürfen wieder Platzhalter stehen.
  // Von innen nach außen, damit auch verschachtelte Abschnitte aufgehen.
  const block =
    /\{\{\s*wenn\s+([\wäöüß]+)\s*\}\}((?:(?!\{\{\s*wenn\s)[\s\S])*?)\{\{\s*ende\s*\}\}/gi;
  let out = text;
  for (let i = 0; i < 20 && block.test(out); i++) {
    block.lastIndex = 0;
    out = out.replace(block, (_m, key: string, inner: string) => {
      const [yes, no = ""] = inner.split(/\{\{\s*sonst\s*\}\}/i);
      return filled(key) ? yes : no;
    });
    block.lastIndex = 0;
  }

  return out.replace(/\{\{([^{}]+)\}\}/g, (match, expr: string) => {
    const parts = expr.split("|").map((p) => p.trim());
    if (parts.length === 1) {
      const key = parts[0].toLowerCase();
      return lookup.has(key) ? (lookup.get(key) ?? "") : match;
    }
    for (const part of parts) {
      const key = part.toLowerCase();
      if (!lookup.has(key)) return part; // kein Platzhalter → fester Text
      if (filled(key)) return lookup.get(key)!.trim();
    }
    return "";
  });
}
