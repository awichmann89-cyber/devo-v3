import { createHash } from "node:crypto";
import { NextResponse, after } from "next/server";
import { put } from "@vercel/blob";
import { Resend } from "resend";
import PostalMime from "postal-mime";
import { prisma } from "@/lib/prisma";
import { safeBlobName } from "@/lib/project-files";
import {
  INCOMING_INVOICE_BLOB_PREFIX,
  MAX_INVOICE_UPLOAD_BYTES,
  inboxAddress,
  isAllowedInvoiceType,
  resolveInvoiceType,
} from "@/lib/incoming-invoices";
import { createIncomingInvoice } from "@/lib/incoming-invoice-store";
import { runInvoiceExtraction } from "@/lib/invoice-extraction/run";
import { htmlToText, matchKeywordRules } from "@/lib/mail-keywords";

export const dynamic = "force-dynamic";
// Anhänge laden und die Erkennung (läuft nach der Antwort weiter) brauchen Zeit.
export const maxDuration = 300;

/**
 * Bilder unter dieser Größe sind praktisch immer Logos oder Icons aus der
 * Signatur, keine fotografierten Belege.
 */
const MIN_IMAGE_BYTES = 30 * 1024;

/** Weitergeleitete Mails als Anhang (.eml) werden bis zu dieser Größe geöffnet. */
const MAX_EML_BYTES = 30 * 1024 * 1024;
/** Mail in Mail in Mail — tiefer wird nicht ausgepackt. */
const MAX_EML_DEPTH = 3;

/** Ein möglicher Beleg: Anhang der Mail selbst oder einer angehängten .eml. */
interface Candidate {
  fileName: string;
  contentType: string;
  size: number;
  /** Im Mailtext eingebettet (Logo, Signaturbild) statt angehängt. */
  inline: boolean;
  load: () => Promise<Buffer>;
}

function isEml(contentType: string, fileName: string): boolean {
  const type = contentType.split(";")[0].trim().toLowerCase();
  return type === "message/rfc822" || fileName.toLowerCase().endsWith(".eml");
}

/**
 * Packt eine weitergeleitete Mail aus: ihre Anhänge werden Kandidaten, ihr
 * Betreff und Text gehen in die Schlagwort-Suche. Mails, die ihrerseits eine
 * Mail im Anhang tragen, werden bis MAX_EML_DEPTH weiter geöffnet.
 */
async function unpackEml(
  bytes: Buffer,
  depth: number,
  candidates: Candidate[],
  texts: string[]
): Promise<void> {
  const parsed = await PostalMime.parse(bytes);
  if (parsed.subject) texts.push(parsed.subject);
  if (parsed.text) texts.push(parsed.text);
  else if (parsed.html) texts.push(htmlToText(parsed.html));

  for (const [index, att] of parsed.attachments.entries()) {
    const raw = att.content;
    const content =
      typeof raw === "string"
        ? Buffer.from(raw)
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw)
          : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    const fileName = att.filename?.trim().slice(0, 255) || `Anhang-${index + 1}`;
    if (isEml(att.mimeType, fileName)) {
      if (depth < MAX_EML_DEPTH) await unpackEml(content, depth + 1, candidates, texts);
      continue;
    }
    candidates.push({
      fileName,
      contentType: att.mimeType,
      size: content.byteLength,
      inline: att.disposition === "inline" || !!att.related || !!att.contentId,
      load: async () => content,
    });
  }
}

/**
 * Prüft Betreff und Text der Mail gegen die Schlagwort-Regeln. Der Mailtext
 * wird nur geholt, wenn es überhaupt aktive Regeln gibt; ein Fehler dabei
 * kostet höchstens den Hinweis, nie den Beleg.
 */
async function findKeywordHits(
  resend: Resend,
  emailId: string,
  texts: string[]
): Promise<string[]> {
  try {
    const rules = await prisma.mailKeywordRule.findMany({
      where: { active: true },
      orderBy: { createdAt: "asc" },
      select: { phrase: true, label: true },
    });
    if (rules.length === 0) return [];
    const full = await resend.emails.receiving.get(emailId);
    if (full.data?.text) texts.push(full.data.text);
    else if (full.data?.html) texts.push(htmlToText(full.data.html));
    return matchKeywordRules(texts, rules);
  } catch (e) {
    console.error("Postfach: Schlagwort-Prüfung fehlgeschlagen:", e);
    return [];
  }
}

