import { Extension } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findInlineTagSpans } from "../../shared/cardMeta.js";

const inlineTagPluginKey = new PluginKey<DecorationSet>("deskflowInlineTagHighlight");

function buildInlineTagDecorations(doc: ProseMirrorNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "heading" || node.type.name === "codeBlock") {
      return false;
    }
    if (!node.isText || !node.text || !node.text.includes("#")) {
      return true;
    }
    if (node.marks.some((m) => m.type.name === "code" || m.type.name === "link")) {
      return false;
    }
    const spans = findInlineTagSpans(node.text);
    for (const span of spans) {
      decos.push(
        Decoration.inline(pos + span.start, pos + span.end, {
          class: "df-inline-tag is-editing",
        })
      );
    }
    return true;
  });
  return DecorationSet.create(doc, decos);
}

/**
 * Pure visual ProseMirror decoration plugin for live `#tag` highlighting during TipTap editing.
 * Never mutates the document schema or stored HTML and stays 100% Chinese IME-safe.
 */
export const InlineTagHighlight = Extension.create({
  name: "inlineTagHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: inlineTagPluginKey,
        state: {
          init: (_cfg, state) => buildInlineTagDecorations(state.doc),
          apply: (tr, prev) => (tr.docChanged ? buildInlineTagDecorations(tr.doc) : prev),
        },
        props: {
          decorations(state) {
            return inlineTagPluginKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
