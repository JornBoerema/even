import { useEffect, useRef } from "react";

/** Names a note has before anyone gave it one, in every language; shown as an empty title. */
const UNTITLED = ["Naamloos", "Untitled"];
const MAX = 80;

/**
 * A note's title: a line you type in, as in the text under it. It saves while you
 * type; Enter or ↓ goes on to the text. A note nobody named shows `untitled`, greyed.
 */
export function NoteTitle({ value, untitled, label, disabled, autoFocus, focusRef, onSave, onLeave }: {
  value: string;
  untitled: string;
  label: string;
  disabled: boolean;
  autoFocus?: boolean;
  /** Puts the cursor at the end of the title (from the text, with ↑). */
  focusRef?: React.RefObject<(() => void) | null>;
  onSave: (name: string) => Promise<boolean>;
  onLeave: () => void;
}) {
  const element = useRef<HTMLHeadingElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ value, untitled, onSave });
  useEffect(() => {
    latest.current = { value, untitled, onSave };
  });
  const shown = UNTITLED.includes(value) ? "" : value;
  // Another device renamed the note: follow it, unless this title is being typed in.
  useEffect(() => {
    const node = element.current;
    if (node && document.activeElement !== node && node.textContent !== shown) node.textContent = shown;
  }, [shown]);
  const flush = useRef(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const node = element.current;
    if (!node) return;
    const name = (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, MAX) || latest.current.untitled;
    if (name !== latest.current.value) void latest.current.onSave(name);
  });
  useEffect(() => {
    const save = flush.current;
    const node = element.current;
    if (autoFocus) node?.focus();
    if (focusRef) focusRef.current = () => {
      if (!node) return;
      node.focus();
      const selection = window.getSelection();
      selection?.selectAllChildren(node);
      selection?.collapseToEnd();
    };
    return () => {
      if (focusRef) focusRef.current = null;
      // Leaving the note with a title still waiting to be saved.
      if (timer.current) save();
    };
  }, [autoFocus, focusRef]);
  return (
    <h1
      ref={element}
      className="note-title"
      role="textbox"
      aria-label={label}
      aria-multiline={false}
      aria-readonly={disabled}
      data-placeholder={untitled}
      contentEditable={disabled ? false : "plaintext-only"}
      suppressContentEditableWarning
      spellCheck
      onInput={(event) => {
        const node = event.currentTarget;
        const text = node.textContent ?? "";
        // One line of at most 80 characters, also after pasting.
        if (text.length > MAX || /[\n\r]/.test(text) || (!text.trim() && node.childNodes.length)) {
          node.textContent = text.replace(/[\n\r]+/g, " ").slice(0, MAX).trimStart();
          const selection = window.getSelection();
          selection?.selectAllChildren(node);
          selection?.collapseToEnd();
        }
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => flush.current(), 700);
      }}
      onBlur={() => flush.current()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "ArrowDown") {
          event.preventDefault();
          onLeave();
        }
      }}
    />
  );
}