/** „Name <a@b.de>“ → „a@b.de“ */
function bareAddress(value: string): string {
  const m = /<([^>]+)>/.exec(value);
  return (m ? m[1] : value).trim().toLowerCase();
}

/**
 * Webhook für das Eingangspostfach (Resend Inbound, Ereignis `email.received`).
 *
 * Jeder verwertbare Anhang (PDF, Foto, E-Rechnungs-XML) wird ein eigener
 * „Zu prüfen“-Eintrag; die Erkennung läuft nach der Antwort weiter. Es wird
 * nie automatisch freigegeben — an die Adresse kann jeder schreiben.
 *
 * Absicherung: Resend signiert jeden Aufruf (Svix); ohne gültige Signatur
 * wird nichts verarbeitet. Angenommen werden nur Mails an
 * INVOICE_INBOX_ADDRESS. Wiederholte Zustellungen derselben Mail erkennt die
 * Route an der Resend-ID, dieselbe Datei an ihrer Prüfsumme.
 *
 * Fehler beantwortet die Route mit 5xx — Resend stellt dann erneut zu.
 */
export async function POST(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const apiKey = process.env.RESEND_API_KEY;
  const inbox = inboxAddress();
  if (!secret || !apiKey || !inbox) {
    return NextResponse.json({ error: "Postfach nicht eingerichtet" }, { status: 503 });
  }

  const payload = await req.text();
  const resend = new Resend(apiKey);
  let event;
  try {
    event = resend.webhooks.verify({
      payload,
      headers: {
        id: req.headers.get("svix-id") ?? "",
        timestamp: req.headers.get("svix-timestamp") ?? "",
        signature: req.headers.get("svix-signature") ?? "",
      },
      webhookSecret: secret,
    });
  } catch {
    return NextResponse.json({ error: "Ungültige Signatur" }, { status: 401 });
  }
  if (event.type !== "email.received") {
    return NextResponse.json({ ignored: "event" });
  }

  const mail = event.data;
  // `received_for` ist die tatsächliche Empfangsadresse — bei Weiterleitungen
  // steht im „An“-Feld oft noch das ursprüngliche Postfach.
  const recipients = [...(mail.received_for ?? []), ...(mail.to ?? [])].map(bareAddress);
  if (!recipients.includes(inbox)) {
    return NextResponse.json({ ignored: "recipient" });
  }

  const inbound = await prisma.inboundEmail.upsert({
    where: { resendEmailId: mail.email_id },
    create: {
      resendEmailId: mail.email_id,
      messageId: mail.message_id || null,
      fromAddress: bareAddress(mail.from).slice(0, 320),
      subject: mail.subject?.trim().slice(0, 300) || null,
      receivedAt: new Date(mail.created_at),
    },
    update: {},
  });
  if (inbound.status === "PROCESSED" || inbound.status === "NO_ATTACHMENT") {
    return NextResponse.json({ duplicate: true });
  }

  const listed = await resend.emails.receiving.attachments.list({
    emailId: mail.email_id,
    limit: 100,
  });
  if (listed.error || !listed.data) {
    console.error("Postfach: Anhänge nicht abrufbar:", listed.error);
    await prisma.inboundEmail.update({
      where: { id: inbound.id },
      data: { status: "FAILED", note: "Anhänge konnten nicht abgerufen werden." },
    });
    return NextResponse.json({ error: "Anhänge nicht abrufbar" }, { status: 502 });
  }

  const createdIds: string[] = [];
  const notes: string[] = [];
  let created = 0;
  let failed = false;

  // Betreff und Text der Mail (samt angehängter Mails) für die Schlagwort-Suche.
  const texts: string[] = [mail.subject ?? ""];
  const candidates: Candidate[] = [];

  for (const [index, att] of listed.data.data.entries()) {
    const fileName = att.filename?.trim().slice(0, 255) || `Anhang-${index + 1}`;
    const download = async () => {
      const res = await fetch(att.download_url);
      if (!res.ok) throw new Error(`Download ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    };

    if (isEml(att.content_type ?? "", fileName)) {
      // Weitergeleitete Mail als Anhang: die Rechnung steckt darin.
      if (att.size > MAX_EML_BYTES) {
        notes.push(`${fileName}: weitergeleitete Mail ist zu groß`);
        continue;
      }
      try {
        const before = candidates.length;
        await unpackEml(await download(), 1, candidates, texts);
        if (candidates.length === before) {
          notes.push(`${fileName}: weitergeleitete Mail ohne Anhang`);
        }
      } catch (e) {
        console.error(`Postfach: „${fileName}“ nicht lesbar:`, e);
        notes.push(`${fileName}: weitergeleitete Mail konnte nicht gelesen werden`);
        failed = true;
      }
      continue;
    }

    candidates.push({
      fileName,
      contentType: att.content_type ?? "",
      size: att.size,
      inline: att.content_disposition === "inline" || !!att.content_id,
      load: download,
    });
  }

  for (const candidate of candidates) {
    const { fileName } = candidate;
    const mimeType = resolveInvoiceType(candidate.contentType, fileName);
    const isImage = mimeType.startsWith("image/");

    // Logos und Bilder aus dem Mailtext wortlos übergehen.
    if (isImage && (candidate.inline || candidate.size < MIN_IMAGE_BYTES)) {
      continue;
    }
    if (!isAllowedInvoiceType(mimeType)) {
      notes.push(`${fileName}: Dateityp nicht unterstützt`);
      continue;
    }
    if (candidate.size > MAX_INVOICE_UPLOAD_BYTES) {
      notes.push(`${fileName}: größer als ${Math.round(MAX_INVOICE_UPLOAD_BYTES / 1024 / 1024)} MB`);
      continue;
    }

    try {
      const bytes = await candidate.load();
      const sha256 = createHash("sha256").update(bytes).digest("hex");

      const duplicate = await prisma.incomingInvoice.findFirst({
        where: { sha256, status: { not: "REJECTED" } },
        select: { docNumber: true, inboundEmailId: true },
      });
      if (duplicate) {
        // Aus derselben Mail: der Anhang wurde bei einem früheren Versuch schon angelegt.
        if (duplicate.inboundEmailId === inbound.id) created++;
        else notes.push(`${fileName}: bereits vorhanden (${duplicate.docNumber})`);
        continue;
      }

      const blob = await put(`${INCOMING_INVOICE_BLOB_PREFIX}${safeBlobName(fileName)}`, bytes, {
        access: "public",
        addRandomSuffix: true,
        contentType: mimeType,
      });
      const invoice = await createIncomingInvoice({
        source: "EMAIL",
        status: "INBOX",
        fileName,
        mimeType,
        sizeBytes: bytes.byteLength,
        blobUrl: blob.url,
        blobPathname: blob.pathname,
        sha256,
        inboundEmailId: inbound.id,
        extractionStatus: "PENDING",
        extractionStartedAt: new Date(),
      });
      createdIds.push(invoice.id);
      created++;
    } catch (e) {
      console.error(`Postfach: Anhang „${fileName}“ fehlgeschlagen:`, e);
      notes.push(`${fileName}: konnte nicht übernommen werden`);
      failed = true;
    }
  }

  const keywordHits = await findKeywordHits(resend, mail.email_id, texts);

  const status = created > 0 ? "PROCESSED" : failed ? "FAILED" : "NO_ATTACHMENT";
  await prisma.inboundEmail.update({
    where: { id: inbound.id },
    data: { status, note: notes.join(" · ").slice(0, 1000) || null, keywordHits },
  });

  // Nacheinander auslesen — parallel würden mehrere Anhänge das KI-Limit reißen.
  after(async () => {
    for (const id of createdIds) await runInvoiceExtraction(id);
  });

  if (status === "FAILED") {
    return NextResponse.json({ error: "Anhänge nicht übernommen" }, { status: 500 });
  }
  return NextResponse.json({ created });
}
