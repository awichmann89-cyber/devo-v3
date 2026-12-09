import { prisma } from "@/lib/prisma";
import { buildPackList, devicesInCases, type PackListItem } from "@/lib/packlist";

/**
 * Rückfrage beim Buchen: Die Buchung lässt eine feste Packeinheit neu
 * mitkommen, obwohl es das Gerät auch lose gibt (z.B. die 7. Klemme, wenn nur
 * 6 lose im Regal liegen und weitere im Funkrack stecken). Der Buchende
 * entscheidet, ob das Case mitkommt oder auf den losen Bestand reduziert wird.
 *
 * Gespeichert wird nichts: die Entscheidung steckt in der Stückzahl, die
 * Packliste rechnet daraus immer dasselbe Ergebnis.
 */
export type PackPrompt = {
  deviceName: string;
  /** Stückzahl dieser Buchung, die die Packeinheit auslöst. */
  requested: number;
  /** Lose im Lager (Bestand minus Stücke in Cases). */
  looseStock: number;
  /**
   * Größte Stückzahl dieser Buchung, bei der kein Case neu dazukommt — oder
   * null, wenn schon 1 Stück eins auslöst (der lose Bestand ist im Projekt
   * bereits verbraucht).
   */
  maxWithoutPack: number | null;
  /** Neu hinzukommende feste Packeinheiten und was sie mitbringen. */
  packs: {
    code: string;
    name: string;
    added: number;
    contents: { deviceName: string; count: number }[];
  }[];
  /** Wie viele Stück des Geräts mit Packeinheit zusätzlich lose gehen. */
  looseAfter: number;
};

type Change =
  | { kind: "add"; deviceId: string; quantity: number }
  | { kind: "update"; assignmentId: string; quantity: number };

/**
 * Prüft, ob eine neue Buchung bzw. Mengenänderung eine feste Packeinheit neu
 * auslöst, die sich mit losen Geräten vermeiden ließe. `null` = keine Rückfrage.
 *
 * Geräte ohne losen Bestand (z.B. Funkstrecken, die es nur im Rack gibt)
 * fragen nie nach — da ist das Case ohnehin der einzige Weg.
 */
export async function findPackPrompt(
  projectId: string,
  change: Change
): Promise<PackPrompt | null> {
  const assignments = await prisma.projectAssignment.findMany({
    where: { projectId },
    select: {
      id: true,
      deviceId: true,
      quantity: true,
      device: { select: { name: true, weight: true, stockQuantity: true } },
    },
  });

  let deviceId: string;
  let previous = 0;
  if (change.kind === "update") {
    const target = assignments.find((a) => a.id === change.assignmentId);
    if (!target) return null;
    deviceId = target.deviceId;
    previous = target.quantity;
    // Weniger Stück lösen nie ein zusätzliches Case aus.
    if (change.quantity <= previous) return null;
  } else {
    deviceId = change.deviceId;
  }

  const device = await prisma.device.findUnique({
    where: { id: deviceId },
    select: { name: true, weight: true, stockQuantity: true },
  });
  if (!device) return null;
  const dev = device;

  const deviceIds = Array.from(new Set([...assignments.map((a) => a.deviceId), deviceId]));
  const packUnits = await prisma.packUnit.findMany({
    where: { items: { some: { deviceId: { in: deviceIds } } } },
    select: {
      id: true,
      code: true,
      name: true,
      packMode: true,
      stockQuantity: true,
      weight: true,
      items: {
        select: { deviceId: true, quantity: true, device: { select: { name: true } } },
      },
    },
  });

  const looseStock = Math.max(
    0,
    device.stockQuantity - (devicesInCases(packUnits).get(deviceId) ?? 0)
  );
  if (looseStock === 0) return null;

  const packInput = packUnits.map((pu) => ({ ...pu, location: null }));
  const base = assignments.map((a) => ({
    id: a.id as string | null,
    deviceId: a.deviceId,
    quantity: a.quantity,
    device: a.device,
  }));

  /** Packliste mit dieser Buchung in Stückzahl `q` (0 = ohne sie). */
  function listWith(q: number): PackListItem[] {
    const rows =
      change.kind === "update"
        ? base.map((a) => (a.id === change.assignmentId ? { ...a, quantity: q } : a))
        : [...base, { id: null, deviceId, quantity: q, device: dev }];
    return buildPackList(
      rows.filter((r) => r.quantity > 0),
      packInput
    );
  }
  function fixedCounts(list: PackListItem[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const it of list) {
      if (it.kind === "PACK" && it.mode === "FIXED") m.set(it.packUnitId, it.quantity);
    }
    return m;
  }

  const before = fixedCounts(listWith(previous));
  const afterList = listWith(change.quantity);
  const newPacks = afterList.filter(
    (it): it is Extract<PackListItem, { kind: "PACK" }> =>
      it.kind === "PACK" &&
      it.mode === "FIXED" &&
      it.quantity > (before.get(it.packUnitId) ?? 0)
  );
  if (newPacks.length === 0) return null;

  // Größte Stückzahl ohne zusätzliches Case suchen (von oben nach unten).
  let maxWithoutPack: number | null = null;
  for (let q = change.quantity - 1; q >= 1; q--) {
    const counts = fixedCounts(listWith(q));
    const grows = Array.from(counts).some(([id, n]) => n > (before.get(id) ?? 0));
    if (!grows) {
      maxWithoutPack = q;
      break;
    }
  }

  const looseAfter = afterList
    .filter((it) => it.kind === "LOOSE" && it.deviceId === deviceId)
    .reduce((s, it) => s + it.quantity, 0);

  return {
    deviceName: device.name,
    requested: change.quantity,
    looseStock,
    maxWithoutPack,
    packs: newPacks.map((p) => {
      const added = p.quantity - (before.get(p.packUnitId) ?? 0);
      return {
        code: p.code,
        name: p.name,
        added,
        contents: p.contents.map((c) => ({
          deviceName: c.deviceName,
          count: c.perUnit * added,
        })),
      };
    }),
    looseAfter,
  };
}
