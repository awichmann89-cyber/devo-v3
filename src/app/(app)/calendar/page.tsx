import { prisma } from "@/lib/prisma";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { Timeline } from "./timeline";
import { CalendarFeedForm } from "./calendar-feed-form";
import { getOrCreateCalendarToken } from "@/lib/settings";
import { auth } from "@/auth";
import { rangeHasClockTime } from "@/lib/personnel-schedule";

export default async function CalendarPage(props: { searchParams: Promise<{ month?: string }> }) {
  const sp = await props.searchParams;

  const now = new Date();
  let viewStart: Date;
  if (sp.month) {
    const [y, m] = sp.month.split("-").map(Number);
    viewStart = new Date(y, m - 1, 1);
  } else {
    viewStart = new Date(now.getFullYear(), now.getMonth(), 1);
  }

  // Das Monats-Grid zeigt 6 Wochen (42 Tage), beginnend mit dem Montag der
  // Woche, in der der 1. des Monats liegt. Wir laden Projekte, deren Planungs-
  // Zeitraum sich mit diesem 42-Tage-Fenster überschneidet.
  const offsetFromMonday = (viewStart.getDay() + 6) % 7;
  const gridStart = new Date(viewStart);
  gridStart.setDate(viewStart.getDate() - offsetFromMonday);
  gridStart.setHours(0, 0, 0, 0);
  const gridEnd = new Date(gridStart);
  gridEnd.setDate(gridStart.getDate() + 41);
  gridEnd.setHours(23, 59, 59, 999);

  const projects = await prisma.project.findMany({
    where: {
      deletedAt: null,
      planningStart: { lte: gridEnd },
      planningEnd: { gte: gridStart },
      // Verkaufsprojekte haben keinen Zeitraum — nichts zu planen.
      kind: { not: "VERKAUF" },
    },
    include: {
      _count: { select: { assignments: true } },
      customer: { select: { name: true } },
    },
    orderBy: { planningStart: "asc" },
  });

  const calendarToken = await getOrCreateCalendarToken();

  // Mit dem eingeloggten Account verknüpfte Person (Personalstamm) — speist
  // die "Meine Einsätze"-Card und das persönliche Personalplanungs-Abo.
  const session = await auth();
  const linkedPerson = session?.user.id
    ? await prisma.person.findFirst({
        where: { userId: session.user.id, active: true },
        select: { id: true, name: true, personalToken: true },
      })
    : null;

  // Token lazy anlegen (Muster Personen-Detailseite) — das Abo soll direkt
  // beim ersten Besuch der Kalender-Seite funktionieren.
  let personalToken = linkedPerson?.personalToken ?? null;
  if (linkedPerson && !personalToken) {
    personalToken = crypto.randomUUID().replace(/-/g, "");
    await prisma.person.update({
      where: { id: linkedPerson.id },
      data: { personalToken },
    });
  }

  const myAssignments = linkedPerson
    ? await prisma.personAssignment.findMany({
        where: { personId: linkedPerson.id, project: { deletedAt: null } },
        include: {
          projectService: {
            select: { serviceItem: { select: { name: true } } },
          },
          billingPeriod: { select: { start: true, end: true } },
          project: {
            select: {
              id: true,
              name: true,
              status: true,
              planningStart: true,
              planningEnd: true,
            },
          },
        },
      })
    : [];
  // Eigene Einsätze als Kalender-Chips. Fallback-Kette:
  // Uhrzeiten → gewählter Berechnungszeitraum → Planungszeitraum.
  const myAssignmentChips = myAssignments.map((a) => ({
    id: a.id,
    projectId: a.project.id,
    projectName: a.project.name,
    status: a.project.status,
    serviceName: a.projectService.serviceItem.name,
    start: (a.plannedStart ?? a.billingPeriod?.start ?? a.project.planningStart).toISOString(),
    end: (a.plannedEnd ?? a.billingPeriod?.end ?? a.project.planningEnd).toISOString(),
    // Zeitgenau auch, wenn der zugrunde liegende Zeitraum Uhrzeiten trägt.
    timed:
      a.plannedStart !== null ||
      rangeHasClockTime(
        a.billingPeriod?.start ?? a.project.planningStart,
        a.billingPeriod?.end ?? a.project.planningEnd
      ),
    notes: a.notes,
  }));

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="pt-4">
          <Timeline
            viewStart={viewStart.toISOString()}
            projects={projects.map((p) => ({
              id: p.id,
              name: p.name,
              customer: p.customer?.name ?? null,
              status: p.status,
              planningStart: p.planningStart.toISOString(),
              planningEnd: p.planningEnd.toISOString(),
              deviceCount: p._count.assignments,
            }))}
            myAssignments={myAssignmentChips}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Kalender-Feeds zum Abonnieren
            <InfoHint
              text={
                <div className="space-y-2">
                  <p>
                    ICS-URLs für Google Kalender, Apple Kalender oder Outlook:
                    Planungs- und Berechnungszeiträume (alle Projekte) sowie
                    deine persönliche Personalplanung — Aktualisierung erfolgt
                    automatisch.
                  </p>
                  <p className="font-medium">So abonnierst du den Kalender in Google:</p>
                  <ol className="ml-4 list-decimal space-y-1">
                    <li>
                      Google Kalender öffnen → links bei „Weitere Kalender&quot; auf das + klicken
                    </li>
                    <li>„Über URL&quot; auswählen, eine der URLs einfügen</li>
                    <li>„Kalender hinzufügen&quot; — der Kalender erscheint und aktualisiert sich automatisch</li>
                  </ol>
                  <p>
                    Google synchronisiert ICS-Feeds typischerweise alle paar
                    Stunden, nicht in Echtzeit.
                  </p>
                </div>
              }
            />
          </CardTitle>
        </CardHeader>
        <CardContent>
          <CalendarFeedForm
            initialToken={calendarToken}
            personalToken={personalToken}
          />
        </CardContent>
      </Card>
    </div>
  );
}
