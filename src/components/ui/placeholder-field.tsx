"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/** Alles, was nach dem Füllen einer Vorlage noch wie {{…}} aussieht. */
const LEFTOVER = /\{\{[^{}]*\}\}/g;

export function findLeftoverPlaceholders(text: string): string[] {
  return Array.from(new Set(text.match(LEFTOVER) ?? []));
}

type Props = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  rows?: number;
  required?: boolean;
};

/**
 * Eingabefeld, das nicht ersetzte Platzhalter ({{…}}) farbig hinterlegt und
 * darunter benennt. Ein Textfeld kann selbst keine Textteile einfärben —
 * deshalb liegt deckungsgleich dahinter eine Kopie des Textes, in der nur die
 * Markierungen sichtbar sind.
 */
export function PlaceholderField({ id, value, onChange, multiline, rows, required }: Props) {
  const fieldRef = React.useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const backdropRef = React.useRef<HTMLDivElement>(null);
  const leftovers = findLeftoverPlaceholders(value);

  const sync = React.useCallback(() => {
    const field = fieldRef.current;
    const backdrop = backdropRef.current;
    if (!field || !backdrop) return;
    // Breite ohne Scrollleiste übernehmen, sonst bricht die Kopie anders um.
    backdrop.style.width = `${field.clientWidth + 2}px`;
    backdrop.scrollTop = field.scrollTop;
    backdrop.scrollLeft = field.scrollLeft;
  }, []);

  React.useLayoutEffect(sync, [sync, value]);

  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of value.matchAll(LEFTOVER)) {
    parts.push(value.slice(last, m.index));
    parts.push(
      <mark key={m.index} className="rounded-sm bg-warning/35 text-transparent">
        {m[0]}
      </mark>,
    );
    last = m.index + m[0].length;
  }
  parts.push(value.slice(last));

  const shared = {
    id,
    ref: fieldRef,
    value,
    required,
    onScroll: sync,
    onKeyUp: sync,
    onSelect: sync,
    className: "relative bg-transparent",
    "aria-describedby": leftovers.length > 0 && id ? `${id}-leftover` : undefined,
  };

  return (
    <div className="space-y-1.5">
      <div className="relative">
        <div
          ref={backdropRef}
          aria-hidden
          className={cn(
            "pointer-events-none absolute left-0 top-0 h-full overflow-hidden rounded-md border border-transparent bg-card px-3 text-[13px] text-transparent",
            multiline ? "whitespace-pre-wrap break-words py-2" : "flex items-center whitespace-pre py-1.5",
          )}
        >
          {multiline ? (
            <>
              {parts}
              {"\n "}
            </>
          ) : (
            <span>{parts}</span>
          )}
        </div>
        {multiline ? (
          <Textarea {...shared} rows={rows} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <Input {...shared} onChange={(e) => onChange(e.target.value)} />
        )}
      </div>
      {leftovers.length > 0 && (
        <p id={id ? `${id}-leftover` : undefined} className="text-xs text-warning">
          Nicht ersetzt: {leftovers.join(", ")} — bitte korrigieren oder entfernen, vorher lässt sich die Mail nicht senden.
        </p>
      )}
    </div>
  );
}
