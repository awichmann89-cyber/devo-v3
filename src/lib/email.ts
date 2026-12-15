import { Resend } from "resend";
import { getSettings } from "@/lib/settings";

/**
 * E-Mail-Versand via Resend.
 *
 * Konfiguration über Env:
 *   * RESEND_API_KEY — ohne Key wird der Versand übersprungen (nur Log),
 *     damit lokale Umgebungen ohne Resend-Account weiter funktionieren.
 *   * EMAIL_FROM — Absender-Adresse; die Domain muss in Resend verifiziert
 *     sein. Default: apps@alw-mediaworks.de
 */

const FROM_ADDRESS = process.env.EMAIL_FROM || "apps@alw-mediaworks.de";

/** Button-Farbe — Cratel-Primary (--primary in globals.css). */
const BUTTON_COLOR = "#F45B28";

/**
 * Basis-URL der App für Links in Mails. Bevorzugt die vom Aufrufer aus den
 * Request-Headers ermittelte Origin (= Domain, über die der Kunde die Seite
 * gerade aufgerufen hat), sonst AUTH_URL, sonst localhost (Dev).
 */
export function getBaseUrl(override?: string | null): string {
  return (override || process.env.AUTH_URL || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
}

/** Datum + Uhrzeit deutsch formatiert, explizit Europe/Berlin (Server läuft UTC). */
function formatDateTime(d: Date): string {
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Berlin",
  }).format(d);
}

/** Nur Datum, deutsch formatiert (z.B. „22.07.2026"). */
function formatDateOnly(d: Date): string {
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeZone: "Europe/Berlin",
  }).format(d);
}

