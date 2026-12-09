"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { cn } from "@/lib/utils";
import { buildGiroCodePayload, giroCodeProblem, type GiroCodeInput } from "@/lib/giro-code";

/**
 * GiroCode (EPC-QR) für eine Überweisung. Wird komplett im Browser erzeugt.
 * Fehlen Angaben (IBAN, Betrag), zeigt die Fläche den Grund statt eines Codes.
 */
export function GiroCode({
  input,
  size = 168,
  className,
}: {
  input: Partial<GiroCodeInput>;
  size?: number;
  className?: string;
}) {
  const problem = giroCodeProblem(input);
  const payload = problem ? null : buildGiroCodePayload(input as GiroCodeInput);
  const [dataUrl, setDataUrl] = useState<string>("");

  useEffect(() => {
    if (!payload) {
      setDataUrl("");
      return;
    }
    let cancelled = false;
    // Fehlerkorrektur M ist Vorgabe des EPC-Standards. Doppelte Pixelzahl,
    // damit der Code auf Retina-Displays scharf bleibt.
    QRCode.toDataURL(payload, {
      width: size * 2,
      margin: 2,
      errorCorrectionLevel: "M",
    }).then((url) => {
      if (!cancelled) setDataUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [payload, size]);

  const box = { width: size, height: size };

  if (problem) {
    return (
      <div
        style={box}
        className={cn(
          "flex shrink-0 items-center justify-center rounded-lg border border-dashed p-3 text-center text-xs text-muted-foreground",
          className
        )}
      >
        Kein QR-Code: {problem}
      </div>
    );
  }
  if (!dataUrl) {
    return <div style={box} className={cn("shrink-0 animate-pulse rounded-lg bg-muted", className)} />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={dataUrl}
      alt={`GiroCode für die Überweisung an ${input.name}`}
      style={box}
      // Immer weißer Grund — auch im Dark Mode muss der Code scanbar bleiben.
      className={cn("shrink-0 rounded-lg border bg-white", className)}
    />
  );
}
