"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { put } from "@vercel/blob/client";
import { Loader2, UploadCloud } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { toastError } from "@/lib/toast";
import {
  INVOICE_UPLOAD_ACCEPT,
  MAX_INVOICE_UPLOAD_BYTES,
  isAllowedInvoiceType,
  resolveInvoiceType,
} from "@/lib/incoming-invoices";
import { MULTIPART_THRESHOLD_BYTES } from "@/lib/project-files";
import {
  createIncomingInvoiceUploadToken,
  discardOrphanedInvoiceUpload,
  registerIncomingInvoiceUpload,
} from "./actions";
import { unwrap } from "@/lib/action-result";

const MAX_MB = Math.round(MAX_INVOICE_UPLOAD_BYTES / 1024 / 1024);

/**
 * Ablagefläche für Belege. Jede Datei wird zu einem eigenen „Zu prüfen“-
 * Eintrag. Bei genau einer Datei öffnet sich danach direkt die Prüfansicht.
 */
export function InvoiceUploadZone() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const uploading = progress !== null;

  async function uploadOne(file: File): Promise<string | null> {
    if (file.size > MAX_INVOICE_UPLOAD_BYTES) {
      toast.error(`Datei ist größer als ${MAX_MB} MB`, { description: file.name });
      return null;
    }
    const type = resolveInvoiceType(file.type, file.name);
    if (!isAllowedInvoiceType(type)) {
      toast.error("Dateityp nicht unterstützt", {
        description: `${file.name} — möglich sind PDF, Bild oder E-Rechnungs-XML.`,
      });
      return null;
    }
    // Der Blob liegt nach dem Upload im Store, sichtbar wird er erst mit dem
    // DB-Eintrag. Scheitert der zweite Schritt, muss er wieder weg.
    let orphanUrl: string | null = null;
    try {
      const { clientToken, pathname, contentType } =
        unwrap(await createIncomingInvoiceUploadToken({
          name: file.name,
          size: file.size,
          contentType: type,
        }));
      const blob = await put(pathname, file, {
        access: "public",
        token: clientToken,
        contentType,
        multipart: file.size > MULTIPART_THRESHOLD_BYTES,
      });
      orphanUrl = blob.url;
      const created = unwrap(await registerIncomingInvoiceUpload({
        url: blob.url,
        pathname: blob.pathname,
        name: file.name,
      }));
      orphanUrl = null;
      toast.success(`Beleg ${created.docNumber} hochgeladen`, { description: file.name });
      return created.id;
    } catch (e) {
      if (orphanUrl) {
        try {
          unwrap(await discardOrphanedInvoiceUpload(orphanUrl));
        } catch {
          // Aufräumen ist best effort — der eigentliche Fehler zählt.
        }
      }
      toastError(e, "Hochladen");
      return null;
    }
  }

  async function handleFiles(list: FileList | File[]) {
    const files = Array.from(list);
    if (files.length === 0) return;
    const created: string[] = [];
    try {
      // Nacheinander, damit Belegnummern und Toasts in Reihenfolge bleiben.
      for (let i = 0; i < files.length; i++) {
        setProgress(
          files.length > 1 ? `Beleg ${i + 1} von ${files.length}…` : "Wird hochgeladen…"
        );
        const id = await uploadOne(files[i]);
        if (id) created.push(id);
      }
    } finally {
      setProgress(null);
      if (inputRef.current) inputRef.current.value = "";
    }
    if (files.length === 1 && created.length === 1) {
      router.push(`/finances/incoming/${created[0]}`);
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Belege hochladen"
      onDragEnter={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
      }}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      className={cn(
        "flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border-2 border-dashed px-4 py-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        dragActive
          ? "border-primary bg-primary-subtle"
          : "border-input bg-card hover:border-primary",
        uploading && "pointer-events-none opacity-60"
      )}
    >
      {uploading ? (
        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <UploadCloud className="h-5 w-5 shrink-0 text-muted-foreground" />
      )}
      <span className="font-medium">
        {progress ?? "Rechnungen hierher ziehen oder klicken"}
      </span>
      <span className="text-xs text-muted-foreground">
        PDF, Foto oder E-Rechnung (XML) · bis {MAX_MB} MB · jede Datei wird ein Eintrag
      </span>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={`${INVOICE_UPLOAD_ACCEPT},.pdf,.xml,.jpg,.jpeg,.png,.webp`}
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void handleFiles(e.target.files);
        }}
      />
    </div>
  );
}