/** Betrag im deutschen Format, z.B. „1.234,56 €". */
function formatEuro(n: number): string {
  return (
    n.toLocaleString("de-DE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + " €"
  );
}

/**
 * Absender + Footer aus den Einstellungen. `prefix` steht im Anzeigenamen
 * vor dem Firmennamen, z.B. „Auftragsbestätigung | Firma GmbH". Der Footer
 * enthält Firmenname und Anschrift.
 */
async function getMailContext(prefix: string): Promise<{
  companyName: string;
  from: string;
  footer: string;
}> {
  const settings = await getSettings();
  const companyName = settings.companyName.trim();
  // Anzeigename mit Pipe/Umlauten → in Anführungszeichen (RFC 5322).
  const fromName = companyName ? `${prefix} | ${companyName}` : prefix;
  const from = `"${fromName.replaceAll('"', "'")}" <${FROM_ADDRESS}>`;
  const footer =
    [companyName, settings.companyStreet.trim(), settings.companyZipCity.trim()]
      .filter(Boolean)
      .join(" · ") || FROM_ADDRESS;
  return { companyName, from, footer };
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Minimales, mail-client-taugliches HTML-Gerüst (Inline-Styles, eine Spalte). */
function renderLayout(bodyHtml: string, footerText: string): string {
  return `<div style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:8px;padding:32px;color:#18181b;font-size:14px;line-height:1.6;">
    ${bodyHtml}
  </div>
  <p style="max-width:560px;margin:16px auto 0;color:#71717a;font-size:12px;line-height:1.5;text-align:center;">
    ${escapeHtml(footerText)}<br/>Diese E-Mail wurde automatisch versendet.
  </p>
</div>`;
}

export interface QuoteAcceptedEmailParams {
  quoteNumber: string;
  projectId: string;
  projectName: string;
  /** Public-Token des Angebots für den Link auf /angebot/<token>. */
  token: string;
  acceptedAt: Date;
  acceptedByName: string;
  /** Vom Kunden im Formular eingetragene Adresse. */
  customerEmail: string;
  /** Zuständiger des Projekts (Project.maintainer) — kann fehlen. */
  maintainerEmail: string | null;
  maintainerName: string | null;
  /** Origin aus dem Request (https://domain.de) — Fallback: AUTH_URL. */
  baseUrl?: string | null;
}

/**
 * Verschickt nach erfolgreicher Angebots-Annahme zwei Bestätigungs-Mails:
 * eine an den Kunden (Adresse aus dem Annahme-Formular) und eine an den
 * Zuständigen des Projekts. Fehler werden geloggt, aber nie geworfen —
 * die Annahme selbst ist zu diesem Zeitpunkt bereits gespeichert und darf
 * durch Mail-Probleme nicht als fehlgeschlagen erscheinen.
 */
export async function sendQuoteAcceptedEmails(
  params: QuoteAcceptedEmailParams,
): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(
      `[email] RESEND_API_KEY nicht gesetzt — Bestätigungs-Mails für Angebot ${params.quoteNumber} übersprungen.`,
    );
    return;
  }
  const resend = new Resend(apiKey);

  const { companyName, from, footer } = await getMailContext(
    "Auftragsbestätigung",
  );

  const baseUrl = getBaseUrl(params.baseUrl);
  const quoteUrl = `${baseUrl}/angebot/${params.token}`;
  const projectUrl = `${baseUrl}/projects/${params.projectId}`;
  const when = formatDateTime(params.acceptedAt);

  const num = escapeHtml(params.quoteNumber);
  const project = escapeHtml(params.projectName);
  const name = escapeHtml(params.acceptedByName);

  // Grußformel: Zuständiger des Projekts als Projektleiter; ohne Zuständigen
  // Fallback auf den Firmennamen.
  const signatureHtml = params.maintainerName
    ? `Mit freundlichen Grüßen,<br/>${escapeHtml(params.maintainerName)}<br/><em>Projektleiter</em>`
    : `Mit freundlichen Grüßen${companyName ? `,<br/>${escapeHtml(companyName)}` : ""}`;
  const signatureText = params.maintainerName
    ? `Mit freundlichen Grüßen,\n${params.maintainerName}\nProjektleiter`
    : `Mit freundlichen Grüßen\n${companyName || FROM_ADDRESS}`;

  // ===== Mail an den Kunden =====
  const customerHtml = renderLayout(
    `<h1 style="margin:0 0 16px;font-size:18px;">Angebot ${num} angenommen</h1>
     <p style="margin:0 0 12px;">Guten Tag ${name},</p>
     <p style="margin:0 0 12px;">
       vielen Dank! Sie haben das Angebot <strong>${num}</strong>
       zum Projekt <strong>${project}</strong> am ${escapeHtml(when)} Uhr
       verbindlich angenommen.
     </p>
     <p style="margin:0 0 20px;">
       Das Angebot können Sie jederzeit online einsehen und dort auch als
       PDF herunterladen:
     </p>
     <p style="margin:0 0 20px;">
       <a href="${quoteUrl}" style="display:inline-block;background:${BUTTON_COLOR};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold;">Angebot ansehen</a>
     </p>
     <p style="margin:0;">${signatureHtml}</p>`,
    footer,
  );
  const customerText = [
    `Guten Tag ${params.acceptedByName},`,
    ``,
    `vielen Dank! Sie haben das Angebot ${params.quoteNumber} zum Projekt "${params.projectName}" am ${when} Uhr verbindlich angenommen.`,
    ``,
    `Angebot ansehen und als PDF herunterladen: ${quoteUrl}`,
    ``,
    signatureText,
  ].join("\n");

  // ===== Mail an den Zuständigen =====
  const maintainerGreeting = params.maintainerName
    ? `Hallo ${params.maintainerName},`
    : "Hallo,";
  const maintainerHtml = renderLayout(
    `<h1 style="margin:0 0 16px;font-size:18px;">Angebot ${num} wurde angenommen</h1>
     <p style="margin:0 0 12px;">${escapeHtml(maintainerGreeting)}</p>
     <p style="margin:0 0 12px;">
       Das Angebot <strong>${num}</strong> zum Projekt
       <strong>${project}</strong> wurde soeben online angenommen.
     </p>
     <table style="margin:0 0 20px;border-collapse:collapse;font-size:14px;">
       <tr><td style="padding:2px 12px 2px 0;color:#71717a;">Angenommen durch</td><td style="padding:2px 0;">${name}</td></tr>
       <tr><td style="padding:2px 12px 2px 0;color:#71717a;">E-Mail</td><td style="padding:2px 0;">${escapeHtml(params.customerEmail)}</td></tr>
       <tr><td style="padding:2px 12px 2px 0;color:#71717a;">Zeitpunkt</td><td style="padding:2px 0;">${escapeHtml(when)} Uhr</td></tr>
     </table>
     <p style="margin:0 0 20px;">
       <a href="${projectUrl}" style="display:inline-block;background:${BUTTON_COLOR};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold;">Projekt öffnen</a>
     </p>
     <p style="margin:0;color:#71717a;font-size:12px;">Angenommenes Angebot: <a href="${quoteUrl}" style="color:#71717a;">${quoteUrl}</a></p>`,
    footer,
  );
  const maintainerText = [
    maintainerGreeting,
    ``,
    `das Angebot ${params.quoteNumber} zum Projekt "${params.projectName}" wurde soeben online angenommen.`,
    ``,
    `Angenommen durch: ${params.acceptedByName}`,
    `E-Mail: ${params.customerEmail}`,
    `Zeitpunkt: ${when} Uhr`,
    ``,
    `Projekt öffnen: ${projectUrl}`,
    `Angenommenes Angebot: ${quoteUrl}`,
  ].join("\n");

  const sends: Promise<{ to: string; error: unknown }>[] = [
    resend.emails
      .send({
        from,
        to: params.customerEmail,
        subject: `Bestätigung: Angebot ${params.quoteNumber} angenommen`,
        html: customerHtml,
        text: customerText,
      })
      .then((r) => ({ to: params.customerEmail, error: r.error })),
  ];

  if (params.maintainerEmail) {
    sends.push(
      resend.emails
        .send({
          from,
          to: params.maintainerEmail,
          subject: `Angebot ${params.quoteNumber} wurde angenommen — ${params.projectName}`,
          html: maintainerHtml,
          text: maintainerText,
        })
        .then((r) => ({ to: params.maintainerEmail!, error: r.error })),
    );
  } else {
    console.warn(
      `[email] Projekt "${params.projectName}" hat keinen Zuständigen mit E-Mail — nur Kunden-Mail für Angebot ${params.quoteNumber} versendet.`,
    );
  }

  const results = await Promise.allSettled(sends);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error(`[email] Versand fehlgeschlagen:`, r.reason);
    } else if (r.value.error) {
      console.error(
        `[email] Resend-Fehler beim Versand an ${r.value.to}:`,
        r.value.error,
      );
    }
  }
}

