"use client";

import { useState, useTransition } from "react";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { FilterSearch } from "@/components/filters/filter-controls";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  ArrowRight,
  Trash2,
  Package,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Cable as CableIcon,
} from "lucide-react";
import Link from "next/link";
import {
  addItemToPackUnit,
  removeItemFromPackUnit,
  updateItemQuantity,
  addCableToPackUnit,
  removeCableFromPackUnit,
  updateCableItemQuantity,
} from "../actions";
import { toast } from "sonner";
import { cn, formatCurrency } from "@/lib/utils";
import { cableSpecLabel } from "@/lib/labels";
import { groupItemsByCategory } from "@/lib/category-tree";
import { HorizontalSplit } from "@/components/ui/horizontal-split";
import { QtyStepper } from "@/components/project/group-table";
import type { Cable, Category, Device } from "@prisma/client";
import { toastError } from "@/lib/toast";
import { unwrap } from "@/lib/action-result";

type DeviceVM = Device & { category: Category | null };
type CableVM = Cable & { category: Category | null };

type ItemVM = {
  id: string;
  deviceId: string;
  quantity: number;
  device: DeviceVM;
};

type CableItemVM = {
  id: string;
  cableId: string;
  quantity: number;
  cable: CableVM;
};

interface Props {
  packUnitId: string;
  stockQuantity: number;
  items: ItemVM[];
  cableItems: CableItemVM[];
  allDevices: DeviceVM[];
  allCables: CableVM[];
  categories: Category[];
  /** Pro Gerät: aktuelle Gesamt-Allokation (Σ PU.stock × item.qty) und Bestand */
  allocationByDeviceId: Record<string, { total: number; stock: number }>;
  /** Analog für Kabel */
  allocationByCableId: Record<string, { total: number; stock: number }>;
}

/**
 * Inhalt einer Packeinheit — im selben Layout wie die Material-Seite eines
 * Projekts: links der Katalog (Kategorie-Ordner + Kabel-Ordner, Pfeil fügt
 * hinzu), rechts EINE durchgehende Tabelle mit Geräten und Kabeln. Gruppen
 * gibt es hier nicht.
 */
