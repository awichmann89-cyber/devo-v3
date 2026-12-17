import { prisma } from "@/lib/prisma";
import { requireAuth, hasRole, CAN_ADMIN, CAN_WRITE } from "@/lib/auth-helpers";
import { TrashTable } from "./trash-table";
import { PurgeLogTable } from "./purge-log-table";

export default async function ProjectTrashPage() {
  const session = await requireAuth();

  const [projects, purgeLog] = await Promise.all([
    loadTrashedProjects(),
    prisma.projectPurgeLog.findMany({ orderBy: { purgedAt: "desc" } }),
  ]);

  return (
    <div className="space-y-4">
      <TrashTable
        projects={projects.map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          planningStart: p.planningStart.toISOString(),
          planningEnd: p.planningEnd.toISOString(),
          deletedAt: p.deletedAt!.toISOString(),
          customerName: p.customer?.name ?? null,
          deletedByName: p.deletedBy ? p.deletedBy.name || p.deletedBy.email : null,
          counts: p._count,
        }))}
        canRestore={hasRole(session.user.role, CAN_WRITE)}
        canPurge={hasRole(session.user.role, CAN_ADMIN)}
      />
      <PurgeLogTable
        entries={purgeLog.map((e) => ({
          id: e.id,
          projectName: e.projectName,
          customerName: e.customerName,
          planningStart: e.planningStart.toISOString(),
          planningEnd: e.planningEnd.toISOString(),
          quoteNumbers: e.quoteNumbers,
          orderConfirmationNumbers: e.orderConfirmationNumbers,
          invoiceNumbers: e.invoiceNumbers,
          trashedAt: e.trashedAt.toISOString(),
          trashedByName: e.trashedByName,
          purgedAt: e.purgedAt.toISOString(),
          purgedByName: e.purgedByName,
        }))}
      />
    </div>
  );
}

function loadTrashedProjects() {
  return prisma.project.findMany({
    where: { deletedAt: { not: null } },
    orderBy: { deletedAt: "desc" },
    select: {
      id: true,
      name: true,
      kind: true,
      planningStart: true,
      planningEnd: true,
      deletedAt: true,
      customer: { select: { name: true } },
      deletedBy: { select: { name: true, email: true } },
      _count: {
        select: {
          quotes: true,
          orderConfirmations: true,
          // Mahnungen zählen nicht eigens — sie hängen an ihrer Rechnung.
          invoices: { where: { kind: "INVOICE" } },
          timeEntries: true,
          files: true,
        },
      },
    },
  });
}