export interface InvoiceOverdueEmailParams {
  invoiceNumber: string;
  invoiceDate: Date;
  dueDate: Date;
  /** Rechnungsbetrag (brutto, falls vorhanden — sonst netto). */
  amount: number;
  projectId: string;
  projectName: string;
  customerName: string | null;
  maintainerEmail: string;
  maintainerName: string | null;
  /** Origin aus dem Request (https://domain.de) — Fallback: AUTH_URL. */
  baseUrl?: string | null;
}

/**
 * Informiert den Projekt-Verantwortlichen, dass die Zahlungsfrist einer
 * Rechnung überschritten wurde. Wird vom Cron /api/cron/overdue-invoices
 * aufgerufen. Gibt zurück, ob der Versand erfolgreich war — nur dann
 * markiert der Aufrufer die Rechnung als benachrichtigt, sodass bei
 * Fehlern der nächste Lauf erneut versucht.
 */
export async function sendInvoiceOverdueEmail(
  params: InvoiceOverdueEmailParams,
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(
      `[email] RESEND_API_KEY nicht gesetzt — Überfälligkeits-Mail für Rechnung ${params.invoiceNumber} übersprungen.`,
    );
    return false;
  }
  const resend = new Resend(apiKey);
  const { from, footer } = await getMailContext("Zahlungsfrist überzogen");

  const baseUrl = getBaseUrl(params.baseUrl);
  const projectUrl = `${baseUrl}/projects/${params.projectId}`;
  const due = formatDateOnly(params.dueDate);
  const invDate = formatDateOnly(params.invoiceDate);
  const amount = formatEuro(params.amount);
  const daysOverdue = Math.max(
    1,
    Math.floor((Date.now() - params.dueDate.getTime()) / 86_400_000),
  );
  const overdueLabel =
    daysOverdue === 1 ? "1 Tag überfällig" : `${daysOverdue} Tage überfällig`;

  const greeting = params.maintainerName
    ? `Hallo ${params.maintainerName},`
    : "Hallo,";
  const num = escapeHtml(params.invoiceNumber);
  const project = escapeHtml(params.projectName);

  const html = renderLayout(
    `<h1 style="margin:0 0 16px;font-size:18px;">Zahlungsfrist überzogen: Rechnung ${num}</h1>
     <p style="margin:0 0 12px;">${escapeHtml(greeting)}</p>
     <p style="margin:0 0 12px;">
       die Zahlungsfrist der Rechnung <strong>${num}</strong> zum Projekt
       <strong>${project}</strong> ist am <strong>${escapeHtml(due)}</strong>
       abgelaufen — ein Zahlungseingang wurde bisher nicht verbucht
       (${escapeHtml(overdueLabel)}).
     </p>
     <table style="margin:0 0 20px;border-collapse:collapse;font-size:14px;">
       ${params.customerName ? `<tr><td style="padding:2px 12px 2px 0;color:#71717a;">Kunde</td><td style="padding:2px 0;">${escapeHtml(params.customerName)}</td></tr>` : ""}
       <tr><td style="padding:2px 12px 2px 0;color:#71717a;">Rechnungsdatum</td><td style="padding:2px 0;">${escapeHtml(invDate)}</td></tr>
       <tr><td style="padding:2px 12px 2px 0;color:#71717a;">Zahlbar bis</td><td style="padding:2px 0;">${escapeHtml(due)}</td></tr>
       <tr><td style="padding:2px 12px 2px 0;color:#71717a;">Betrag</td><td style="padding:2px 0;">${escapeHtml(amount)}</td></tr>
     </table>
     <p style="margin:0 0 20px;">
       <a href="${projectUrl}" style="display:inline-block;background:${BUTTON_COLOR};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold;">Projekt öffnen</a>
     </p>`,
    footer,
  );
  const text = [
    greeting,
    ``,
    `die Zahlungsfrist der Rechnung ${params.invoiceNumber} zum Projekt "${params.projectName}" ist am ${due} abgelaufen — ein Zahlungseingang wurde bisher nicht verbucht (${overdueLabel}).`,
    ``,
    ...(params.customerName ? [`Kunde: ${params.customerName}`] : []),
    `Rechnungsdatum: ${invDate}`,
    `Zahlbar bis: ${due}`,
    `Betrag: ${amount}`,
    ``,
    `Projekt öffnen: ${projectUrl}`,
  ].join("\n");

  try {
    const result = await resend.emails.send({
      from,
      to: params.maintainerEmail,
      subject: `Zahlungsfrist überzogen: Rechnung ${params.invoiceNumber} — ${params.projectName}`,
      html,
      text,
    });
    if (result.error) {
      console.error(
        `[email] Resend-Fehler beim Versand an ${params.maintainerEmail}:`,
        result.error,
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[email] Versand fehlgeschlagen:`, err);
    return false;
  }
}

export interface IncomingInvoicesDueEmailParams {
  /** Empfänger — die Admins der Instanz. */
  to: string[];
  invoices: {
    docNumber: string;
    supplierName: string;
    number: string | null;
    dueDate: Date;
    amount: number;
  }[];
  /** Origin aus dem Request (https://domain.de) — Fallback: AUTH_URL. */
  baseUrl?: string | null;
}

/**
 * Sammel-Mail „diese Eingangsrechnungen werden fällig". Wird vom Cron
 * /api/cron/due-incoming-invoices aufgerufen — eine Mail für alle Rechnungen,
 * nicht eine pro Rechnung. Gibt zurück, ob der Versand geklappt hat; nur dann
 * markiert der Aufrufer die Rechnungen als benachrichtigt.
 */
export async function sendIncomingInvoicesDueEmail(
  params: IncomingInvoicesDueEmailParams,
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(
      `[email] RESEND_API_KEY nicht gesetzt — Fristen-Mail für ${params.invoices.length} Eingangsrechnung(en) übersprungen.`,
    );
    return false;
  }
  if (params.to.length === 0 || params.invoices.length === 0) return false;

  const resend = new Resend(apiKey);
  const { from, footer } = await getMailContext("Zahlungen fällig");
  const listUrl = `${getBaseUrl(params.baseUrl)}/finances/incoming/pay`;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const rows = params.invoices.map((inv) => {
    const overdue = inv.dueDate.getTime() < today.getTime();
    return {
      supplier: inv.supplierName,
      number: inv.number ?? inv.docNumber,
      due: formatDateOnly(inv.dueDate) + (overdue ? " (überfällig)" : ""),
      amount: formatEuro(inv.amount),
      overdue,
    };
  });
  const total = formatEuro(params.invoices.reduce((s, i) => s + i.amount, 0));
  const count = params.invoices.length;
  const headline =
    count === 1
      ? "1 Eingangsrechnung wird fällig"
      : `${count} Eingangsrechnungen werden fällig`;

  const cell = "padding:4px 12px 4px 0;vertical-align:top;";
  const html = renderLayout(
    `<h1 style="margin:0 0 16px;font-size:18px;">${escapeHtml(headline)}</h1>
     <p style="margin:0 0 12px;">
       Diese geprüften Eingangsrechnungen sind überfällig oder in den nächsten
       Tagen zu bezahlen — zusammen <strong>${escapeHtml(total)}</strong>.
     </p>
     <table style="margin:0 0 20px;border-collapse:collapse;font-size:14px;width:100%;">
       <tr style="color:#71717a;text-align:left;">
         <th style="${cell}font-weight:normal;">Lieferant</th>
         <th style="${cell}font-weight:normal;">Rechnung</th>
         <th style="${cell}font-weight:normal;">Fällig</th>
         <th style="${cell}font-weight:normal;text-align:right;">Betrag</th>
       </tr>
       ${rows
         .map(
           (r) => `<tr>
         <td style="${cell}">${escapeHtml(r.supplier)}</td>
         <td style="${cell}">${escapeHtml(r.number)}</td>
         <td style="${cell}${r.overdue ? "color:#D70F37;" : ""}">${escapeHtml(r.due)}</td>
         <td style="${cell}text-align:right;white-space:nowrap;">${escapeHtml(r.amount)}</td>
       </tr>`,
         )
         .join("")}
     </table>
     <p style="margin:0 0 20px;">
       <a href="${listUrl}" style="display:inline-block;background:${BUTTON_COLOR};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:bold;">Zahllauf öffnen</a>
     </p>`,
    footer,
  );
  const text = [
    headline,
    ``,
    ...rows.map((r) => `${r.supplier} · ${r.number} · fällig ${r.due} · ${r.amount}`),
    ``,
    `Summe: ${total}`,
    `Zahllauf öffnen: ${listUrl}`,
  ].join("\n");

  try {
    const result = await resend.emails.send({
      from,
      to: params.to,
      subject: `${headline} — ${total}`,
      html,
      text,
    });
    if (result.error) {
      console.error(`[email] Resend-Fehler bei der Fristen-Mail:`, result.error);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[email] Versand fehlgeschlagen:`, err);
    return false;
  }
}

