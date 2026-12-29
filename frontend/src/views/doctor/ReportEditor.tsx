import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  Heading3,
  Heading4,
  Italic,
  List,
  ListOrdered,
  Redo2,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { isHtmlReport, plainTextToReportHtml, sanitizeReportHtml } from "../../lib/reportFormat";

export interface ReportEditorHandle {
  focus: () => void;
  insertTemplateContent: (templateContent: string) => void;
  hasNonEmptySelection: () => boolean;
  insertDictationText: (spokenText: string) => void;
}

interface ReportEditorProps {
  id?: string;
  value: string;
  onChange: (html: string) => void;
  readOnly?: boolean;
  listening?: boolean;
  placeholder?: string;
  minHeightClass?: string;
  onSubmitShortcut?: () => void;
}

function ToolbarButton({
  active = false,
  disabled = false,
  onClick,
  title,
  label,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  title: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => {
        // Keep editor focus & selection intact when clicking toolbar actions.
        e.preventDefault();
      }}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      aria-label={label}
      title={title}
      className={`inline-flex h-7 min-w-7 items-center justify-center rounded px-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
        active
          ? "bg-sky-600/25 text-sky-300 ring-1 ring-sky-500/50"
          : "text-slate-300 hover:bg-slate-800 hover:text-white disabled:hover:bg-transparent"
      }`}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" aria-hidden />;
}

