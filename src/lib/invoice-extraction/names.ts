/**
 * Firmennamen vergleichbar machen — ohne Abhängigkeiten, damit auch
 * Client-Komponenten die Funktion nutzen können.
 */

/** Rechtsformen und Füllwörter, die beim Namensvergleich nicht zählen. */
const LEGAL_FORMS = new Set([
  "gmbh", "mbh", "ggmbh", "ug", "haftungsbeschränkt", "haftungsbeschraenkt", "ag", "kg",
  "kgaa", "ohg", "gbr", "ek", "eg", "ev", "se", "co", "und", "ltd", "limited", "inc",
  "llc", "bv", "nv", "sarl", "sas", "sa", "srl", "spa", "ab", "as", "oy",
]);

export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,;:()&+/\\"'„“”-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !LEGAL_FORMS.has(w))
    .join(" ");
}
