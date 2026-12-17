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
import { formatDate, formatDateTime } from "@/lib/utils";

interface PurgeLogRow {
  id: string;
  projectName: string;
  customerName: string | null;
  planningStart: string;
  planningEnd: string;
  quoteNumbers: string[];
  orderConfirmationNumbers: string[];
  invoiceNumbers: string[];
  trashedAt: string;
  trashedByName: string | null;
  purgedAt: string;
  purgedByName: string;
}

function documents(e: PurgeLogRow): [label: string, numbers: string[]][] {
  const groups: [string, string[]][] = [
    ["Angebote", e.quoteNumbers],
    ["Auftragsbestätigungen", e.orderConfirmationNumbers],
    ["Rechnungen", e.invoiceNumbers],
  ];
  return groups.filter(([, numbers]) => numbers.length > 0);
}

/** Protokoll der endgültig gelöschten Projekte — nur lesbar. */
export function PurgeLogTable({ entries }: { entries: PurgeLogRow[] }) {
  return (
    <ListCard
      title="Endgültig gelöscht"
      info="Protokoll aller Projekte, die aus dem Papierkorb endgültig gelöscht wurden. Die Daten selbst sind nicht mehr vorhanden; die Einträge lassen sich nicht ändern oder entfernen."
    >
      <Table density="comfortable">
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Kunde</TableHead>
            <TableHead>Planungszeitraum</TableHead>
            <TableHead>Gelöschte Dokumente</TableHead>
            <TableHead>In den Papierkorb</TableHead>
            <TableHead>Endgültig gelöscht</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.length === 0 && (
            <TableEmpty
              colSpan={6}
              hasData={false}
              entity="Projekte"
              emptyText="Bisher wurde kein Projekt endgültig gelöscht."
            />
          )}
          {entries.map((e) => {
            const docs = documents(e);
            return (
              <TableRow key={e.id}>
                <TableCell className="font-medium">{e.projectName}</TableCell>
                <TableCell className="text-muted-foreground">{e.customerName ?? "—"}</TableCell>
                <TableCell>
                  {formatDate(e.planningStart)} – {formatDate(e.planningEnd)}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {docs.length === 0
                    ? "—"
                    : docs.map(([label, numbers]) => (
                        <div key={label}>
                          {label}: <span className="num">{numbers.join(", ")}</span>
                        </div>
                      ))}
                </TableCell>
                <TableCell>
                  {formatDateTime(e.trashedAt)}
                  <div className="text-muted-foreground">{e.trashedByName ?? "—"}</div>
                </TableCell>
                <TableCell>
                  {formatDateTime(e.purgedAt)}
                  <div className="text-muted-foreground">{e.purgedByName}</div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </ListCard>
  );
}
