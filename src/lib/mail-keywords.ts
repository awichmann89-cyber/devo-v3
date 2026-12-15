/**
 * Schlagwort-Regeln für das Eingangspostfach (Einstellungen → Zahlungen).
 *
 * Eine Regel sucht eine Wortfolge in Betreff und Text der Mail und hängt den
 * Belegen aus dieser Mail einen Hinweis an — z.B. „bereits bezahlt“ →
 * „Bereits bezahlt“. Der Hinweis ändert nichts am Status: Er soll verhindern,
 * dass etwas doppelt überwiesen wird, entscheidet aber nicht selbst.
 */

export interface KeywordRule {
  phrase: string;
  label: string;
}

/** Kleinschreibung, Leerraum und Trennstriche vereinheitlicht. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[­​]/g, "")
    .replace(/[\s ]+/g, " ")
    .trim();
}

/** Grobe Text-Fassung einer HTML-Mail — reicht für die Schlagwort-Suche. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&auml;/g, "ä")
    .replace(/&ouml;/g, "ö")
    .replace(/&uuml;/g, "ü")
    .replace(/&Auml;/g, "Ä")
    .replace(/&Ouml;/g, "Ö")
    .replace(/&Uuml;/g, "Ü")
    .replace(/&szlig;/g, "ß");
}

/** Hinweise aller Regeln, deren Wortfolge in einem der Texte vorkommt. */
export function matchKeywordRules(texts: string[], rules: KeywordRule[]): string[] {
  const haystack = normalize(texts.join("\n"));
  const hits: string[] = [];
  for (const rule of rules) {
    const needle = normalize(rule.phrase);
    if (!needle || !haystack.includes(needle)) continue;
    const label = rule.label.trim();
    if (label && !hits.includes(label)) hits.push(label);
  }
  return hits;
}
