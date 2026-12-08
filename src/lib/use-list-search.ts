"use client";

import { useCallback, useLayoutEffect, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * Suchbegriffe der Listen bleiben erhalten, solange man im Bereich bleibt:
 * Liste → Detailseite (Gerät, Projekt, …) → zurück zeigt die Liste weiter
 * gefiltert. Erst wenn eine andere Bereichsseite (Sidebar-Eintrag) geöffnet
 * wird, sind die Begriffe weg.
 *
 * Gespeichert wird in sessionStorage — ein Eintrag für die zuletzt besuchte
 * Bereichsseite samt ihren Suchbegriffen (pro Liste ein Key, z.B. die drei
 * Material-Tabs). Detailseiten ändern die Bereichsseite nicht.
 */

const STORAGE_KEY = "cratel:list-search";

interface Stored {
  page: string;
  values: Record<string, string>;
}

function read(): Stored | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.page !== "string" || typeof parsed?.values !== "object") return null;
    return parsed as Stored;
  } catch {
    return null;
  }
}

function write(stored: Stored) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // sessionStorage nicht verfügbar — Suche gilt dann nur bis zum Seitenwechsel
  }
}

/**
 * Von der Sidebar bei jedem Pfadwechsel aufgerufen: Ist der Pfad eine
 * Bereichsseite und nicht die gespeicherte, werden die Suchbegriffe verworfen.
 */
export function noteListPage(pathname: string, sectionPages: readonly string[]) {
  if (!sectionPages.includes(pathname)) return;
  const stored = read();
  if (stored?.page === pathname) return;
  write({ page: pathname, values: {} });
}

/** Wie `useState("")` für ein Suchfeld, aber mit Gedächtnis (siehe oben). */
export function useListSearch(key: string): [string, (value: string) => void] {
  const pathname = usePathname();
  const [search, setSearchState] = useState("");

  // Vor dem ersten Paint wiederherstellen, damit die Liste nicht kurz
  // ungefiltert aufblitzt. Auf dem Server gibt es kein sessionStorage.
  useLayoutEffect(() => {
    const stored = read();
    if (stored?.page === pathname && stored.values[key]) {
      // Externer Speicher → State: genau der Fall, für den ein Effekt da ist.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSearchState(stored.values[key]);
    }
  }, [key, pathname]);

  const setSearch = useCallback(
    (value: string) => {
      setSearchState(value);
      const stored = read();
      const values = stored?.page === pathname ? { ...stored.values } : {};
      if (value) values[key] = value;
      else delete values[key];
      write({ page: pathname, values });
    },
    [key, pathname]
  );

  return [search, setSearch];
}
