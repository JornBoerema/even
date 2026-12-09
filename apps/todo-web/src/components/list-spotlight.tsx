import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@even/ui/components/dialog";
import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@even/ui/components/command";
import { ListTodo, Kanban } from "@/components/icons";
import type { TodoList } from "@even/todo-core/workspace";
import { useI18n } from "@/i18n";

/** Opens the spotlight from elsewhere: the search field at the top of the sidebar. */
const OPEN_SPOTLIGHT = "even:open-spotlight";
export const openSpotlight = () => window.dispatchEvent(new Event(OPEN_SPOTLIGHT));

const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
export function ListSpotlight({ lists, selectedId, onSelect }: {
  lists: TodoList[]; selectedId?: string; onSelect: (id: string) => void;
}) {
  const { t: { workspace: { spotlight: t }, board: { sidebar: { boards } } } } = useI18n();
  const [open, setOpen] = useState(false);
  const previousFocus = useRef<HTMLElement | null>(null);
  const navigating = useRef(false);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey || event.repeat || event.isComposing) return;
      // Do not interrupt editing or confirmation dialogs.
      if (!open && document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      if (!open) previousFocus.current = document.activeElement as HTMLElement;
      setOpen(!open);
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [open]);
  useEffect(() => {
    const show = () => {
      previousFocus.current = document.activeElement as HTMLElement;
      setOpen(true);
    };
    window.addEventListener(OPEN_SPOTLIGHT, show);
    return () => window.removeEventListener(OPEN_SPOTLIGHT, show);
  }, []);
  function choose(id: string) {
    navigating.current = true;
    setOpen(false);
    onSelect(id);
  }
  return <>
  <Dialog open={open} onOpenChange={(value) => {
    if (value) previousFocus.current = document.activeElement as HTMLElement;
    setOpen(value);
  }}>
    <DialogContent showCloseButton={false} className="list-spotlight" style={{ translate: "-50% 0" }} onCloseAutoFocus={(event) => {
      event.preventDefault();
      const previous = previousFocus.current;
      if (!navigating.current && previous?.isConnected && !previous.closest('[inert]')) previous.focus();
      else document.getElementById("tasks")?.focus({ preventScroll: true });
      navigating.current = false;
    }}>
      <DialogTitle className="sr-only">{t.title}</DialogTitle>
      <DialogDescription className="sr-only">{t.description}</DialogDescription>
      <Command loop filter={(_value, search, keywords) => normalize(search).trim().split(/\s+/).every((word) => normalize((keywords ?? []).join(" ")).includes(word)) ? 1 : 0}>
        <CommandInput aria-label={t.search} placeholder={t.placeholder} autoComplete="off" autoCorrect="off" spellCheck={false} />
        <CommandList aria-label={t.results}>
          <CommandEmpty>{t.empty}</CommandEmpty>
          {(["todo", "board"] as const).map((kind) => {
            const matches = lists.filter((list) => (list.kind ?? "todo") === kind);
            const Icon = kind === "board" ? Kanban : ListTodo;
            return matches.length > 0 && <CommandGroup key={kind} heading={kind === "board" ? boards : t.taskLists}>
              {matches.map((list) => <CommandItem key={list.id} value={list.id} keywords={[list.name, kind === "board" ? boards : t.tasksKeyword]} data-checked={list.id === selectedId} onSelect={() => choose(list.id)}>
                <Icon /><span className="spotlight-name">{list.name}</span>
                {list.id === selectedId && <span className="sr-only">{t.current}</span>}
              </CommandItem>)}
            </CommandGroup>;
          })}
        </CommandList>
      </Command>
      <p className="spotlight-help"><span>{t.choose}</span><span>{t.open}</span><span>{t.close}</span></p>
    </DialogContent>
  </Dialog>
  </>;
}