export const ReportEditor = forwardRef<ReportEditorHandle, ReportEditorProps>(function ReportEditor(
  {
    id = "report-editor",
    value,
    onChange,
    readOnly = false,
    listening = false,
    placeholder = "Findings and impression",
    minHeightClass = "min-h-[14rem]",
    onSubmitShortcut,
  },
  ref,
) {
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmitShortcut);
  useEffect(() => {
    onChangeRef.current = onChange;
    onSubmitRef.current = onSubmitShortcut;
  });

  const lastEmittedRef = useRef<string>(value);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [3, 4] },
        blockquote: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        strike: false,
        link: false,
      }),
    ],
    content: value,
    editable: !readOnly,
    editorProps: {
      attributes: {
        id,
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Report",
        spellcheck: "true",
        class: "report-prose report-prose--dark min-h-full w-full min-w-0 outline-none",
      },
      handleKeyDown: (_view, event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          onSubmitRef.current?.();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.isEmpty ? "" : sanitizeReportHtml(ed.getHTML());
      lastEmittedRef.current = html;
      onChangeRef.current(html);
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly);
  }, [editor, readOnly]);

  // Sync external value changes (e.g. switching template selection in TemplatesManager or resetting form).
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    const currentHtml = editor.isEmpty ? "" : sanitizeReportHtml(editor.getHTML());
    if (value === currentHtml) {
      lastEmittedRef.current = value;
      return;
    }
    lastEmittedRef.current = value;
    editor.commands.setContent(value || "", { emitUpdate: false });
  }, [editor, value]);

  const toolbarState = useEditorState({
    editor,
    selector: (ctx: { editor: Editor | null }) => {
      const ed = ctx.editor;
      if (!ed) {
        return {
          empty: true,
          bold: false,
          italic: false,
          underline: false,
          h3: false,
          h4: false,
          bulletList: false,
          orderedList: false,
          canUndo: false,
          canRedo: false,
        };
      }
      return {
        empty: ed.isEmpty,
        bold: ed.isActive("bold"),
        italic: ed.isActive("italic"),
        underline: ed.isActive("underline"),
        h3: ed.isActive("heading", { level: 3 }),
        h4: ed.isActive("heading", { level: 4 }),
        bulletList: ed.isActive("bulletList"),
        orderedList: ed.isActive("orderedList"),
        canUndo: ed.can().undo(),
        canRedo: ed.can().redo(),
      };
    },
  });

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        editor?.commands.focus();
      },
      hasNonEmptySelection: () => {
        if (!editor) return false;
        const { from, to } = editor.state.selection;
        if (to <= from) return false;
        return editor.state.doc.textBetween(from, to, "\n").trim() !== "";
      },
      insertTemplateContent: (templateContent: string) => {
        if (!editor || readOnly) return;
        const html = isHtmlReport(templateContent)
          ? sanitizeReportHtml(templateContent)
          : plainTextToReportHtml(templateContent);
        if (!html) return;
        if (editor.isEmpty) {
          editor.chain().focus("end").setContent(html, { emitUpdate: true }).run();
        } else {
          editor.chain().focus().insertContent(html).run();
        }
      },
      insertDictationText: (spokenText: string) => {
        if (!editor || readOnly) return;
        const normalized = spokenText
          .replace(/\s*\b(?:new paragraph)\b[,.]?\s*/gi, "\n\n")
          .replace(/\s*\b(?:new line|next line)\b[,.]?\s*/gi, "\n")
          .replace(/\s*\b(?:period|full stop)\b\s*/gi, ". ")
          .replace(/\s*\bcomma\b\s*/gi, ", ")
          .replace(/[ \t]+$/g, "")
          .replace(/^[ \t]+/g, "");
        if (!normalized.trim()) return;

        const { from } = editor.state.selection;
        const prevChar = from > 1 ? editor.state.doc.textBetween(Math.max(0, from - 2), from, "\n") : "";
        const atSentenceStart = editor.isEmpty || prevChar === "" || /[.!?:\n]$/.test(prevChar.trimEnd());
        let chunk = normalized;
        if (atSentenceStart || /^\n/.test(chunk)) {
          chunk = chunk.replace(/^(\n*)(\S)/, (_m, nl: string, ch: string) => nl + ch.toUpperCase());
        }
        const needsLeadingSpace = prevChar !== "" && !/[\s\n]$/.test(prevChar) && !/^[\n.,]/.test(chunk);
        const finalText = (needsLeadingSpace ? " " : "") + chunk;
        const content = finalText.includes("\n")
          ? finalText
              .split("\n\n")
              .map((p) => `<p>${p.split("\n").map((l) => l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")).join("<br>")}</p>`)
              .join("")
          : { type: "text", text: finalText };

        // Do not yank focus out of another text input (e.g. Radiologist or Template title) while dictating.
        const active = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
        const typingElsewhere = Boolean(
          active &&
          active !== editor.view.dom &&
          !editor.view.dom.contains(active) &&
          (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable),
        );
        const chain = editor.chain();
        if (!typingElsewhere) chain.focus();
        chain.insertContent(content).run();
      },
    }),
    [editor, readOnly],
  );

  const isEmpty = toolbarState?.empty ?? value.trim() === "";

  return (
    <div
      className={`${minHeightClass} flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border bg-slate-900 transition-colors ${
        listening
          ? "border-red-500/50 focus-within:border-red-500 focus-within:ring-2 focus-within:ring-red-500/30"
          : "border-slate-800 focus-within:border-sky-500 focus-within:ring-2 focus-within:ring-sky-500/30"
      } ${readOnly ? "opacity-85" : ""}`}
    >
      {!readOnly && (
        <div
          role="toolbar"
          aria-label="Report formatting"
          className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-slate-800 bg-slate-950/60 px-2 py-1"
        >
          <ToolbarButton
            active={toolbarState?.bold}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            title="Bold (Ctrl+B)"
            label="Bold"
          >
            <Bold size={14} />
          </ToolbarButton>
          <ToolbarButton
            active={toolbarState?.italic}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            title="Italic (Ctrl+I)"
            label="Italic"
          >
            <Italic size={14} />
          </ToolbarButton>
          <ToolbarButton
            active={toolbarState?.underline}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleUnderline().run()}
            title="Underline (Ctrl+U)"
            label="Underline"
          >
            <UnderlineIcon size={14} />
          </ToolbarButton>

          <Divider />

          <ToolbarButton
            active={toolbarState?.h3}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            title="Section heading (e.g. FINDINGS)"
            label="Heading"
          >
            <Heading3 size={14} />
          </ToolbarButton>
          <ToolbarButton
            active={toolbarState?.h4}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 4 }).run()}
            title="Subheading"
            label="Subheading"
          >
            <Heading4 size={14} />
          </ToolbarButton>

          <Divider />

          <ToolbarButton
            active={toolbarState?.bulletList}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            title="Bullet list"
            label="Bullet list"
          >
            <List size={14} />
          </ToolbarButton>
          <ToolbarButton
            active={toolbarState?.orderedList}
            disabled={!editor}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            title="Numbered list"
            label="Numbered list"
          >
            <ListOrdered size={14} />
          </ToolbarButton>

          <Divider />

          <ToolbarButton
            disabled={!editor || !toolbarState?.canUndo}
            onClick={() => editor?.chain().focus().undo().run()}
            title="Undo (Ctrl+Z)"
            label="Undo"
          >
            <Undo2 size={14} />
          </ToolbarButton>
          <ToolbarButton
            disabled={!editor || !toolbarState?.canRedo}
            onClick={() => editor?.chain().focus().redo().run()}
            title="Redo (Ctrl+Y)"
            label="Redo"
          >
            <Redo2 size={14} />
          </ToolbarButton>
        </div>
      )}

      <div
        onClick={() => {
          if (!readOnly) editor?.commands.focus();
        }}
        className="relative min-h-0 min-w-0 flex-1 cursor-text overflow-x-hidden overflow-y-auto p-3 text-[15px] leading-relaxed text-slate-200"
      >
        {isEmpty && !readOnly && (
          <span className="pointer-events-none absolute top-3 start-3 text-[15px] text-slate-600 select-none">
            {placeholder}
          </span>
        )}
        <EditorContent editor={editor} className="min-h-full min-w-0 w-full" />
      </div>
    </div>
  );
});
