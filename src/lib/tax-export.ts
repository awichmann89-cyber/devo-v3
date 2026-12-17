import ExcelJS from "exceljs";
import JSZip from "jszip";
import { prisma } from "@/lib/prisma";
import { buildInvoicePdf } from "@/lib/invoice-pdf";
import { costKindLabel } from "@/lib/labels";
import { stampImage, stampPdf } from "@/lib/pdf-stamp";
import { loadVatPeriod, loadVatRules, vatFormRows } from "@/lib/vat";
import {
  berlinDay,
  dayToDate,
  formatDay,
  nextPeriod,
  periodOfDay,
  type VatPeriod,
} from "@/lib/vat-periods";

/**
 * Export fürs Steuerbüro: eine Excel-Datei (Ausgangsrechnungen,
 * Eingangsrechnungen, Zuordnung, Voranmeldung) und die Belege der
 * Eingangsrechnungen in einem ZIP.
 *
 * Jeder Beleg ist zweifach getaggt — im Dateinamen und mit einem Stempel auf
 * Seite 1 — mit Belegnummer, Typ und zugehöriger Ausgangsrechnung. Die
 * Belegnummer steht auch in der Excel-Zeile, samt Dateiname.
 */

export interface TaxExportOptions {
  /** Erster und letzter Tag, einschließlich („JJJJ-MM-TT“) */
  start: string;
  end: string;
  /** Belege der Eingangsrechnungen beilegen (gestempelt) */
  incomingFiles: boolean;
  /** PDFs der Ausgangsrechnungen beilegen */
  outgoingPdfs: boolean;
  /** Auch Eingangsrechnungen aufnehmen, die noch „Zu prüfen“ sind */
  includeUnchecked: boolean;
}

export interface TaxExportCounts {
  outgoing: number;
  incoming: number;
  files: number;
  /** Belege, die nicht beigelegt werden konnten */
  missing: number;
}

export interface TaxExportResult {
  bytes: Uint8Array;
  fileName: string;
  counts: TaxExportCounts;
}

const MONEY = "#,##0.00";
const DATE = "dd.mm.yyyy";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Dateinamen-tauglich: Umlaute ausschreiben, alles andere zu Bindestrichen. */
export function fileSlug(text: string, maxLength = 40): string {
  return text
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}

/** „2026-11“, „2026-Q4“, „2026“ — sonst „2026-11-03_bis_2026-12-14“. */
export function rangeLabel(start: string, end: string): string {
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  const lastDay = new Date(Date.UTC(ye, me, 0)).getUTCDate();
  if (ys === ye && ds === 1 && de === lastDay) {
    if (ms === me) return `${ys}-${String(ms).padStart(2, "0")}`;
    if (ms === 1 && me === 12) return String(ys);
    if ((ms - 1) % 3 === 0 && me === ms + 2) return `${ys}-Q${(ms - 1) / 3 + 1}`;
  }
  return `${start}_bis_${end}`;
}

const margin = (day: string, days: number) =>
  new Date(new Date(`${day}T00:00:00.000Z`).getTime() + days * 86_400_000);