export interface SendDocumentEmailParams {
  kind: "quote" | "invoice" | "orderConfirmation";
  documentNumber: string;
  to: string;
  /**
   * Immer gesetzt — E-Mail-Adresse des sendenden, angemeldeten Nutzers. Geht
   * als BCC mit (unsichtbare Kopie, taucht nicht im Header beim Kunden auf)
   * und wird als Reply-To gesetzt, damit Antworten direkt beim zuständigen
   * Nutzer landen statt bei der Service-Absenderadresse (EMAIL_FROM).
   */
  senderEmail: string;
  /** Sichtbare Kopie (CC) — zusätzliche Empfänger aus dem Sende-Dialog. */
  cc?: string[];
  /** Verdeckte Kopie (BCC) — zusätzlich zur automatischen Kopie an den Nutzer. */
  bcc?: string[];
  subject: string;
  /** Freitext aus dem Sende-Dialog, bereits Platzhalter-ersetzt. */
  bodyText: string;
  /** Signatur des sendenden Nutzers (Tiptap-HTML) — vom Nutzer selbst im
   * Profil gepflegt, daher als vertrauenswürdiges HTML eingebettet. */
  signatureHtml: string | null;
  attachment: { filename: string; bytes: Uint8Array };
  /** Weitere Anhänge neben dem PDF — z.B. die E-Rechnung als XML. */
  extraAttachments?: { filename: string; bytes: Uint8Array; contentType?: string }[];
}

