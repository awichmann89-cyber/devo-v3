"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableEmpty } from "@/components/ui/table-empty";
import { ListCard } from "@/components/layout/list-card";
import { Badge } from "@/components/ui/badge";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { formatDate, cn } from "@/lib/utils";
import {
  projectKindLabel,
  projectKindVariant,
  projectStatusLabel,
  projectStatusRowClass,
  projectStatusVariant,
} from "@/lib/labels";
import type { ProjectKind, ProjectStatus } from "@prisma/client";

interface ProjectRow {
  id: string;
  name: string;
  status: ProjectStatus;
  kind: ProjectKind;
  planningStart: Date;
  planningEnd: Date;
  customer: { name: string } | null;
  maintainer: { name: string | null; email: string } | null;
  billingPeriods: Array<{ start: Date; end: Date }>;
  _count: { assignments: number };
}

import {
  FILTER_STATUS_VERSION,
  restoreSavedStatuses,
  FILTER_DEFAULT_STATUSES as DEFAULT_STATUSES,
  FilterSearch,
  DateRangeControls,
  StatusChips,
  FilterResetButton,
  FilterDivider,
} from "@/components/filters/filter-controls";
import { useListSearch } from "@/lib/use-list-search";

interface Props {
  projects: ProjectRow[];
  initialFrom: string;
  initialTo: string;
  /** Für die profilbezogene Filter-Persistenz (localStorage-Key). */
  userId?: string | null;
  /** Aktion rechts in der Filterleiste, z.B. „Projekt anlegen". */
  action?: ReactNode;
  /** Nebenaktion links davon, z.B. der Link zum Papierkorb. */
  secondaryAction?: ReactNode;
}