function extensionOf(fileName: string | null, mimeType: string | null): string {
  const fromName = /\.([A-Za-z0-9]{2,5})$/.exec(fileName ?? "")?.[1]?.toLowerCase();
  if (fromName) return fromName;
  return (
    { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[
      mimeType ?? ""
    ] ?? "xml"
  );
}

function styleHeader(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.alignment = { vertical: "middle" };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
}

export async function buildTaxExport(options: TaxExportOptions): Promise<TaxExportResult> {
  const { start, end } = options;
  const inRange = (day: string | null) => day !== null && day >= start && day <= end;
  const range = { gte: margin(start, -2), lt: margin(end, 3) };
  const label = rangeLabel(start, end);
  const root = `Cratel_Export_${label}`;

  const [rules, outgoingRows, incomingRows] = await Promise.all([
    loadVatRules(),
    prisma.invoice.findMany({
      where: {
        kind: "INVOICE",
        project: { deletedAt: null },
        OR: [{ date: range }, { paidAt: range }],
      },
      include: {
        project: { select: { name: true, customer: { select: { name: true } } } },
        vatReturn: { select: { periodKey: true } },
      },
      orderBy: [{ date: "asc" }, { number: "asc" }],
    }),
    prisma.incomingInvoice.findMany({
      where: {
        status: options.includeUnchecked ? { not: "REJECTED" } : "APPROVED",
        invoiceDate: range,
      },
      include: {
        supplier: { select: { name: true } },
        paymentAccount: { select: { name: true } },
        paymentMethod: { select: { name: true } },
        vatReturn: { select: { periodKey: true } },
        allocations: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          include: {
            invoice: { select: { number: true } },
            project: {
              select: {
                name: true,
                invoices: {
                  where: { kind: "INVOICE", isPrepayment: false },
                  orderBy: { date: "desc" },
                  take: 1,
                  select: { number: true },
                },
              },
            },
          },
        },
      },
      orderBy: [{ invoiceDate: "asc" }, { docNumber: "asc" }],
    }),
  ]);

  const outgoing = outgoingRows.filter(
    (inv) => inRange(berlinDay(inv.date)) || inRange(inv.paidAt ? berlinDay(inv.paidAt) : null)
  );
  const incoming = incomingRows.filter((inv) => inRange(berlinDay(inv.invoiceDate!)));

  const zip = new JSZip();
  const folder = zip.folder(root)!;
  const counts: TaxExportCounts = {
    outgoing: outgoing.length,
    incoming: incoming.length,
    files: 0,
    missing: 0,
  };
  const problems: string[] = [];

  // ---------- Eingangsrechnungen: Zuordnung auflösen, Belege stempeln ----------

  const incomingInfo = incoming.map((inv) => {
    const kinds = [
      ...new Set(
        inv.allocations.length > 0
          ? inv.allocations.map((a) => a.costKind)
          : inv.costKind
            ? [inv.costKind]
            : []
      ),
    ].map(costKindLabel);
    const allocations = inv.allocations.map((a) => ({
      projectName: a.project?.name ?? null,
      kind: costKindLabel(a.costKind),
      net: Number(a.amountNet),
      // Ohne ausdrückliche Wahl gilt die Schlussrechnung des Projekts.
      outgoing: a.projectId
        ? (a.invoice?.number ?? a.project?.invoices[0]?.number ?? null)
        : null,
      note: a.note,
    }));
    const outgoingNumbers = [...new Set(allocations.flatMap((a) => (a.outgoing ? [a.outgoing] : [])))];
    const projects = [...new Set(allocations.flatMap((a) => (a.projectName ? [a.projectName] : [])))];
    const type = kinds.join("+") || "ohne-Typ";
    const outgoingTag =
      outgoingNumbers.length > 0
        ? outgoingNumbers.map((n) => `AR-${fileSlug(n, 24)}`).join("_")
        : "ohne-AR";
    const base = [
      inv.docNumber,
      fileSlug(type, 30),
      outgoingTag,
      fileSlug(inv.supplier?.name ?? "ohne-Lieferant", 30),
      fileSlug(inv.number ?? "", 20),
    ]
      .filter(Boolean)
      .join("_");
    return { inv, kinds, allocations, outgoingNumbers, projects, base, fileName: null as string | null };
  });

  if (options.incomingFiles) {
    const files = folder.folder("Eingangsrechnungen")!;
    for (const info of incomingInfo) {
      const { inv } = info;
      if (!inv.blobUrl) continue;
      let bytes: Uint8Array;
      try {
        const res = await fetch(inv.blobUrl);
        if (!res.ok) throw new Error(String(res.status));
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch {
        counts.missing++;
        problems.push(`${inv.docNumber}: Beleg konnte nicht geladen werden (${inv.fileName ?? "ohne Namen"}).`);
        continue;
      }

      const relation =
        info.allocations.length === 0
          ? "nicht zugeordnet"
          : info.allocations
              .map((a) =>
                a.projectName
                  ? `${a.outgoing ? `zu ${a.outgoing}` : "noch keine Ausgangsrechnung"} · ${a.projectName}`
                  : "Gemeinkosten, ohne Ausgangsrechnung"
              )
              .filter((v, i, all) => all.indexOf(v) === i)
              .join(" | ");
      const payment = inv.paidAt
        ? `bezahlt ${formatDay(berlinDay(inv.paidAt))}${[inv.paymentMethod?.name, inv.paymentAccount?.name]
            .filter(Boolean)
            .map((v) => ` · ${v}`)
            .join("")}`
        : "noch nicht bezahlt";
      const lines: [string, string] = [
        `${inv.docNumber} · ${info.kinds.join(", ") || "ohne Typ"} · ${relation}`,
        `${inv.supplier?.name ?? "ohne Lieferant"} · Rechnung ${inv.number ?? "ohne Nummer"} vom ${formatDay(berlinDay(inv.invoiceDate!))} · ${payment}`,
      ];

      let stamped: Uint8Array | null = null;
      if (inv.mimeType === "application/pdf") stamped = await stampPdf(bytes, lines);
      else if (inv.mimeType?.startsWith("image/")) {
        stamped = await stampImage(bytes, inv.mimeType, lines);
      }
      const ext = stamped ? "pdf" : extensionOf(inv.fileName, inv.mimeType);
      info.fileName = `${info.base}.${ext}`;
      files.file(info.fileName, stamped ?? bytes);
      counts.files++;
      if (!stamped && (inv.mimeType === "application/pdf" || inv.mimeType?.startsWith("image/"))) {
        problems.push(`${inv.docNumber}: Stempel nicht möglich, Original liegt unverändert bei.`);
      }
    }
  }

  // ---------- Ausgangsrechnungen als PDF ----------

  const outgoingFiles = new Map<string, string>();
  if (options.outgoingPdfs) {
    const files = folder.folder("Ausgangsrechnungen")!;
    for (const inv of outgoing) {
      try {
        const pdf = await buildInvoicePdf(inv.id);
        if (!pdf) throw new Error("nicht gefunden");
        const name = `${fileSlug(inv.number, 40)}_${fileSlug(inv.project.customer?.name ?? inv.project.name, 30)}.pdf`;
        files.file(name, pdf.bytes);
        outgoingFiles.set(inv.id, name);
        counts.files++;
      } catch {
        counts.missing++;
        problems.push(`${inv.number}: PDF der Ausgangsrechnung konnte nicht erzeugt werden.`);
      }
    }
  }

  // ---------- Excel ----------

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Cratel";
  workbook.created = new Date();

  const outSheet = workbook.addWorksheet("Ausgangsrechnungen");
  outSheet.columns = [
    { header: "Rechnungsnr.", key: "number", width: 18 },
    { header: "Art", key: "kind", width: 12 },
    { header: "Rechnungsdatum", key: "date", width: 15, style: { numFmt: DATE } },
    { header: "Kunde", key: "customer", width: 30 },
    { header: "Projekt", key: "project", width: 30 },
    { header: "Netto", key: "net", width: 13, style: { numFmt: MONEY } },
    { header: "USt-Satz %", key: "rate", width: 11 },
    { header: "USt", key: "tax", width: 13, style: { numFmt: MONEY } },
    { header: "Brutto", key: "gross", width: 13, style: { numFmt: MONEY } },
    { header: "Fällig am", key: "due", width: 13, style: { numFmt: DATE } },
    { header: "Zahlungseingang", key: "paid", width: 16, style: { numFmt: DATE } },
    { header: "Zahlung im Zeitraum", key: "paidInRange", width: 19 },
    { header: "Voranmeldung", key: "vat", width: 16 },
    { header: "Datei", key: "file", width: 40 },
  ];
  for (const inv of outgoing) {
    const net = Number(inv.totalNet);
    const rate = Number(inv.vatPercent);
    const gross = inv.totalGross !== null ? Number(inv.totalGross) : round2(net * (1 + rate / 100));
    const paidDay = inv.paidAt ? berlinDay(inv.paidAt) : null;
    outSheet.addRow({
      number: inv.number,
      kind: inv.isPrepayment ? "Vorkasse" : "Rechnung",
      date: dayToDate(berlinDay(inv.date)),
      customer: inv.project.customer?.name ?? "",
      project: inv.project.name,
      net,
      rate,
      tax: round2(gross - net),
      gross,
      due: dayToDate(berlinDay(inv.dueDate)),
      paid: paidDay ? dayToDate(paidDay) : null,
      paidInRange: paidDay ? (inRange(paidDay) ? "ja" : "nein") : "offen",
      vat: inv.vatReturn?.periodKey ?? (paidDay ? "noch nicht abgegeben" : ""),
      file: outgoingFiles.get(inv.id) ?? "",
    });
  }
  styleHeader(outSheet);

  const inSheet = workbook.addWorksheet("Eingangsrechnungen");
  inSheet.columns = [
    { header: "Beleg", key: "doc", width: 15 },
    { header: "Rechnungsdatum", key: "date", width: 15, style: { numFmt: DATE } },
    { header: "Lieferant", key: "supplier", width: 30 },
    { header: "Rechnungsnr.", key: "number", width: 18 },
    { header: "Typ", key: "type", width: 20 },
    { header: "Projekt", key: "project", width: 30 },
    { header: "Ausgangsrechnung", key: "outgoing", width: 20 },
    { header: "Netto", key: "net", width: 13, style: { numFmt: MONEY } },
    { header: "USt-Satz %", key: "rate", width: 11 },
    { header: "USt", key: "tax", width: 13, style: { numFmt: MONEY } },
    { header: "Brutto", key: "gross", width: 13, style: { numFmt: MONEY } },
    { header: "§ 13b", key: "reverse", width: 8 },
    { header: "Bezahlt am", key: "paid", width: 13, style: { numFmt: DATE } },
    { header: "Gezahlt", key: "paidAmount", width: 13, style: { numFmt: MONEY } },
    { header: "Konto", key: "account", width: 20 },
    { header: "Zahlungsweg", key: "method", width: 16 },
    { header: "Status", key: "status", width: 12 },
    { header: "Voranmeldung", key: "vat", width: 20 },
    { header: "Datei", key: "file", width: 60 },
  ];
  for (const info of incomingInfo) {
    const { inv } = info;
    inSheet.addRow({
      doc: inv.docNumber,
      date: dayToDate(berlinDay(inv.invoiceDate!)),
      supplier: inv.supplier?.name ?? "",
      number: inv.number ?? "",
      type: info.kinds.join(", "),
      project: info.projects.join(", ") || (info.allocations.length > 0 ? "Gemeinkosten" : ""),
      outgoing: info.outgoingNumbers.join(", "),
      net: inv.totalNet !== null ? Number(inv.totalNet) : null,
      rate: inv.vatPercent !== null ? Number(inv.vatPercent) : null,
      tax: inv.totalVat !== null ? Number(inv.totalVat) : null,
      gross: inv.totalGross !== null ? Number(inv.totalGross) : null,
      reverse: inv.reverseCharge ? "ja" : "",
      paid: inv.paidAt ? dayToDate(berlinDay(inv.paidAt)) : null,
      paidAmount: inv.paidAmount !== null ? Number(inv.paidAmount) : null,
      account: inv.paymentAccount?.name ?? "",
      method: inv.paymentMethod?.name ?? "",
      status: inv.status === "APPROVED" ? "geprüft" : "zu prüfen",
      vat: inv.vatReturn?.periodKey ?? (inv.status === "APPROVED" ? "noch nicht abgegeben" : ""),
      file: info.fileName ?? "",
    });
  }
  styleHeader(inSheet);

  const allocSheet = workbook.addWorksheet("Zuordnung");
  allocSheet.columns = [
    { header: "Beleg", key: "doc", width: 15 },
    { header: "Lieferant", key: "supplier", width: 30 },
    { header: "Typ", key: "type", width: 16 },
    { header: "Projekt", key: "project", width: 30 },
    { header: "Ausgangsrechnung", key: "outgoing", width: 20 },
    { header: "Netto", key: "net", width: 13, style: { numFmt: MONEY } },
    { header: "Notiz", key: "note", width: 40 },
  ];
  for (const info of incomingInfo) {
    for (const a of info.allocations) {
      allocSheet.addRow({
        doc: info.inv.docNumber,
        supplier: info.inv.supplier?.name ?? "",
        type: a.kind,
        project: a.projectName ?? "Gemeinkosten",
        outgoing: a.outgoing ?? "",
        net: a.net,
        note: a.note ?? "",
      });
    }
  }
  styleHeader(allocSheet);

  const vatSheet = workbook.addWorksheet("Voranmeldung");
  vatSheet.columns = [
    { header: "Zeitraum", key: "period", width: 20 },
    { header: "Stand", key: "state", width: 22 },
    { header: "Kennziffer", key: "code", width: 12 },
    { header: "Bezeichnung", key: "label", width: 48 },
    { header: "Bemessung", key: "base", width: 14, style: { numFmt: MONEY } },
    { header: "Steuer", key: "tax", width: 14, style: { numFmt: MONEY } },
  ];
  const periods: VatPeriod[] = [];
  for (let p = periodOfDay(start, rules); p.start <= end && periods.length < 60; p = nextPeriod(p, rules)) {
    periods.push(p);
  }
  for (const period of periods) {
    const data = await loadVatPeriod(period, rules);
    const state = data.filed
      ? `abgegeben am ${formatDay(berlinDay(data.filed.filedAt))}`
      : "offen (vorläufig)";
    for (const row of vatFormRows(data.figures)) {
      const added = vatSheet.addRow({
        period: period.label,
        state,
        code: row.code,
        label: row.label,
        base: row.base,
        tax: row.tax,
      });
      if (row.total) added.font = { bold: true };
    }
  }
  styleHeader(vatSheet);

  folder.file(`Cratel_Finanzen_${label}.xlsx`, await workbook.xlsx.writeBuffer());

  folder.file(
    "LIESMICH.txt",
    [
      `Cratel-Export ${formatDay(start)} bis ${formatDay(end)}`,
      `Erstellt am ${formatDay(berlinDay(new Date()))}`,
      "",
      "Umsatzsteuer nach Ist-Versteuerung: Ausgangsrechnungen zählen im Zeitraum des",
      "Zahlungseingangs, Vorsteuer nach dem Rechnungsdatum der Eingangsrechnung.",
      "",
      "Ausgangsrechnungen: alle mit Rechnungsdatum oder Zahlungseingang im Zeitraum.",
      `Eingangsrechnungen: alle mit Rechnungsdatum im Zeitraum${options.includeUnchecked ? " (auch noch nicht geprüfte)" : " (nur geprüfte)"}.`,
      "",
      "Belege: Der Dateiname beginnt mit der Belegnummer aus der Excel-Spalte „Beleg“,",
      "danach Typ, zugehörige Ausgangsrechnung (AR-…), Lieferant und Rechnungsnummer.",
      "Dieselben Angaben stehen als Stempel über Seite 1. Die Originale in Cratel sind",
      "unverändert.",
      ...(problems.length > 0 ? ["", "Hinweise:", ...problems.map((p) => `- ${p}`)] : []),
      "",
    ].join("\r\n")
  );

  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { bytes, fileName: `${root}.zip`, counts };
}
