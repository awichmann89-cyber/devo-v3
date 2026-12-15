"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRole, CAN_WRITE } from "@/lib/auth-helpers";
import { projectNoteSchema } from "@/lib/validators";
import { toggleTaskLine } from "@/lib/markdown-tasks";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import { blobPathPrefix, safeBlobName } from "@/lib/project-files";
import { MAX_NOTE_IMAGE_BYTES, NOTE_IMAGE_TYPES } from "@/lib/note-images";
import { UserError, guard } from "@/lib/action-result";

/**
 * Aufgaben auf /tasks werden aus den Notizen abgeleitet — jede Änderung an
 * einer Notiz muss die Seite deshalb mit erneuern.
 */
function revalidateNote(projectId: string) {
  revalidatePath(`/projects/${projectId}`);
  revalidatePath("/tasks");
}

export async function createProjectNote(projectId: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = projectNoteSchema.parse(input);

    await prisma.projectNote.create({
      data: {
        projectId,
        title: data.title.trim(),
        content: data.content,
      },
      select: { id: true },
    });

    revalidateNote(projectId);
  });
}

export async function updateProjectNote(id: string, input: unknown) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const data = projectNoteSchema.parse(input);

    const note = await prisma.projectNote.update({
      where: { id },
      data: {
        title: data.title.trim(),
        content: data.content,
      },
      select: { projectId: true },
    });

    revalidateNote(note.projectId);
  });
}

/**
 * Hakt eine einzelne Aufgabe in einer Notiz ab, ohne den Editor zu öffnen.
 *
 * `line` ist die 1-basierte Zeile im Markdown-Quelltext, die die Vorschau zur
 * angeklickten Checkbox gemeldet hat. Der Inhalt wird serverseitig frisch
 * gelesen — passt die Zeile nicht mehr, wurde die Notiz zwischenzeitlich
 * geändert und wir schreiben lieber nichts.
 */
export async function toggleProjectNoteTask(
  id: string,
  line: number,
  checked: boolean
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);

    const note = await prisma.projectNote.findUnique({
      where: { id },
      select: { projectId: true, content: true },
    });
    if (!note) throw new UserError("Notiz nicht gefunden");

    const content = toggleTaskLine(note.content, line, checked);
    if (content === null) {
      throw new UserError(
        "Die Notiz wurde zwischenzeitlich geändert. Bitte die Seite neu laden."
      );
    }

    await prisma.projectNote.update({
      where: { id },
      data: { content },
      select: { id: true },
    });

    revalidateNote(note.projectId);
  });
}

export async function deleteProjectNote(id: string) {
  return guard(async () => {
    await requireRole(CAN_WRITE);
    const note = await prisma.projectNote.delete({
      where: { id },
      select: { projectId: true },
    });
    revalidateNote(note.projectId);
  });
}

/**
 * Signiertes Token, mit dem der Browser ein Bild für eine Notiz direkt in den
 * Blob-Store lädt (gleiches Verfahren wie bei Projekt-Dateien, siehe
 * files-actions.ts). Bilder liegen unter projects/<id>/notes/ und tauchen
 * nicht in der Dateiliste des Projekts auf.
 */
export async function createNoteImageUploadToken(
  projectId: string,
  file: { name: string; size: number; contentType: string }
) {
  return guard(async () => {
    await requireRole(CAN_WRITE);

    if (!(NOTE_IMAGE_TYPES as readonly string[]).includes(file.contentType)) {
      throw new UserError("Nur PNG-, JPG-, GIF- oder WebP-Bilder möglich");
    }
    if (!Number.isFinite(file.size) || file.size <= 0) {
      throw new UserError("Bild ist leer");
    }
    if (file.size > MAX_NOTE_IMAGE_BYTES) {
      const maxMb = Math.round(MAX_NOTE_IMAGE_BYTES / 1024 / 1024);
      throw new UserError(`Bild ist größer als ${maxMb} MB`);
    }

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    if (!project) throw new UserError("Projekt nicht gefunden");

    const pathname = `${blobPathPrefix(projectId)}notes/${safeBlobName(file.name)}`;
    const clientToken = await generateClientTokenFromReadWriteToken({
      pathname,
      addRandomSuffix: true,
      maximumSizeInBytes: MAX_NOTE_IMAGE_BYTES,
      allowedContentTypes: [file.contentType],
      validUntil: Date.now() + 15 * 60 * 1000,
    });

    return { clientToken, pathname };
  });
}
