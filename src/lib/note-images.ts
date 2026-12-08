/**
 * Bilder in Notizen.
 *
 * Notizen werden als Markdown gespeichert, und Markdown kennt weder Bildbreite
 * noch Ausrichtung. Beides steckt deshalb im Fragment der Bild-Adresse:
 *
 *   ![Bühnenplan](https://…/plan.png#w=50&a=center)
 *
 * Der Blob-Store ignoriert das Fragment, Editor, Anzeige und PDF lesen es über
 * `parseImageSrc()`. Liegt hier und nicht in einer Action-Datei, weil Client
 * und Server es beide brauchen.
 */

export type ImageAlign = "left" | "center" | "right";

/** Wählbare Breiten in Prozent der Notiz-Breite. */
export const IMAGE_WIDTHS = [25, 50, 75, 100] as const;

/** Obergrenze pro Bild — Fotos vom Handy liegen meist bei 2–6 MB. */
export const MAX_NOTE_IMAGE_BYTES = 15 * 1024 * 1024;

export const NOTE_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export type ParsedImageSrc = {
  url: string;
  /** Breite in Prozent; null = Originalgröße (höchstens volle Breite). */
  width: number | null;
  align: ImageAlign;
};

export function parseImageSrc(src: string): ParsedImageSrc {
  const hash = src.indexOf("#");
  if (hash === -1) return { url: src, width: null, align: "left" };

  const url = src.slice(0, hash);
  const params = new URLSearchParams(src.slice(hash + 1));
  const w = Number(params.get("w"));
  const a = params.get("a");
  return {
    url,
    width: Number.isFinite(w) && w >= 10 && w <= 100 ? Math.round(w) : null,
    align: a === "center" || a === "right" ? a : "left",
  };
}

export function buildImageSrc(
  url: string,
  width: number | null,
  align: ImageAlign
): string {
  const params = new URLSearchParams();
  if (width !== null) params.set("w", String(width));
  if (align !== "left") params.set("a", align);
  const fragment = params.toString();
  return fragment ? `${url}#${fragment}` : url;
}

/** Ein Markdown-Bild, das allein in seiner Zeile steht. */
export const IMAGE_LINE = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/;