/**
 * Verschickt ein Angebots-/Auftragsbestätigungs-/Rechnungs-PDF als E-Mail-Anhang an den Kunden,
 * mit BCC-Kopie an den sendenden Nutzer und dessen Adresse als Reply-To
 * (Antworten landen so beim zuständigen Nutzer, nicht bei der Service-
 * Absenderadresse). Anders als die reinen Benachrichtigungs-Mails oben wird
 * der Erfolg an den Aufrufer (Server Action) zurückgemeldet und dort dem
 * Nutzer als Fehler angezeigt — ein "Versand" der sichtbar fehlschlägt, wäre
 * sonst ein stiller Datenverlust für den Nutzer.
 */
export async function sendDocumentEmail(
  params: SendDocumentEmailParams,
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const label =
    params.kind === "quote"
      ? "Angebot"
      : params.kind === "orderConfirmation"
        ? "Auftragsbestätigung"
        : "Rechnung";
  if (!apiKey) {
    console.warn(
      `[email] RESEND_API_KEY nicht gesetzt — Versand von ${label} ${params.documentNumber} übersprungen.`,
    );
    return false;
  }
  const resend = new Resend(apiKey);
  const { from, footer } = await getMailContext(label);

  const bodyHtml = escapeHtml(params.bodyText).replaceAll("\n", "<br/>");
  const signatureBlock = params.signatureHtml
    ? `<div style="margin-top:24px;padding-top:16px;border-top:1px solid #e4e4e7;">${params.signatureHtml}</div>`
    : `<p style="margin-top:24px;">Mit freundlichen Grüßen</p>`;

  const html = renderLayout(`<div>${bodyHtml}</div>${signatureBlock}`, footer);
  const text = params.bodyText;

  try {
    const result = await resend.emails.send({
      from,
      to: params.to,
      ...(params.cc && params.cc.length > 0 ? { cc: params.cc } : {}),
      bcc: Array.from(new Set([params.senderEmail, ...(params.bcc ?? [])])),
      replyTo: params.senderEmail,
      subject: params.subject,
      html,
      text,
      attachments: [
        {
          filename: params.attachment.filename,
          content: Buffer.from(params.attachment.bytes),
        },
        ...(params.extraAttachments ?? []).map((a) => ({
          filename: a.filename,
          content: Buffer.from(a.bytes),
          ...(a.contentType ? { contentType: a.contentType } : {}),
        })),
      ],
    });
    if (result.error) {
      console.error(
        `[email] Resend-Fehler beim Versand von ${label} ${params.documentNumber} an ${params.to}:`,
        result.error,
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error(
      `[email] Versand von ${label} ${params.documentNumber} fehlgeschlagen:`,
      err,
    );
    return false;
  }
}
