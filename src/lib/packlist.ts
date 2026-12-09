import { Prisma } from "@prisma/client";
import { cableSpecLabel, cableSpecParts } from "@/lib/labels";

/**
 * Eine PackUnit (Case) wird auf der Packliste als Eintrag aufgeführt:
 * - FIXED: ganzes Case wird mitgenommen, alle enthaltenen Geräte werden vom Bedarf
 *   abgezogen — auch wenn dabei mehr Geräte mitkommen als ursprünglich gebucht.
 *   useCount = max ⌈Bedarf/Inhalt⌉ über alle Items (alle Bedarfe gedeckt).
 * - VARIABLE: es werden nur VOLLE Cases gepackt. Was nicht in ein volles Case
 *   passt, wird als loses Gerät aufgeführt.
 *   useCount = min ⌊Bedarf/Inhalt⌋ über alle Items.
 *
 * Die Packliste leitet die Anzahl der Cases ausschließlich aus dem Bedarf ab —
 * sie ist nicht durch `stockQuantity` der PackUnit begrenzt.
 *
 * Lose Geräte zuerst: Liegt ein Gerät auch lose im Lager (Gerätebestand minus
 * das, was fest in Cases steckt), deckt der lose Bestand den Bedarf zuerst.
 * Ein Case kommt nur für den Bedarf darüber hinaus mit. Beispiel: Klemmen
 * liegen 6× lose im Regal und 4× im Funkrack — 2 gebuchte Klemmen gehen lose,
 * erst bei 7+ kommt das Funkrack mit. Geräte ohne losen Bestand (z.B.
 * Funkstrecken, die nur noch im Rack existieren) ziehen das Case wie bisher.
 * Der lose Bestand ist zeitraumunabhängig — Buchungen anderer Projekte
 * verschieben nichts auf Cases, dafür gibt es die Überbuchungs-Anzeige.
 *
 * Übrig gebliebene Bedarfe ohne passende PackUnit erscheinen als "lose" Items.
 *
 * Gebuchte Kabel (ProjectCableAssignment) erscheinen als eigene CABLE-Einträge.
 * Sie werden NICHT gegen Kabel im Case verrechnet: was im Case liegt, ist
 * Case-Inventar; was gebucht wurde, wird zusätzlich gepackt.
 */
/** Länge und Steckerenden einzeln, siehe cableSpecParts(). */
type CableSpecParts = { lengthLabel: string | null; connectors: string | null };

export type PackListItem =
  | {
      kind: "PACK";
      packUnitId: string;
      code: string;
      name: string;
      /** Freitext aus den Stammdaten — auf der Packliste als Kleingedrucktes. */
      description: string | null;
      mode: "FIXED" | "VARIABLE";
      quantity: number;
      locationName: string | null;
      // Leergewicht des Cases + Gewicht der enthaltenen Kabel (pro Case).
      // Geräte im Case zählen hier bewusst nicht mit.
      weightPerUnit: number;
      contents: { deviceId: string; deviceName: string; perUnit: number; total: number }[];
      // Kabel die in dieser Packeinheit stecken — reisen mit Case mit.
      // Bedarfsunabhängig: was im Case ist, kommt mit.
      // `spec` = Länge + Steckerenden, siehe cableSpecLabel().
      cables: {
        cableId: string;
        cableName: string;
        spec: string | null;
        specParts: CableSpecParts;
        perUnit: number;
        total: number;
      }[];
    }
  | {
      kind: "LOOSE";
      deviceId: string;
      deviceName: string;
      description: string | null;
      quantity: number;
      weightPerUnit: number;
    }
  | {
      // Für das Projekt gebuchtes Kabel — wird lose gepackt und auf der
      // digitalen Packliste manuell abgehakt (kein QR-Code an Kabeln).
      kind: "CABLE";
      cableId: string;
      cableName: string;
      description: string | null;
      // Länge + Steckerenden zur eindeutigen Identifikation beim Packen
      spec: string | null;
      // Dieselbe Angabe getrennt — die Packliste setzt die Steckerenden als
      // eigene Kleingedruckt-Zeile unter die Position, statt sie anzuhängen.
      specParts: CableSpecParts;
      quantity: number;
      weightPerUnit: number;
    };

type AssignmentInput = {
  deviceId: string;
  quantity: number;
  device: {
    name: string;
    description?: string | null;
    weight: Prisma.Decimal | number | null;
    /** Gesamtbestand inkl. der Stücke in Cases — für den losen Bestand. */
    stockQuantity: number;
  };
};

/** Kabel-Stammdaten, soweit die Packliste sie braucht. */
type CableInput = {
  name: string;
  description?: string | null;
  weight?: Prisma.Decimal | number | null;
  lengthMeters?: Prisma.Decimal | number | null;
  connectorA?: string | null;
  connectorB?: string | null;
};

type CableAssignmentInput = {
  cableId: string;
  quantity: number;
  cable: CableInput & { weight: Prisma.Decimal | number | null };
};

