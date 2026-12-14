import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

/**
 * Stempelt die Export-Kopie eines Belegs: ein schmaler Streifen mit
 * Belegnummer, Typ, Ausgangsrechnung und Zahlung über Seite 1. Die Seite wird
 * dafür nach oben verlängert — vom Beleg selbst wird nichts überdeckt. Das
 * Original im Speicher bleibt unverändert (GoBD).
 */

const BAND_HEIGHT = 32;
const FONT_SIZE = 7.5;
const PADDING_X = 10;

/** Ersetzt Zeichen, die die Standardschrift nicht kennt, durch „?“. */
function encodable(font: PDFFont, text: string): string {
  let out = "";
  for (const ch of text.replace(/\s+/g, " ")) {
    try {
      font.widthOfTextAtSize(ch, FONT_SIZE);
      out += ch;
    } catch {
      out += "?";
    }
  }
  return out;
}

function fit(font: PDFFont, text: string, maxWidth: number): string {
  let t = encodable(font, text);
  if (font.widthOfTextAtSize(t, FONT_SIZE) <= maxWidth) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, FONT_SIZE) > maxWidth) {
    t = t.slice(0, -1);
  }
  return `${t}…`;
}

function drawBand(
  page: ReturnType<PDFDocument["getPage"]>,
  fonts: { regular: PDFFont; bold: PDFFont },
  box: { x: number; y: number; width: number },
  lines: [string, string]
) {
  page.drawRectangle({
    x: box.x,
    y: box.y,
    width: box.width,
    height: BAND_HEIGHT,
    color: rgb(0.95, 0.95, 0.95),
  });
  page.drawLine({
    start: { x: box.x, y: box.y },
    end: { x: box.x + box.width, y: box.y },
    thickness: 0.5,
    color: rgb(0.6, 0.6, 0.6),
  });
  const maxWidth = box.width - 2 * PADDING_X;
  page.drawText(fit(fonts.bold, lines[0], maxWidth), {
    x: box.x + PADDING_X,
    y: box.y + BAND_HEIGHT - 12,
    size: FONT_SIZE,
    font: fonts.bold,
    color: rgb(0.1, 0.1, 0.1),
  });
  page.drawText(fit(fonts.regular, lines[1], maxWidth), {
    x: box.x + PADDING_X,
    y: box.y + BAND_HEIGHT - 23,
    size: FONT_SIZE,
    font: fonts.regular,
    color: rgb(0.25, 0.25, 0.25),
  });
}

async function fontsOf(doc: PDFDocument) {
  return {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
}

/**
 * Stempelt ein PDF. Gibt null zurück, wenn das nicht sicher möglich ist
 * (verschlüsselt, gedrehte erste Seite, beschädigt) — der Aufrufer legt dann
 * das Original bei; getaggt ist es über den Dateinamen trotzdem.
 */
export async function stampPdf(
  bytes: Uint8Array,
  lines: [string, string]
): Promise<Uint8Array | null> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    if (doc.getPageCount() === 0) return null;
    const page = doc.getPage(0);
    if (page.getRotation().angle % 360 !== 0) return null;

    const media = page.getMediaBox();
    const crop = page.getCropBox();
    // Der Streifen sitzt direkt über dem sichtbaren Bereich der Seite.
    const bandY = crop.y + crop.height;
    const mediaTop = Math.max(media.y + media.height, bandY + BAND_HEIGHT);
    page.setMediaBox(media.x, media.y, media.width, mediaTop - media.y);
    page.setCropBox(crop.x, crop.y, crop.width, crop.height + BAND_HEIGHT);

    drawBand(page, await fontsOf(doc), { x: crop.x, y: bandY, width: crop.width }, lines);
    return await doc.save();
  } catch {
    return null;
  }
}

/**
 * Setzt ein Foto (JPG/PNG) auf eine A4-Seite mit Stempel. Null bei Formaten,
 * die sich nicht einbetten lassen.
 */
export async function stampImage(
  bytes: Uint8Array,
  mimeType: string,
  lines: [string, string]
): Promise<Uint8Array | null> {
  try {
    const doc = await PDFDocument.create();
    const image =
      mimeType === "image/jpeg"
        ? await doc.embedJpg(bytes)
        : mimeType === "image/png"
          ? await doc.embedPng(bytes)
          : null;
    if (!image) return null;

    const width = 595.28;
    const height = 841.89;
    const page = doc.addPage([width, height]);
    const margin = 24;
    const available = { w: width - 2 * margin, h: height - BAND_HEIGHT - 2 * margin };
    const scale = Math.min(available.w / image.width, available.h / image.height, 1);
    const w = image.width * scale;
    const h = image.height * scale;
    page.drawImage(image, {
      x: (width - w) / 2,
      y: height - BAND_HEIGHT - margin - h,
      width: w,
      height: h,
    });
    drawBand(page, await fontsOf(doc), { x: 0, y: height - BAND_HEIGHT, width }, lines);
    return await doc.save();
  } catch {
    return null;
  }
}
