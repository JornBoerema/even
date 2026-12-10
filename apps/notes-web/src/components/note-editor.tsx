import { apiFetch } from "@/lib/api";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@even/ui/components/button";
import { Alert, AlertDescription } from "@even/ui/components/alert";
import type { TodoList } from "@even/todo-core/workspace";
import { useI18n } from "@/i18n";
import { downloadMarkdown } from "@/lib/download";
import { Bold, Code, CodeBlock, Check, Divider, Grip, Heading1, Heading2, Heading3, Italic, Link, ListBullets, ListChecks, ListNumbers, Plus, Quote, Strike, Text, Unlink } from "@/components/icons";

const mod = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
const blockIds = ["paragraph", "h1", "h2", "h3", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "horizontalRule"] as const;
function formatBlock(editor: Editor, id: string) {
  const chain = editor.chain().focus().clearNodes();
  if (id === "h1" || id === "h2" || id === "h3") chain.setHeading({ level: Number(id[1]) as 1 | 2 | 3 }).run();
  else if (id === "bulletList") chain.toggleBulletList().run();
  else if (id === "orderedList") chain.toggleOrderedList().run();
  else if (id === "taskList") chain.toggleTaskList().run();
  else if (id === "blockquote") chain.setBlockquote().run();
  else if (id === "codeBlock") chain.setCodeBlock().run();
  else if (id === "horizontalRule") chain.setHorizontalRule().run();
  else chain.setParagraph().run();
}
type BlockId = (typeof blockIds)[number];
/** What each block looks like in the "/" menu: its icon, and what to type for it without the menu. */
const blockMeta: Record<BlockId, { icon: typeof Text; hint: string; words: string }> = {
  paragraph: { icon: Text, hint: "", words: "text tekst paragraph alinea" },
  h1: { icon: Heading1, hint: "#", words: "h1 heading kop titel title" },
  h2: { icon: Heading2, hint: "##", words: "h2 heading kop" },
  h3: { icon: Heading3, hint: "###", words: "h3 heading kop" },
  bulletList: { icon: ListBullets, hint: "-", words: "bullet list lijst opsomming ul" },
  orderedList: { icon: ListNumbers, hint: "1.", words: "numbered ordered list lijst genummerd ol" },
  taskList: { icon: ListChecks, hint: "[]", words: "todo task check checklist taak" },
  blockquote: { icon: Quote, hint: ">", words: "quote citaat" },
  codeBlock: { icon: CodeBlock, hint: "```", words: "code" },
  horizontalRule: { icon: Divider, hint: "---", words: "divider line lijn hr scheiding" },
};
function matchBlocks(labels: Record<BlockId, string>, query: string) {
  const q = query.trim().toLowerCase();
  return blockIds.filter((id) => !q || labels[id].toLowerCase().includes(q) || blockMeta[id].words.includes(q));
}
type Slash = { from: number; to: number; query: string; index: number; top: number; left: number; above: boolean };
function getSlash(editor: Editor, labels: Record<BlockId, string>): Slash | null {
  const { $from, empty } = editor.state.selection;
  const match = empty && editor.isEditable && $from.parent.type.name === "paragraph" && /^\/([^\n]*)$/.exec($from.parent.textContent);
  if (!match) return null;
  // Someone typing a path or a date, not looking for a block.
  if (match[1].length > 4 && !matchBlocks(labels, match[1]).length) return null;
  const box = editor.view.dom.closest(".note-editor")?.getBoundingClientRect();
  const caret = editor.view.coordsAtPos($from.start());
  const above = caret.bottom + 340 > window.innerHeight && caret.top > 340;
  return { from: $from.start(), to: $from.end(), query: match[1], index: 0, top: (above ? caret.top - 6 : caret.bottom + 6) - (box?.top ?? 0), left: caret.left - (box?.left ?? 0), above };
}
// Kept the same from render to render: the menu re-registers itself whenever these change.
const bubbleOptions = { placement: "top", offset: 8 } as const;
const showBubble: NonNullable<React.ComponentProps<typeof BubbleMenu>["shouldShow"]> = ({ editor, state, from, to, element }) => {
  if (element.contains(document.activeElement)) return true;
  if (!editor.isEditable || !editor.isFocused || state.selection.empty || state.selection instanceof NodeSelection) return false;
  return !editor.isActive("codeBlock") && !!state.doc.textBetween(from, to).trim();
};
/** Tells the editor a drag of `pos`'s block began (or, with null, ended): dropping it in the text then moves it. */
function setDragging(editor: Editor, pos: number | null) {
  const { view } = editor;
  view.dragging = pos === null ? null : { slice: NodeSelection.create(view.state.doc, pos).content(), move: true };
}
/** The block a pointer is next to: a top-level block, or one item of a list. */
type Hover = { pos: number; top: number; left: number };
function blockAt(editor: Editor, y: number): Hover | null {
  const root = editor.view.dom;
  const pick = (parent: Element) => Array.from(parent.children).find((child) => {
    const box = child.getBoundingClientRect();
    return y >= box.top - 3 && y <= box.bottom + 3;
  }) as HTMLElement | undefined;
  let element = pick(root);
  if (!element) return null;
  if (element.tagName === "UL" || element.tagName === "OL") element = pick(element) ?? element;
  let pos: number;
  try {
    const inside = editor.state.doc.resolve(editor.view.posAtDOM(element, 0));
    pos = inside.depth ? inside.before() : inside.pos;
  } catch { return null; }
  if (!editor.state.doc.nodeAt(pos)) return null;
  const wrap = root.closest(".note-editor")!.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const line = parseFloat(style.lineHeight) || 24;
  return {
    pos,
    top: box.top - wrap.top + parseFloat(style.paddingTop) + (element.tagName === "HR" ? box.height / 2 - 12 : (line - 24) / 2),
    left: box.left - wrap.left - (element.tagName === "LI" && !element.dataset.checked ? 20 : 0),
  };
}
export default function NoteEditor({ list, identity, endpoint, saveRef, downloadRef, focusRef, onExitUp }: {
  list: TodoList; identity: string; endpoint: string; saveRef: RefObject<(() => Promise<boolean>) | null>; downloadRef: RefObject<(() => void) | null>;
  /** Puts the cursor at the start of the text (from the title, with Enter or ↓). */
  focusRef?: RefObject<(() => void) | null>;
  /** ↑ on the first line: back to the title. */
  onExitUp?: () => void;
}) {
  const client = useQueryClient();
  const { t: { workspace: { note: t } } } = useI18n();
  // The editor and its callbacks are created once; read texts through a ref.
  const texts = useRef(t);
  useEffect(() => {
    texts.current = t;
  }, [t]);
  const canEdit = list.role !== "viewer";
  const storageKey = `even-doen:note-draft:${identity}:${list.id}`;
  const draft = useRef({ markdown: list.note?.markdown ?? "", saved: list.note?.markdown ?? "", version: list.note?.version ?? 0 });
  const inFlight = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const blocked = useRef(false);
  const [slash, setSlash] = useState<Slash | null>(null);
  const slashRef = useRef<Slash | null>(null);
  const slashKey = useRef<(event: KeyboardEvent) => boolean>(() => false);
  const changed = useRef<(editor: Editor) => void>(() => {});
  const exitUp = useRef(onExitUp);
  useEffect(() => {
    exitUp.current = onExitUp;
  }, [onExitUp]);
  const [hover, setHover] = useState<Hover | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const persist = useCallback(() => {
    try {
      if (draft.current.markdown === draft.current.saved) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify({ markdown: draft.current.markdown, version: draft.current.version }));
    } catch { /* Saving to the server still works if browser storage is unavailable. */ }
  }, [storageKey]);
  const save = useCallback(async (): Promise<boolean> => {
    if (inFlight.current) return inFlight.current;
    if (blocked.current) return false;
    if (draft.current.markdown === draft.current.saved) return true;
    if (!canEdit) return false;
    const work = async () => {
      try {
        while (draft.current.markdown !== draft.current.saved) {
          if (!navigator.onLine) throw new Error(texts.current.offline);
          const { markdown, version } = draft.current;
          if (markdown.length > 100000) throw new Error(texts.current.tooLong);
          if (mounted.current) { setError(""); }
          const body = JSON.stringify({ type: "update-note", id: list.id, markdown, version });
          const response = await apiFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: new TextEncoder().encode(body).length < 50000 });
          if (!response.ok) {
            if (response.status === 409) { blocked.current = true; if (mounted.current) setConflict(true); }
            const result = await response.json().catch(() => ({}));
            throw new Error(result.error ?? texts.current.saveFailedDraft);
          }
          draft.current.saved = markdown;
          draft.current.version = version + 1;
          persist();
        }
        void client.invalidateQueries({ queryKey: [endpoint.startsWith("/api/shared/") ? "shared-workspace" : "workspace"] });
        return true;
      } catch (cause) {
        persist();
        if (mounted.current) { setError(cause instanceof Error ? cause.message : texts.current.saveFailed); }
        return false;
      }
    };
    inFlight.current = work();
    try { return await inFlight.current; } finally { inFlight.current = null; }
  }, [canEdit, client, endpoint, list.id, persist]);
  const editor = useEditor({
    // The placeholder is asked for while typing, never during render; it reads the texts of the language of that moment.
    /* eslint-disable react-hooks/refs */
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    extensions: [StarterKit.configure({ underline: false, dropcursor: { color: "var(--primary)", width: 2 }, link: { openOnClick: false, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } } }), Markdown, TaskList, TaskItem.configure({ nested: true }), Placeholder.configure({ placeholder: ({ node }) => node.type.name === "heading" ? texts.current.blocks[`h${node.attrs.level as 1 | 2 | 3}`] : texts.current.placeholder })],
    /* eslint-enable react-hooks/refs */
    content: list.note?.markdown ?? "", contentType: "markdown", editable: canEdit,
    editorProps: {
      attributes: { class: "note-prose", role: "textbox", "aria-label": t.contentLabel, "aria-multiline": "true" },
      handleKeyDown: (view, event) => {
        if (slashKey.current(event)) return true;
        // ↑ on the very first line leaves the text for the title above it.
        const { $from, empty } = view.state.selection;
        if (event.key === "ArrowUp" && empty && !event.shiftKey && exitUp.current && view.endOfTextblock("up")
          && Array.from({ length: $from.depth }, (_, depth) => $from.index(depth)).every((index) => index === 0)) {
          exitUp.current();
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const text = event.clipboardData?.getData("text/plain");
        if (!event.clipboardData?.getData("text/html") && text && /(^#{1,6} |^[-*] |^\d+\. |\*\*|```|\[[^\]]+\]\(https?:)/m.test(text)) {
          editor?.commands.insertContent(text, { contentType: "markdown" });
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) => changed.current(current),
    onSelectionUpdate: ({ editor: current }) => {
      const next = getSlash(current, texts.current.blocks);
      slashRef.current = next; setSlash(next);
      setLinking(null);
    },
  });
  useEffect(() => {
    changed.current = (current) => {
      draft.current.markdown = current.getMarkdown(); persist();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), 600);
      const next = getSlash(current, texts.current.blocks);
      slashRef.current = next; setSlash(next);
      setHover(null);
    };
    slashKey.current = (event) => {
      const current = slashRef.current;
      if (!current || !editor) return false;
      const options = matchBlocks(texts.current.blocks, current.query);
      if (event.key === "Escape") { slashRef.current = null; setSlash(null); return true; }
      if (["ArrowUp", "ArrowDown"].includes(event.key) && options.length) {
        const next = { ...current, index: (current.index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length };
        slashRef.current = next; setSlash(next); return true;
      }
      if (event.key === "Enter" && options.length) {
        editor.commands.deleteRange({ from: current.from, to: current.to });
        formatBlock(editor, options[current.index % options.length]);
        slashRef.current = null; setSlash(null); return true;
      }
      return false;
    };
  }, [editor, persist, save]);
  const restored = useRef(false);
  useEffect(() => {
    if (!editor || restored.current) return;
    restored.current = true;
    if (!canEdit) return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const cached = JSON.parse(saved);
        if (typeof cached.markdown === "string" && cached.markdown.length <= 100000 && cached.markdown !== draft.current.saved) {
          draft.current.markdown = cached.markdown;
          editor.commands.setContent(cached.markdown, { contentType: "markdown", emitUpdate: false });
          // Restore status from external browser storage once the editor is ready.
          // eslint-disable-next-line react-hooks/set-state-in-effect
          if (cached.version !== draft.current.version) { blocked.current = true; setConflict(true); setError(texts.current.localConflict); }
          else void save();
        }
      }
    } catch { /* Ignore unusable browser drafts. */ }
  }, [canEdit, editor, save, storageKey]);
  useEffect(() => {
    editor?.setEditable(canEdit, false);
    const incoming = list.note;
    if (!editor || !incoming || incoming.version <= draft.current.version || inFlight.current) return;
    if (draft.current.markdown !== draft.current.saved) {
      blocked.current = true; setConflict(true); setError(texts.current.remoteChanged);
    } else {
      draft.current = { markdown: incoming.markdown, saved: incoming.markdown, version: incoming.version };
      editor.commands.setContent(incoming.markdown, { contentType: "markdown", emitUpdate: false });
    }
  }, [canEdit, editor, list.note]);
  useEffect(() => {
    mounted.current = true;
    saveRef.current = save;
    const unload = (event: BeforeUnloadEvent) => { if (draft.current.markdown !== draft.current.saved) { event.preventDefault(); event.returnValue = ""; } };
    const retry = () => { void save(); };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("online", retry);
    return () => {
      mounted.current = false; saveRef.current = null;
      window.removeEventListener("beforeunload", unload); window.removeEventListener("online", retry);
      if (timer.current) clearTimeout(timer.current);
      void save();
    };
  }, [save, saveRef]);
  async function resolveConflict(keepLocal: boolean) {
    try {
      const response = await apiFetch(endpoint, { cache: "no-store" });
      if (!response.ok) throw new Error(t.fetchLatestFailed);
      const workspace = await response.json();
      const latest = workspace.lists.find((item: TodoList) => item.id === list.id) as TodoList | undefined;
      if (!latest?.note || latest.role === "viewer") throw new Error(t.noEditRights);
      draft.current.version = latest.note.version;
      draft.current.saved = latest.note.markdown;
      if (!keepLocal) { draft.current.markdown = latest.note.markdown; editor?.commands.setContent(latest.note.markdown, { contentType: "markdown", emitUpdate: false }); }
      blocked.current = false; setConflict(false); setError(""); persist();
      if (keepLocal) await save();
    } catch (cause) { setError(cause instanceof Error ? cause.message : t.tryAgain); }
  }
  const download = useCallback(() => downloadMarkdown(list.name, draft.current.markdown, texts.current.defaultFileName), [list.name]);
  useEffect(() => {
    downloadRef.current = download;
    return () => { downloadRef.current = null; };
  }, [download, downloadRef]);
  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = () => { editor?.commands.focus("start"); };
    return () => { focusRef.current = null; };
  }, [editor, focusRef]);
  /** "+" beside a block: a new line under it, with the block menu open. A list gets a new item. */
  function addBelow(pos: number) {
    if (!editor) return;
    const node = editor.state.doc.nodeAt(pos);
    if (!node) return;
    const end = pos + node.nodeSize;
    const item = node.type.name === "listItem" || node.type.name === "taskItem";
    const { schema } = editor.state;
    const tr = editor.state.tr.insert(end, item ? node.type.createAndFill()! : schema.nodes.paragraph.create(null, schema.text("/")));
    // Inside the new line: after its "/", or at the start of the new item's text.
    tr.setSelection(TextSelection.create(tr.doc, end + 2));
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
    setHover(null);
  }
  /** The grip beside a block: click selects the block, dragging moves it. */
  function selectBlock(pos: number) {
    if (!editor) return;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
    editor.view.focus();
  }
  function startDrag(event: React.DragEvent, pos: number) {
    if (!editor) return;
    const { view } = editor;
    const selection = NodeSelection.create(view.state.doc, pos);
    view.dispatch(view.state.tr.setSelection(selection));
    const element = view.nodeDOM(pos);
    if (element instanceof HTMLElement) event.dataTransfer.setDragImage(element, 0, 0);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", selection.node.textContent);
    setDragging(editor, pos);
  }
  function applyLink() {
    if (!editor || linking === null) return;
    const href = linking.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (href) chain.setLink({ href: /^[a-z][a-z0-9+.-]*:|^[/#]/i.test(href) ? href : `https://${href}` }).run();
    else chain.unsetLink().run();
    setLinking(null);
  }
  const marks = [
    { id: "bold", label: t.marks.bold, keys: `${mod}B`, icon: Bold, run: () => editor?.chain().focus().toggleBold().run() },
    { id: "italic", label: t.marks.italic, keys: `${mod}I`, icon: Italic, run: () => editor?.chain().focus().toggleItalic().run() },
    { id: "strike", label: t.marks.strike, keys: `${mod}⇧S`, icon: Strike, run: () => editor?.chain().focus().toggleStrike().run() },
    { id: "code", label: t.marks.code, keys: `${mod}E`, icon: Code, run: () => editor?.chain().focus().toggleCode().run() },
  ];
  const slashOptions = matchBlocks(t.blocks, slash?.query ?? "");
  const pickBlock = (id: BlockId) => {
    if (!editor || !slash) return;
    editor.commands.deleteRange({ from: slash.from, to: slash.to }); formatBlock(editor, id); slashRef.current = null; setSlash(null);
  };
  return <div className="note-editor"
    onMouseMove={(event) => {
      if (!editor || !canEdit || event.buttons || (event.target as HTMLElement).closest(".note-handle")) return;
      const next = blockAt(editor, event.clientY);
      setHover((current) => current && next && current.pos === next.pos && current.top === next.top && current.left === next.left ? current : next);
    }}
    onMouseLeave={() => setHover(null)}>
    {error && <Alert variant="destructive"><AlertDescription>{error}<div className="flex flex-wrap gap-2 mt-2">{conflict ? <><Button variant="outline" size="sm" onClick={() => void resolveConflict(false)}>{t.useLatest}</Button><Button variant="outline" size="sm" onClick={() => void resolveConflict(true)}>{t.keepMine}</Button></> : <Button variant="outline" size="sm" onClick={() => void save()}>{t.retrySave}</Button>}<Button variant="outline" size="sm" onClick={download}>{t.downloadDraft}</Button></div></AlertDescription></Alert>}
    <EditorContent editor={editor} />
    {hover && canEdit && !slash && <div className="note-handle" style={{ top: hover.top, left: hover.left }}>
      <button type="button" aria-label={t.addBelow} title={t.addBelow} onMouseDown={(event) => event.preventDefault()} onClick={() => addBelow(hover.pos)}><Plus aria-hidden="true" /></button>
      <button type="button" className="note-grip" draggable aria-label={t.moveBlock} title={t.moveBlock}
        onClick={() => selectBlock(hover.pos)}
        onDragStart={(event) => startDrag(event, hover.pos)}
        onDragEnd={() => { if (editor) setDragging(editor, null); setHover(null); }}><Grip aria-hidden="true" /></button>
    </div>}
    {editor && canEdit && <BubbleMenu editor={editor} className="note-bubble" options={bubbleOptions} shouldShow={showBubble}>
      {linking === null ? <>
        {marks.map((mark) => <button type="button" key={mark.id} aria-label={mark.label} title={`${mark.label} (${mark.keys})`} aria-pressed={editor.isActive(mark.id)}
          onMouseDown={(event) => event.preventDefault()} onClick={mark.run}><mark.icon aria-hidden="true" /></button>)}
        <span className="note-bubble-rule" aria-hidden="true" />
        <button type="button" aria-label={t.marks.link} title={t.marks.link} aria-pressed={editor.isActive("link")}
          onMouseDown={(event) => event.preventDefault()} onClick={() => setLinking((editor.getAttributes("link").href as string | undefined) ?? "")}><Link aria-hidden="true" /></button>
      </> : <form className="note-link-form" onSubmit={(event) => { event.preventDefault(); applyLink(); }}>
        <input autoFocus value={linking} onChange={(event) => setLinking(event.target.value)} placeholder={t.marks.linkPlaceholder} aria-label={t.marks.link}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setLinking(null); editor.commands.focus(); } }} />
        <button type="submit" aria-label={t.marks.applyLink} title={t.marks.applyLink}><Check aria-hidden="true" /></button>
        {editor.isActive("link") && <button type="button" aria-label={t.marks.removeLink} title={t.marks.removeLink}
          onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); setLinking(null); }}><Unlink aria-hidden="true" /></button>}
      </form>}
    </BubbleMenu>}
    {slash && canEdit && <div className={slash.above ? "note-slash is-above" : "note-slash"} style={{ top: slash.top, left: slash.left }} role="listbox" aria-label={t.insertBlock}>
      {slashOptions.length ? slashOptions.map((id, index) => {
        const Icon = blockMeta[id].icon;
        return <button type="button" role="option" aria-selected={index === slash.index % slashOptions.length} key={id}
          ref={index === slash.index % slashOptions.length ? (node) => node?.scrollIntoView({ block: "nearest" }) : undefined}
          onMouseDown={(event) => event.preventDefault()} onClick={() => pickBlock(id)}>
          <span className="note-slash-icon"><Icon aria-hidden="true" /></span>
          <span className="flex-1 truncate">{t.blocks[id]}</span>
          {blockMeta[id].hint && <kbd>{blockMeta[id].hint}</kbd>}
        </button>;
      }) : <p>{t.noBlocks}</p>}
    </div>}
  </div>;
}