type PackUnitInput = {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  packMode: "FIXED" | "VARIABLE";
  /** Anzahl identischer Cases im Lager — für den losen Gerätebestand. */
  stockQuantity: number;
  weight: Prisma.Decimal | number | null;
  location: { name: string } | null;
  items: { deviceId: string; quantity: number; device: { name: string } }[];
  // Optional: Kabel im Case. Wenn nicht übergeben, leeres Array.
  cableItems?: { cableId: string; quantity: number; cable: CableInput }[];
};

/**
 * Stückzahl pro Gerät, die fest in Cases steckt (Inhalt × Anzahl Cases im
 * Lager). Lose = Gerätebestand − dieser Wert. Vollständig ist die Summe nur,
 * wenn alle Packeinheiten übergeben werden, die das Gerät enthalten.
 */
export function devicesInCases(
  packUnits: Pick<PackUnitInput, "stockQuantity" | "items">[]
): Map<string, number> {
  const inCases = new Map<string, number>();
  for (const pu of packUnits) {
    for (const it of pu.items) {
      inCases.set(
        it.deviceId,
        (inCases.get(it.deviceId) ?? 0) + it.quantity * pu.stockQuantity
      );
    }
  }
  return inCases;
}

/**
 * Berechnet die Packliste aus Geräte-Buchungen und verfügbaren PackUnits.
 *
 * Algorithmus (greedy):
 * 1. Bedarf pro Gerät ermitteln, dazu den „Case-Bedarf": was über den losen
 *    Bestand hinausgeht (max(0, Bedarf − lose)). Nur er löst Cases aus.
 * 2. Für jedes PackUnit (sortiert: FIXED zuerst):
 *    - FIXED: useCount = max ⌈Case-Bedarf/Inhalt⌉ über alle Items — Case immer
 *      komplett, kann mehr Geräte mitnehmen als nötig.
 *    - VARIABLE: nur wenn ALLE Inhalte Bedarf haben und mindestens einer davon
 *      Case-Bedarf; useCount = min ⌊Bedarf/Inhalt⌋ — nur volle Cases; Bedarf,
 *      der nicht mehr in ein volles Case passt, fällt nach Punkt 3 als LOOSE raus.
 *    Was ein Case mitbringt, wird von Bedarf und Case-Bedarf abgezogen.
 * 3. Restbedarf landet als LOOSE-Eintrag.
 * 4. Gebuchte Kabel werden pro Kabel-Typ summiert und als CABLE-Einträge
 *    angehängt (unabhängig von den Cases, siehe Typ-Doku oben).
 */