export function ItemsManager({
  packUnitId,
  stockQuantity,
  items,
  cableItems,
  allDevices,
  allCables,
  categories,
  allocationByDeviceId,
  allocationByCableId,
}: Props) {
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [collapsedCats, setCollapsedCats] = useState<Set<string>>(new Set());

  function toggleCat(key: string) {
    setCollapsedCats((prev) => {
      const s = new Set(prev);
      if (s.has(key)) s.delete(key);
      else s.add(key);
      return s;
    });
  }

  // Bereits enthaltene Typen fehlen im Katalog: erneutes Hinzufügen würde die
  // Menge auf 1 zurücksetzen — die Menge wird rechts in der Tabelle geändert.
  const q = search.toLowerCase();
  const usedDeviceIds = new Set(items.map((it) => it.deviceId));
  const availableDevices = allDevices
    .filter((d) => !usedDeviceIds.has(d.id))
    .filter(
      (d) =>
        !q ||
        d.name.toLowerCase().includes(q) ||
        (d.manufacturer ?? "").toLowerCase().includes(q) ||
        (d.model ?? "").toLowerCase().includes(q) ||
        (d.description ?? "").toLowerCase().includes(q)
    );
  const usedCableIds = new Set(cableItems.map((it) => it.cableId));
  const availableCables = allCables
    .filter((c) => !usedCableIds.has(c.id))
    .filter(
      (c) =>
        !q ||
        c.name.toLowerCase().includes(q) ||
        (c.cableType ?? "").toLowerCase().includes(q) ||
        (c.connectorA ?? "").toLowerCase().includes(q) ||
        (c.connectorB ?? "").toLowerCase().includes(q) ||
        (c.description ?? "").toLowerCase().includes(q)
    );

  function run(fn: () => Promise<unknown>, action: string, success?: string) {
    startTransition(async () => {
      try {
        await fn();
        if (success) toast.success(success);
      } catch (e) {
        toastError(e, action);
      }
    });
  }

  const handleAddDevice = (deviceId: string) =>
    run(() => addItemToPackUnit(packUnitId, { deviceId, quantity: 1 }).then(unwrap), "Anlegen", "Gerät hinzugefügt");
  const handleDeviceQty = (itemId: string, v: number) =>
    v >= 1 && run(() => updateItemQuantity(itemId, v).then(unwrap), "Speichern");
  const handleRemoveDevice = (itemId: string) =>
    run(() => removeItemFromPackUnit(itemId).then(unwrap), "Löschen", "Gerät entfernt");
  const handleAddCable = (cableId: string) =>
    run(() => addCableToPackUnit(packUnitId, { cableId, quantity: 1 }).then(unwrap), "Anlegen", "Kabel hinzugefügt");
  const handleCableQty = (itemId: string, v: number) =>
    v >= 1 && run(() => updateCableItemQuantity(itemId, v).then(unwrap), "Speichern");
  const handleRemoveCable = (itemId: string) =>
    run(() => removeCableFromPackUnit(itemId).then(unwrap), "Löschen", "Kabel entfernt");

  const isOverDevice = (deviceId: string) => {
    const a = allocationByDeviceId[deviceId];
    return !!a && a.total > a.stock;
  };
  const isOverCable = (cableId: string) => {
    const a = allocationByCableId[cableId];
    return !!a && a.total > a.stock;
  };
  const overCount =
    items.filter((it) => isOverDevice(it.deviceId)).length +
    cableItems.filter((it) => isOverCable(it.cableId)).length;

  const showTotal = stockQuantity > 1;
  const colSpanAll = showTotal ? 6 : 5;
  const pieces = items.reduce((s, it) => s + it.quantity, 0);
  const dailyTotal = items.reduce(
    (s, it) => s + Number(it.device.dailyRate) * it.quantity,
    0
  );

  /** „x / y Bestand belegt" unter dem Namen — rot bei Überbelegung. */
  function allocationLine(alloc: { total: number; stock: number } | undefined) {
    if (!alloc) return null;
    const over = alloc.total > alloc.stock;
    return (
      <div
        className={cn(
          "mt-0.5 text-[11px]",
          over ? "font-semibold text-destructive" : "text-muted-foreground"
        )}
      >
        {over && <AlertTriangle className="mr-0.5 inline h-3 w-3" />}
        {alloc.total} / {alloc.stock} Bestand belegt
      </div>
    );
  }

  return (
    <Card className="flex flex-col lg:h-[calc(100vh-80px)] lg:overflow-hidden">
      <CardContent className="flex min-h-0 flex-1 flex-col p-4">
        <HorizontalSplit
          storageKey="devo:material-split"
          mobileLeftLabel="Katalog"
          defaultLeftPx={360}
          minLeftPx={280}
          minRightPx={520}
          className="lg:min-h-0 lg:flex-1 lg:items-stretch"
          leftClassName="lg:flex lg:flex-col lg:min-h-0"
          rightClassName="lg:flex lg:flex-col lg:min-h-0"
          left={
            <div className="flex flex-col lg:min-h-0 lg:flex-1">
              <div className="space-y-3 pb-3">
                <CardTitle className="flex items-center gap-2">
                  <Package className="h-4 w-4" /> Katalog
                </CardTitle>
                <FilterSearch
                  grow
                  value={search}
                  onChange={setSearch}
                  placeholder="Gerät oder Kabel suchen…"
                />
              </div>
              <div className="rounded-lg border lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
                <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  <span className="flex-1">Bezeichnung</span>
                  <span className="w-10 text-right">Frei</span>
                  <span className="w-7" />
                </div>
                {availableDevices.length === 0 && availableCables.length === 0 ? (
                  <p className="px-3 py-8 text-center text-xs text-muted-foreground">
                    {allDevices.length === 0 && allCables.length === 0
                      ? "Noch keine Geräte oder Kabel angelegt"
                      : "Keine Treffer"}
                  </p>
                ) : (
                  <ul className="divide-y">
                    {groupItemsByCategory(availableDevices, categories).map((catGroup) => {
                      if (catGroup.ancestorKeys.some((k) => collapsedCats.has(k))) {
                        return null;
                      }
                      const isCollapsed = collapsedCats.has(catGroup.key);
                      return (
                        <li key={catGroup.key}>
                          <button
                            type="button"
                            className="flex w-full items-center gap-1.5 bg-muted/50 px-3 py-2 text-left text-xs font-semibold hover:bg-muted"
                            onClick={() => toggleCat(catGroup.key)}
                            style={{ paddingLeft: `${0.75 + catGroup.depth * 1.5}rem` }}
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                            )}
                            {isCollapsed ? (
                              <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <span className="flex-1 truncate">{catGroup.name}</span>
                            {catGroup.items.length > 0 && (
                              <span className="shrink-0 font-normal text-muted-foreground">
                                {catGroup.items.length}
                              </span>
                            )}
                          </button>
                          {!isCollapsed && (
                            <ul className="divide-y">
                              {catGroup.items.map((d) => {
                                const free =
                                  d.stockQuantity - (allocationByDeviceId[d.id]?.total ?? 0);
                                return (
                                  <li
                                    key={d.id}
                                    className="group flex items-center gap-2 py-1 pr-2 hover:bg-accent/40"
                                    style={{ paddingLeft: `${1.25 + catGroup.depth * 1.25}rem` }}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate text-sm font-medium">{d.name}</div>
                                    </div>
                                    <span
                                      className={cn(
                                        "num shrink-0 text-[11px]",
                                        free <= 0
                                          ? "font-semibold text-destructive"
                                          : "text-muted-foreground"
                                      )}
                                    >
                                      {free}
                                    </span>
                                    <Button
                                      variant="ghost"
                                      size="iconXs"
                                      className="shrink-0 opacity-60 group-hover:opacity-100"
                                      disabled={pending}
                                      onClick={() => handleAddDevice(d.id)}
                                      title="Zur Packeinheit hinzufügen"
                                    >
                                      <ArrowRight className="h-4 w-4" />
                                    </Button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    })}

                    {/* Kabel — eigener Ordner am Ende des Katalogs */}
                    <li key="__cables__">
                      <button
                        type="button"
                        className="flex w-full items-center gap-1.5 bg-muted/50 px-3 py-2 text-left text-xs font-semibold hover:bg-muted"
                        onClick={() => toggleCat("__cables__")}
                      >
                        {collapsedCats.has("__cables__") ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <CableIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span className="flex-1 truncate">Kabel</span>
                        {availableCables.length > 0 && (
                          <span className="shrink-0 font-normal text-muted-foreground">
                            {availableCables.length}
                          </span>
                        )}
                      </button>
                      {!collapsedCats.has("__cables__") && (
                        <ul className="divide-y">
                          {availableCables.length === 0 && (
                            <li className="px-6 py-2 text-xs text-muted-foreground">
                              {allCables.length === 0 ? "Noch keine Kabel angelegt" : "Keine Treffer"}
                            </li>
                          )}
                          {availableCables.map((c) => {
                            const free =
                              c.stockQuantity - (allocationByCableId[c.id]?.total ?? 0);
                            return (
                              <li
                                key={c.id}
                                className="group flex items-center gap-2 py-1 pl-6 pr-2 hover:bg-accent/40"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-sm font-medium">{c.name}</div>
                                  {(c.cableType || c.lengthMeters != null) && (
                                    <div className="truncate text-[11px] text-muted-foreground">
                                      {[
                                        c.cableType,
                                        c.lengthMeters != null ? `${Number(c.lengthMeters)} m` : null,
                                      ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </div>
                                  )}
                                </div>
                                <span
                                  className={cn(
                                    "num shrink-0 text-[11px]",
                                    free <= 0
                                      ? "font-semibold text-destructive"
                                      : "text-muted-foreground"
                                  )}
                                >
                                  {free}
                                </span>
                                <Button
                                  variant="ghost"
                                  size="iconXs"
                                  className="shrink-0 opacity-60 group-hover:opacity-100"
                                  disabled={pending}
                                  onClick={() => handleAddCable(c.id)}
                                  title="Zur Packeinheit hinzufügen"
                                >
                                  <ArrowRight className="h-4 w-4" />
                                </Button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  </ul>
                )}
              </div>
            </div>
          }
          right={
            <div className="flex flex-col lg:min-h-0 lg:flex-1">
              <div className="mb-2 flex min-h-[30px] flex-wrap items-center gap-2 px-0.5">
                <div className="text-xs text-muted-foreground">
                  <span className="font-bold text-foreground">{pieces} Stück</span> pro
                  Packeinheit
                  {cableItems.length > 0 && <> · {cableItems.length} Kabeltypen</>}
                </div>
              </div>

              {overCount > 0 && (
                <div className="mb-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm">
                  <div className="flex items-center gap-2 font-medium text-destructive">
                    <AlertTriangle className="h-4 w-4" />
                    Überbelegung: {overCount} {overCount === 1 ? "Position" : "Positionen"} überbucht
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Der Gesamtbedarf (alle Packeinheiten × deren Lagerbestand) übersteigt den
                    vorhandenen Bestand. Reduziere die Anzahl pro Case, den Lagerbestand dieser
                    Packeinheit, oder erhöhe den Geräte- bzw. Kabel-Bestand.
                  </div>
                </div>
              )}

              {/* EINE durchgehende Tabelle: Geräte und Kabel. */}
              <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card lg:flex-1">
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <Table density="dense">
                    <TableHeader>
                      <TableRow className="hover:bg-secondary">
                        <TableHead>Gerät / Kabel</TableHead>
                        <TableHead className="w-[110px] text-center">Anzahl</TableHead>
                        {showTotal && (
                          <TableHead className="w-[96px] text-right">
                            Gesamt (× {stockQuantity})
                          </TableHead>
                        )}
                        <TableHead className="w-[96px] text-right">€ / Tag</TableHead>
                        <TableHead className="w-[110px] text-right">Summe</TableHead>
                        <TableHead className="w-[60px]"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.length === 0 && cableItems.length === 0 && (
                        <TableRow>
                          <TableCell
                            colSpan={colSpanAll}
                            className="py-12 text-center text-sm text-muted-foreground"
                          >
                            Noch nichts in dieser Packeinheit — Gerät oder Kabel im Katalog
                            anklicken (Pfeil-Button).
                          </TableCell>
                        </TableRow>
                      )}

                      {items.map((it) => {
                        const over = isOverDevice(it.deviceId);
                        const rate = Number(it.device.dailyRate);
                        const make = [it.device.manufacturer, it.device.model]
                          .filter(Boolean)
                          .join(" ");
                        const showMake =
                          make && make.toLowerCase() !== it.device.name.toLowerCase();
                        return (
                          <TableRow
                            key={it.id}
                            className={cn(
                              over && "bg-destructive-subtle/70 hover:bg-destructive-subtle"
                            )}
                          >
                            <TableCell>
                              <Link
                                href={`/devices/${it.device.id}`}
                                className={cn(
                                  "block truncate font-medium hover:underline",
                                  over && "text-destructive"
                                )}
                              >
                                {it.device.name}
                              </Link>
                              {showMake && (
                                <div className="truncate text-[11px] text-muted-foreground">
                                  {make}
                                </div>
                              )}
                              {it.device.description?.trim() && (
                                <div className="truncate text-[11px] text-muted-foreground">
                                  {it.device.description}
                                </div>
                              )}
                              {allocationLine(allocationByDeviceId[it.deviceId])}
                            </TableCell>
                            <TableCell className="text-center">
                              <QtyStepper
                                value={it.quantity}
                                onChange={(v) => handleDeviceQty(it.id, v)}
                                disabled={pending}
                                invalid={over}
                              />
                            </TableCell>
                            {showTotal && (
                              <TableCell className="num text-right text-sm">
                                {it.quantity * stockQuantity}
                              </TableCell>
                            )}
                            <TableCell className="num text-right text-sm">
                              {formatCurrency(rate)}
                            </TableCell>
                            <TableCell className="num text-right text-sm font-medium">
                              {formatCurrency(rate * it.quantity)}
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="iconXs"
                                  onClick={() => handleRemoveDevice(it.id)}
                                  disabled={pending}
                                  title="Aus Packeinheit entfernen"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}

                      {cableItems.map((it) => {
                        const over = isOverCable(it.cableId);
                        const spec = [it.cable.cableType, cableSpecLabel(it.cable)]
                          .filter(Boolean)
                          .join(" · ");
                        return (
                          <TableRow
                            key={it.id}
                            className={cn(
                              over && "bg-destructive-subtle/70 hover:bg-destructive-subtle"
                            )}
                          >
                            <TableCell>
                              <Link
                                href={`/material/cables/${it.cable.id}`}
                                className={cn(
                                  "block truncate font-medium hover:underline",
                                  over && "text-destructive"
                                )}
                              >
                                {it.cable.name}
                              </Link>
                              {spec && (
                                <div className="truncate text-[11px] text-muted-foreground">
                                  {spec}
                                </div>
                              )}
                              {allocationLine(allocationByCableId[it.cableId])}
                            </TableCell>
                            <TableCell className="text-center">
                              <QtyStepper
                                value={it.quantity}
                                onChange={(v) => handleCableQty(it.id, v)}
                                disabled={pending}
                                invalid={over}
                              />
                            </TableCell>
                            {showTotal && (
                              <TableCell className="num text-right text-sm">
                                {it.quantity * stockQuantity}
                              </TableCell>
                            )}
                            <TableCell className="text-right text-xs text-muted-foreground">—</TableCell>
                            <TableCell className="text-right text-xs text-muted-foreground">—</TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="iconXs"
                                  onClick={() => handleRemoveCable(it.id)}
                                  disabled={pending}
                                  title="Aus Packeinheit entfernen"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-secondary px-4 py-2.5 text-xs text-muted-foreground">
                  <span>€ / Tag pro Packeinheit</span>
                  <span className="font-mono text-sm font-extrabold text-primary">
                    {formatCurrency(dailyTotal)}
                  </span>
                </div>
              </div>
            </div>
          }
        />
      </CardContent>
    </Card>
  );
}
