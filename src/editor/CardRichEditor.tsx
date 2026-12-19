import React, { useCallback, useEffect, useRef } from "react";
import { BubbleMenu, EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Bold, CheckSquare, Code, Highlighter } from "lucide-react";
import type { BranchSide } from "../domain/branchLayout.js";
import { formatModKbd, useWarmTooltip } from "../hooks/useWarmTooltip.js";
import { useI18n } from "../hooks/useLocale.js";
import { isSafeUrl } from "../../shared/sanitize.js";
import { isImeComposing } from "../utils/ime.js";
import { sanitizeHtmlInBrowser } from "./sanitizeDom.js";
import { clearEditDraft, persistEditDraft } from "./editDraftStorage.js";
import { InlineTagHighlight } from "./inlineTagExtension.js";

export interface CardRichEditorProps {
  nodeId?: string;
  initialHtml: string;
  commitRef?: React.MutableRefObject<(() => void) | null>;
  tabBranchRef?: React.MutableRefObject<((side?: BranchSide) => void) | null>;
  onCommit: (html: string) => void;
  onCancel: () => void;
  onTabBranch: (html: string, side?: BranchSide) => void;
}

export const CardRichEditor: React.FC<CardRichEditorProps> = ({
  nodeId,
  initialHtml,
  commitRef,
  tabBranchRef,
  onCommit,
  onCancel,
  onTabBranch,
}) => {
  const committedRef = useRef(false);
  const draftTimerRef = useRef<number | null>(null);
  const initialCleanRef = useRef(sanitizeHtmlInBrowser(initialHtml || ""));
  const editorRef = useRef<Editor | null>(null);
  const nodeIdRef = useRef(nodeId);
  nodeIdRef.current = nodeId;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const onTabBranchRef = useRef(onTabBranch);
  onTabBranchRef.current = onTabBranch;

  const cancelDraftTimer = useCallback(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }, []);

  const finishEdit = useCallback(() => {
    cancelDraftTimer();
    clearEditDraft(nodeIdRef.current);
  }, [cancelDraftTimer]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        codeBlock: false,
        horizontalRule: false,
      }),
      Highlight,
      Link.configure({
        autolink: true,
        openOnClick: false,
        linkOnPaste: true,
        isAllowedUri: (url) => isSafeUrl(url),
        shouldAutoLink: (url) => isSafeUrl(url),
      }),
      TaskList,
      TaskItem.configure({
        nested: false,
      }),
      InlineTagHighlight,
    ],
    content: sanitizeHtmlInBrowser(initialHtml || ""),
    autofocus: "end",
    editorProps: {
      handleKeyDown: (_view, event) => {
        if (isImeComposing(event)) {
          return false;
        }
        const ed = editorRef.current;
        const isTabKey = event.key === "Tab" || event.code === "Tab";
        if (isTabKey && !event.ctrlKey && !event.metaKey && !event.altKey && ed) {
          const inList = ed.isActive("taskItem") || ed.isActive("listItem");
          if (!inList) {
            event.preventDefault();
            event.stopPropagation();
            if (!committedRef.current) {
              committedRef.current = true;
              finishEdit();
              onTabBranchRef.current(
                sanitizeHtmlInBrowser(ed.getHTML()),
                event.shiftKey ? "left" : undefined
              );
            }
            return true;
          }
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!committedRef.current) {
            committedRef.current = true;
            finishEdit();
            onCancelRef.current();
          }
          return true;
        }
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          if (!committedRef.current && ed) {
            committedRef.current = true;
            finishEdit();
            onCommitRef.current(sanitizeHtmlInBrowser(ed.getHTML()));
          }
          return true;
        }
        if (
          event.key === "Enter" &&
          event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          ed
        ) {
          event.preventDefault();
          event.stopPropagation();
          const inList = ed.isActive("taskItem") || ed.isActive("listItem");
          if (inList) {
            ed.commands.setHardBreak();
          } else {
            ed.commands.first(({ commands }) => [
              () => commands.newlineInCode(),
              () => commands.createParagraphNear(),
              () => commands.liftEmptyBlock(),
              () => commands.splitBlock(),
            ]);
          }
          return true;
        }
        if (event.key === "Enter" && !event.shiftKey && ed) {
          const inList = ed.isActive("taskItem") || ed.isActive("listItem");
          if (!inList) {
            event.preventDefault();
            event.stopPropagation();
            if (!committedRef.current) {
              committedRef.current = true;
              finishEdit();
              onCommitRef.current(sanitizeHtmlInBrowser(ed.getHTML()));
            }
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (committedRef.current) return;
      cancelDraftTimer();
      draftTimerRef.current = window.setTimeout(() => {
        draftTimerRef.current = null;
        if (committedRef.current) return;
        const clean = sanitizeHtmlInBrowser(ed.getHTML());
        if (clean !== initialCleanRef.current) persistEditDraft(clean);
      }, 350);
    },
    onBlur: ({ editor: ed, event }) => {
      const nextTarget = (event as FocusEvent | null)?.relatedTarget as HTMLElement | null;
      if (nextTarget && nextTarget.closest(".df-bubble-menu")) {
        return;
      }
      if (!committedRef.current) {
        committedRef.current = true;
        finishEdit();
        onCommitRef.current(sanitizeHtmlInBrowser(ed.getHTML()));
      }
    },
  });

  editorRef.current = editor;

  useEffect(() => {
    const flushNow = () => {
      if (committedRef.current || !editorRef.current) return;
      const clean = sanitizeHtmlInBrowser(editorRef.current.getHTML());
      if (clean !== initialCleanRef.current) persistEditDraft(clean);
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      cancelDraftTimer();
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [cancelDraftTimer]);

  useEffect(() => {
    if (editor) {
      editor.commands.focus("end");
    }
  }, [editor]);

  useEffect(() => {
    if (!commitRef) return;
    const fn = () => {
      if (!committedRef.current && editorRef.current) {
        committedRef.current = true;
        finishEdit();
        onCommitRef.current(sanitizeHtmlInBrowser(editorRef.current.getHTML()));
      }
    };
    commitRef.current = fn;
    return () => {
      if (commitRef.current === fn) commitRef.current = null;
    };
  }, [commitRef, finishEdit]);

  useEffect(() => {
    if (!tabBranchRef) return;
    const fn = (side?: BranchSide) => {
      if (!committedRef.current && editorRef.current) {
        committedRef.current = true;
        finishEdit();
        onTabBranchRef.current(sanitizeHtmlInBrowser(editorRef.current.getHTML()), side);
      }
    };
    tabBranchRef.current = fn;
    return () => {
      if (tabBranchRef.current === fn) tabBranchRef.current = null;
    };
  }, [finishEdit, tabBranchRef]);

  const { t } = useI18n();
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const bubbleTip = useWarmTooltip(bubbleRef);
  const boldTip = bubbleTip.bindTip(t("editor.bold"), formatModKbd("B"));
  const hiTip = bubbleTip.bindTip(t("editor.highlight"));
  const codeTip = bubbleTip.bindTip(t("editor.inlineCode"));
  const taskTip = bubbleTip.bindTip(t("editor.taskList"));

  return (
    <div
      className="df-prose"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {editor && (
        <BubbleMenu
          editor={editor}
          tippyOptions={{
            duration: 110,
            placement: "top",
            appendTo: () => (document.querySelector(".df-app") as HTMLElement | null) ?? document.body,
          }}
        >
          <div ref={bubbleRef} className="df-bubble-menu" onMouseLeave={bubbleTip.handleLeave}>
            <button
              type="button"
              className={`df-bubble-btn${editor.isActive("bold") ? " active" : ""}`}
              aria-pressed={editor.isActive("bold")}
              {...boldTip}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <Bold size={12.5} strokeWidth={2.2} />
            </button>
            <button
              type="button"
              className={`df-bubble-btn${editor.isActive("highlight") ? " active" : ""}`}
              aria-pressed={editor.isActive("highlight")}
              {...hiTip}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().toggleHighlight().run()}
            >
              <Highlighter size={12.5} strokeWidth={2} />
            </button>
            <button
              type="button"
              className={`df-bubble-btn${editor.isActive("code") ? " active" : ""}`}
              aria-pressed={editor.isActive("code")}
              {...codeTip}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              <Code size={12.5} strokeWidth={2} />
            </button>
            <button
              type="button"
              className={`df-bubble-btn${editor.isActive("taskList") ? " active" : ""}`}
              aria-pressed={editor.isActive("taskList")}
              {...taskTip}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => editor.chain().focus().toggleTaskList().run()}
            >
              <CheckSquare size={12.5} strokeWidth={2} />
            </button>
            {bubbleTip.tip && (
              <div
                className="df-nab-tip df-tip-above"
                role="tooltip"
                style={{ left: `${bubbleTip.tip.cx}px` }}
              >
                <span>{bubbleTip.tip.label}</span>
                {bubbleTip.tip.kbd && <kbd className="df-nab-kbd">{bubbleTip.tip.kbd}</kbd>}
              </div>
            )}
          </div>
        </BubbleMenu>
      )}
      <EditorContent editor={editor} />
    </div>
  );
};

export default CardRichEditor;