export function buildPackList(
  assignments: AssignmentInput[],
  packUnits: PackUnitInput[],
  cableAssignments: CableAssignmentInput[] = []
): PackListItem[] {
  // 1) Bedarf
  const demand = new Map<string, number>();
  const deviceWeights = new Map<string, number>();
  const deviceNames = new Map<string, string>();
  const deviceDescriptions = new Map<string, string | null>();
  const deviceStock = new Map<string, number>();
  for (const a of assignments) {
    demand.set(a.deviceId, (demand.get(a.deviceId) ?? 0) + a.quantity);
    deviceWeights.set(a.deviceId, Number(a.device.weight ?? 0));
    deviceNames.set(a.deviceId, a.device.name);
    deviceDescriptions.set(a.deviceId, a.device.description ?? null);
    deviceStock.set(a.deviceId, a.device.stockQuantity);
  }

  // Case-Bedarf: nur was über den losen Bestand hinausgeht, zieht Cases.
  const inCases = devicesInCases(packUnits);
  const caseDemand = new Map<string, number>();
  for (const [deviceId, dem] of demand) {
    const loose = Math.max(
      0,
      (deviceStock.get(deviceId) ?? 0) - (inCases.get(deviceId) ?? 0)
    );
    caseDemand.set(deviceId, Math.max(0, dem - loose));
  }

  // 2) PackUnits durchgehen — FIXED zuerst, dann VARIABLE
  const sortedPacks = [...packUnits].sort((a, b) => {
    if (a.packMode === b.packMode) return 0;
    return a.packMode === "FIXED" ? -1 : 1;
  });

  const result: PackListItem[] = [];

  for (const pu of sortedPacks) {
    if (pu.items.length === 0) continue;

    // Bedarf-Snapshot VOR dem Konsumieren, damit "Gesamt" pro Inhalts-Gerät
    // korrekt sein kann (insbesondere für VARIABLE).
    const demandBefore = new Map<string, number>();
    for (const it of pu.items) {
      demandBefore.set(it.deviceId, demand.get(it.deviceId) ?? 0);
    }

    // Wie viele dieser PackUnits brauchen wir?
    // FIXED  → max ⌈Case-Bedarf / Inhalt⌉ über alle Items MIT Case-Bedarf
    //          (Case wird komplett mitgenommen — Inhalte ohne Bedarf fahren
    //          als Mitbringsel mit. Mindestens EIN Item muss über den losen
    //          Bestand hinaus gebraucht werden, sonst gehen die Geräte lose.)
    // VARIABLE → min ⌊Bedarf / Inhalt⌋ — alle Inhalte müssen gebucht sein,
    //          sonst kann das Case nicht voll gepackt werden; und mindestens
    //          einer muss den losen Bestand übersteigen.
    let useCount = 0;
    if (pu.packMode === "FIXED") {
      for (const it of pu.items) {
        const need = Math.ceil((caseDemand.get(it.deviceId) ?? 0) / it.quantity);
        if (need > useCount) useCount = need;
      }
    } else {
      const allBooked = pu.items.every((it) => (demandBefore.get(it.deviceId) ?? 0) > 0);
      const anyBeyondLoose = pu.items.some((it) => (caseDemand.get(it.deviceId) ?? 0) > 0);
      if (allBooked && anyBeyondLoose) {
        useCount = Math.min(
          ...pu.items.map((it) =>
            Math.floor((demandBefore.get(it.deviceId) ?? 0) / it.quantity)
          )
        );
      }
    }
    if (useCount === 0) continue;

    // Geräte aus Demand abziehen
    // Bei beiden Modi: useCount Cases werden komplett gepackt (it.quantity * useCount Stück).
    // FIXED kann den Bedarf übersteigen (das ist Sinn der Sache).
    // VARIABLE übersteigt durch floor() nie den Bedarf — Rest bleibt als LOOSE.
    for (const it of pu.items) {
      const taken = it.quantity * useCount;
      const dem = demand.get(it.deviceId) ?? 0;
      demand.set(it.deviceId, Math.max(0, dem - taken));
      const cdem = caseDemand.get(it.deviceId) ?? 0;
      caseDemand.set(it.deviceId, Math.max(0, cdem - taken));
    }

    // Gewicht pro Case: Leergewicht + die fest darin liegenden Kabel.
    const cableWeight = (pu.cableItems ?? []).reduce(
      (s, ci) => s + Number(ci.cable.weight ?? 0) * ci.quantity,
      0
    );
    const totalWeight = Number(pu.weight ?? 0) + cableWeight;
    result.push({
      kind: "PACK",
      packUnitId: pu.id,
      code: pu.code,
      name: pu.name,
      description: pu.description ?? null,
      mode: pu.packMode,
      quantity: useCount,
      locationName: pu.location?.name ?? null,
      weightPerUnit: totalWeight,
      contents: pu.items.map((it) => ({
        deviceId: it.deviceId,
        deviceName: it.device.name,
        perUnit: it.quantity,
        total: it.quantity * useCount,
      })),
      cables: (pu.cableItems ?? []).map((ci) => ({
        cableId: ci.cableId,
        cableName: ci.cable.name,
        spec: cableSpecLabel(ci.cable),
        specParts: cableSpecParts(ci.cable),
        perUnit: ci.quantity,
        total: ci.quantity * useCount,
      })),
    });
  }

  // 3) Restbedarf als LOOSE
  for (const [deviceId, qty] of demand) {
    if (qty <= 0) continue;
    result.push({
      kind: "LOOSE",
      deviceId,
      deviceName: deviceNames.get(deviceId) ?? "(unbekannt)",
      description: deviceDescriptions.get(deviceId) ?? null,
      quantity: qty,
      weightPerUnit: deviceWeights.get(deviceId) ?? 0,
    });
  }

  // 4) Gebuchte Kabel — pro Kabel-Typ summiert (dasselbe Kabel kann in
  //    mehreren Gruppen gebucht sein).
  const cableDemand = new Map<string, number>();
  const cableNames = new Map<string, string>();
  const cableSpecs = new Map<string, string | null>();
  const cableSpecPartsById = new Map<string, CableSpecParts>();
  const cableDescriptions = new Map<string, string | null>();
  const cableWeights = new Map<string, number>();
  for (const ca of cableAssignments) {
    cableDemand.set(ca.cableId, (cableDemand.get(ca.cableId) ?? 0) + ca.quantity);
    cableNames.set(ca.cableId, ca.cable.name);
    cableSpecs.set(ca.cableId, cableSpecLabel(ca.cable));
    cableSpecPartsById.set(ca.cableId, cableSpecParts(ca.cable));
    cableDescriptions.set(ca.cableId, ca.cable.description ?? null);
    cableWeights.set(ca.cableId, Number(ca.cable.weight ?? 0));
  }
  for (const [cableId, qty] of cableDemand) {
    if (qty <= 0) continue;
    result.push({
      kind: "CABLE",
      cableId,
      cableName: cableNames.get(cableId) ?? "(unbekannt)",
      description: cableDescriptions.get(cableId) ?? null,
      spec: cableSpecs.get(cableId) ?? null,
      specParts: cableSpecPartsById.get(cableId) ?? {
        lengthLabel: null,
        connectors: null,
      },
      quantity: qty,
      weightPerUnit: cableWeights.get(cableId) ?? 0,
    });
  }

  return result;
}
