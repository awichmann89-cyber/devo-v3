import Image from "@tiptap/extension-image";
import { mergeAttributes } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  buildImageSrc,
  parseImageSrc,
  type ImageAlign,
} from "@/lib/note-images";

/** Inline-Style für Breite und Ausrichtung — gleich in Editor und Anzeige. */
export function imageStyle(width: number | null, align: ImageAlign): string {
  const margin =
    align === "center"
      ? "margin-left:auto;margin-right:auto;"
      : align === "right"
        ? "margin-left:auto;margin-right:0;"
        : "";
  return `display:block;max-width:100%;height:auto;${width ? `width:${width}%;` : ""}${margin}`;
}

type MarkdownSerializerState = {
  write: (text: string) => void;
  esc: (text: string) => string;
};

/**
 * Bild-Knoten für den Notiz-Editor. Breite und Ausrichtung sind eigene
 * Attribute; im Markdown landen sie im Fragment der Adresse (siehe
 * lib/note-images.ts), damit das Speicherformat reines Markdown bleibt.
 *
 * Bewusst `inline`: Markdown kennt Bilder nur innerhalb eines Absatzes —
 * so bleibt die Umwandlung Editor ⇄ Markdown verlustfrei.
 */
export const NoteImage = Image.extend({
  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (el: HTMLElement) =>
          parseImageSrc(el.getAttribute("src") ?? "").url,
      },
      alt: { default: null },
      title: { default: null },
      width: {
        default: null,
        parseHTML: (el: HTMLElement) =>
          parseImageSrc(el.getAttribute("src") ?? "").width,
        renderHTML: () => ({}),
      },
      align: {
        default: "left",
        parseHTML: (el: HTMLElement) =>
          parseImageSrc(el.getAttribute("src") ?? "").align,
        renderHTML: () => ({}),
      },
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "img",
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        style: imageStyle(node.attrs.width, node.attrs.align),
        draggable: "true",
      }),
    ];
  },

  addStorage() {
    return {
      // Wird von tiptap-markdown statt dessen Standard-Serializer benutzt.
      markdown: {
        serialize(state: MarkdownSerializerState, node: ProseMirrorNode) {
          const src = buildImageSrc(
            node.attrs.src ?? "",
            node.attrs.width ?? null,
            (node.attrs.align ?? "left") as ImageAlign
          ).replace(
            /[()\s]/g,
            (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
          );
          state.write(`![${state.esc(node.attrs.alt ?? "")}](${src})`);
        },
        parse: {},
      },
    };
  },
}).configure({ inline: true, allowBase64: false });
