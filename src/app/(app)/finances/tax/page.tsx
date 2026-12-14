import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_WRITE } from "@/lib/auth-helpers";
import { loadVatPeriod, loadVatRules, vatFormRows } from "@/lib/vat";
import {
  berlinDay,
  nextPeriod,
  periodFromKey,
  periodOfDay,
  periodsOfYear,
  previousPeriod,
  ruleForYear,
  todayDay,
} from "@/lib/vat-periods";
import { TaxView } from "./tax-view";

// Der Export stempelt Belege und baut ein ZIP — das dauert länger als üblich.
export const maxDuration = 300;

export default async function TaxPage(props: { searchParams: Promise<{ p?: string }> }) {
  const session = await requireAuth();
  const sp = await props.searchParams;

  const [rules, returns, exports] = await Promise.all([
    loadVatRules(),
    prisma.vatReturn.findMany({
      select: { id: true, periodKey: true, periodStart: true },
      orderBy: { periodStart: "desc" },
    }),
    prisma.taxExport.findMany({ orderBy: { createdAt: "desc" }, take: 10 }),
  ]);
  const filedKeys = new Set(returns.map((r) => r.periodKey));

  const today = todayDay();
  const current = periodOfDay(today, rules);
  // Standard: der zuletzt abgelaufene Zeitraum — der, der als Nächstes
  // abzugeben ist. Ist er schon abgegeben, der laufende.
  const last = previousPeriod(current, rules);
  const fallback = filedKeys.has(last.key) ? current : last;
  const period = (sp.p ? periodFromKey(sp.p, rules) : null) ?? fallback;

  const data = await loadVatPeriod(period, rules);
  const year = Number(period.start.slice(0, 4));
  const rule = ruleForYear(rules, year);

  return (
    <TaxView
      period={period}
      previousKey={previousPeriod(period, rules).key}
      nextKey={nextPeriod(period, rules).key}
      currentKey={current.key}
      yearPeriods={periodsOfYear(year, rules).map((p) => ({
        key: p.key,
        label: p.label,
        filed: filedKeys.has(p.key),
      }))}
      extension={rule.extension}
      today={today}
      ended={period.end < today}
      filed={
        data.filed
          ? {
              id: data.filed.id,
              filedDay: berlinDay(data.filed.filedAt),
              // Zurücknehmen geht nur für die jüngste Abgabe.
              canUndo: returns[0]?.id === data.filed.id,
            }
          : null
      }
      rows={vatFormRows(data.figures)}
      payable={data.figures.payable}
      sales={data.sales}
      purchases={data.purchases}
      uncheckedCount={data.uncheckedCount}
      exports={exports.map((e) => ({
        id: e.id,
        rangeStart: e.rangeStart,
        rangeEnd: e.rangeEnd,
        fileName: e.fileName,
        sizeBytes: e.sizeBytes,
        sha256: e.sha256,
        url: e.blobUrl,
        createdAt: e.createdAt.toISOString(),
      }))}
      canWrite={hasRole(session.user.role, CAN_WRITE)}
    />
  );
}