export function ProjectsTable({
  projects,
  initialFrom,
  initialTo,
  userId,
  action,
  secondaryAction,
}: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const [search, setSearch] = useListSearch("projects");

  // Zeitraum: lokaler State + URL-Sync (analog Forecast).
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);

  // Status-Multiselect: clientseitig.
  const [statusFilter, setStatusFilter] = useState<Set<ProjectStatus>>(
    new Set(DEFAULT_STATUSES),
  );

  // ----- Filter-Persistenz pro Profil -----
  // Gespeichert wird in localStorage unter einem benutzerspezifischen Key,
  // damit die Filter beim Seitenwechsel (und je Benutzer) erhalten bleiben.
  const storageKey = `devo:projects-filter:${userId ?? "anon"}`;
  const restored = useRef(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw) as {
          from?: string;
          to?: string;
          statuses?: string[];
          v?: number;
          search?: string;
        };
        const valid = restoreSavedStatuses(saved.statuses, saved.v);
        if (valid.length > 0) setStatusFilter(new Set(valid));
        if (typeof saved.search === "string") setSearch(saved.search);
        // Zeitraum nur übernehmen, wenn die URL keinen expliziten trägt.
        if (!params.get("from") && !params.get("to") && saved.from && saved.to) {
          setFrom(saved.from);
          setTo(saved.to);
          const p = new URLSearchParams(params.toString());
          p.set("from", saved.from);
          p.set("to", saved.to);
          router.replace(`/projects?${p.toString()}`);
        }
      }
    } catch {
      // localStorage nicht verfügbar oder korrupt — Defaults verwenden
    }
    restored.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored.current) return;
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          v: FILTER_STATUS_VERSION,
          from,
          to,
          statuses: Array.from(statusFilter),
          search,
        }),
      );
    } catch {
      // localStorage nicht verfügbar — Filter gelten nur für die Session
    }
  }, [from, to, statusFilter, search, storageKey]);

  function applyRange(f: string, t: string) {
    const p = new URLSearchParams(params.toString());
    p.set("from", f);
    p.set("to", t);
    router.replace(`/projects?${p.toString()}`);
  }

  function setPreset(months: number) {
    const now = new Date();
    const f = new Date(now.getFullYear(), now.getMonth(), 1);
    const t = new Date(now.getFullYear(), now.getMonth() + months, 0);
    const fs = f.toISOString().slice(0, 10);
    const ts = t.toISOString().slice(0, 10);
    setFrom(fs);
    setTo(ts);
    applyRange(fs, ts);
  }

  function toggleStatus(s: ProjectStatus) {
    const next = new Set(statusFilter);
    if (next.has(s)) next.delete(s);
    else next.add(s);
    setStatusFilter(next);
  }

  const filtered = useMemo(() => {
    return projects.filter((p) => {
      if (!statusFilter.has(p.status)) return false;
      if (search) {
        const q = search.toLowerCase();
        const matches =
          p.name.toLowerCase().includes(q) ||
          (p.customer?.name ?? "").toLowerCase().includes(q);
        if (!matches) return false;
      }
      return true;
    });
  }, [projects, search, statusFilter]);

  const filtersAtDefault =
    statusFilter.size === DEFAULT_STATUSES.length &&
    DEFAULT_STATUSES.every((s) => statusFilter.has(s)) &&
    search === "";

  function resetClientFilters() {
    setStatusFilter(new Set(DEFAULT_STATUSES));
    setSearch("");
  }

  return (
    <ListCard
      title="Projekte"
      info="Veranstaltungen mit Planungs- und Berechnungszeitraum. Zeitraum und Status-Filter werden pro Benutzerprofil gespeichert."
      action={action}
      secondaryAction={secondaryAction}
      count={{ shown: filtered.length, total: projects.length }}
      filters={
        <>
          <FilterSearch value={search} onChange={setSearch} placeholder="Name oder Kunde…" />
          <DateRangeControls
            from={from}
            to={to}
            onRangeChange={(f, t) => {
              setFrom(f);
              setTo(t);
              if (f && t) applyRange(f, t);
            }}
            onPreset={setPreset}
          />
          <FilterDivider />
          <StatusChips selected={statusFilter} onToggle={toggleStatus} />
          {!filtersAtDefault && <FilterResetButton onClick={resetClientFilters} />}
        </>
      }
    >
      <Table density="comfortable">
        <TableHeader>
          <TableRow>
            <TableHead>Status</TableHead>
            <TableHead>Kategorie</TableHead>
            <TableHead>Name</TableHead>
            <TableHead>Kunde</TableHead>
            <TableHead>Verantwortlich</TableHead>
            <TableHead>Planungszeitraum</TableHead>
            <TableHead>Berechnungszeitraum</TableHead>
            <TableHead className="text-right">Geräte</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.length === 0 && (
            <TableEmpty
              colSpan={8}
              hasData={projects.length > 0}
              entity="Projekte"
              emptyText="Keine Projekte im gewählten Zeitraum."
            />
          )}
          {filtered.map((p) => (
            <TableRow
              key={p.id}
              className={cn("cursor-pointer", projectStatusRowClass(p.status))}
              onClick={() => router.push(`/projects/${p.id}`)}
            >
              <TableCell>
                <Badge variant={projectStatusVariant(p.status)} size="sm">
                  {projectStatusLabel(p.status)}
                </Badge>
              </TableCell>
              <TableCell>
                <Badge variant={projectKindVariant(p.kind)} size="sm">
                  {projectKindLabel(p.kind)}
                </Badge>
              </TableCell>
              <TableCell>
                <Link
                  href={`/projects/${p.id}`}
                  className="font-medium hover:underline"
                  onClick={(e) => e.stopPropagation()}
                >
                  {p.name}
                </Link>
              </TableCell>
              <TableCell className="text-muted-foreground">
                {p.customer?.name ?? "—"}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {p.maintainer ? p.maintainer.name || p.maintainer.email : "—"}
              </TableCell>
              <TableCell>
                {/* Verkaufsprojekte haben keinen Zeitraum — ihr Planungsdatum
                    ist das Erstellungsdatum. */}
                {p.kind === "VERKAUF" ? (
                  <span className="text-muted-foreground">
                    Verkauf · erstellt {formatDate(p.planningStart)}
                  </span>
                ) : (
                  <>
                    {formatDate(p.planningStart)} – {formatDate(p.planningEnd)}
                  </>
                )}
              </TableCell>
              <TableCell>
                {p.billingPeriods.length === 0 ? (
                  <span className="text-muted-foreground">—</span>
                ) : p.billingPeriods.length === 1 ? (
                  <>
                    {formatDate(p.billingPeriods[0].start)} –{" "}
                    {formatDate(p.billingPeriods[0].end)}
                  </>
                ) : (
                  <>
                    {formatDate(p.billingPeriods[0].start)} –{" "}
                    {formatDate(p.billingPeriods[p.billingPeriods.length - 1].end)}
                    <span className="ml-1 text-xs text-muted-foreground">
                      ({p.billingPeriods.length} Zeiträume)
                    </span>
                  </>
                )}
              </TableCell>
              <TableCell className="num text-right">{p._count.assignments}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ListCard>
  );
}
