import { useAppSwitcher } from "@even/ui/components/app-switcher";
import { ShellNewButton, ShellSidebarFoot, ShellSidebarHead } from "@even/ui/components/shell-sidebar";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  Download,
  Note,

  SidebarToggle,
  CloudCheck,
  CloudOff,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Share,
  Trash2,
} from "@/components/icons";
import { useSearchCommands } from "@even/ui/components/shell-search";
import { WorkspaceSettings } from "@/components/settings/workspace-settings";
import type { WorkspaceSummary } from "@even/todo-core/workspaces";
import type { WorkspaceData, TodoList } from "@even/todo-core/workspace";
import { NoteTitle } from "@/components/note-title";
import { downloadMarkdown } from "@/lib/download";
import { Sortable } from "@/components/sortable";
import { ShareListDialog } from "@/components/share-list-dialog";
import { useWorkspace } from "@/hooks/use-workspace";
import { isShortcut, useShortcutAria, useShortcutHint } from "@even/ui/lib/shortcuts";
import { useI18n } from "@/i18n";
import { cn } from "@even/ui/lib/utils";
import { useCollapsibleSidebar } from "@even/ui/hooks/use-collapsible-sidebar";
import { useScrollFade } from "@even/ui/hooks/use-scroll-fade";
import { Brand } from "@/components/brand";
import { NoteBodyLoading } from "@/components/page-loading";
import { Button } from "@even/ui/components/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@even/ui/components/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@even/ui/components/dropdown-menu";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia, EmptyContent } from "@even/ui/components/empty";
import { Alert, AlertTitle, AlertDescription } from "@even/ui/components/alert";

const NoteEditor = lazy(() => import("@/components/note-editor"));

/**
 * Even noteren: the notes of a workspace. Notes are the workspace's lists of
 * kind "note", the same ones Even doen used to show; its task lists and boards
 * stay there.
 */
export function WorkspaceApp({
  user,
  workspaces = [],
  activeWorkspace,
  onSelectWorkspace,
  initialData,
  realtimeEnabled,
  shareToken,
}: {
  user?: { id: string; name: string; email: string };
  workspaces?: WorkspaceSummary[];
  activeWorkspace?: WorkspaceSummary;
  onSelectWorkspace?: (id: string) => void;
  initialData: WorkspaceData;
  realtimeEnabled: boolean;
  shareToken?: string;
}) {
  const { t: { workspace: t } } = useI18n();
  const { data, run, pending, online, connection, error, refresh, unavailable } =
    useWorkspace(user?.id ?? "guest", activeWorkspace?.id ?? "", initialData, realtimeEnabled, shareToken);
  const listEndpoint = shareToken
    ? `/api/shared/${shareToken}`
    : `/api/workspace?workspaceId=${encodeURIComponent(activeWorkspace?.id ?? "")}`;
  const notes = data.lists.filter((list) => list.kind === "note");
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedId = searchParams.get("note");
  // The note just made here: it opens with the cursor in its title.
  const [fresh, setFresh] = useState<string | null>(null);
  const [deletion, setDeletion] = useState<{ id: string; title: string } | null>(null);
  const [sharingNote, setSharingNote] = useState<TodoList | null>(null);
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar, expandButton: sidebarExpand } = useCollapsibleSidebar({ enabled: !shareToken });
  const pageScroller = useScrollFade<HTMLDivElement>();
  const noteDownload = useRef<(() => void) | null>(null);
  const noteSave = useRef<(() => Promise<boolean>) | null>(null);
  const noteFocus = useRef<(() => void) | null>(null);
  const titleFocus = useRef<(() => void) | null>(null);
  const selected = notes.find((l) => l.id === selectedId) ?? notes[0];
  const activeNoteId = selected?.id;
  async function selectNote(id: string) {
    if (noteSave.current && !(await noteSave.current())) return;
    setFresh((current) => (current === id ? current : null));
    const next = new URLSearchParams(window.location.search);
    if (next.get("note") !== id) {
      next.set("note", id);
      navigate({ search: next.toString() });
    }
  }
  useEffect(() => {
    // Wait for mutations to settle before replacing a missing/deleted selection.
    if (pending || selectedId === (activeNoteId ?? null)) return;
    const url = new URL(window.location.href);
    if (url.pathname !== "/" || url.searchParams.get("note") !== selectedId) return;
    if (activeNoteId) url.searchParams.set("note", activeNoteId);
    else url.searchParams.delete("note");
    navigate({ search: url.searchParams.toString() }, { replace: true });
  }, [activeNoteId, selectedId, pending, navigate]);
  // In the Even shell only the app in front names the tab.
  const shellApp = useAppSwitcher()?.active;
  const inFront = !shellApp || shellApp === "notes";
  const newHint = useShortcutHint("notes.new");
  const sidebarAria = useShortcutAria("general.sidebar");
  useEffect(() => {
    if (inFront) document.title = selected?.name ? t.pageTitle(selected.name) : t.appName;
  }, [selected?.name, t, inFront]);
  // Saving happens in the background; only offline (or a broken link) blocks editing.
  const disabled = !online || (!!shareToken && error);
  /** A new note is there at once, unnamed; its title is the first thing to type. */
  function createNote() {
    if (!activeWorkspace || disabled) return;
    const id = crypto.randomUUID();
    void run({ type: "create-list", id, workspaceId: activeWorkspace.id, name: t.sidebar.untitled, kind: "note" });
    setFresh(id);
    void selectNote(id);
  }
  // C makes something new, as in every Even app; letters typed in a field or a dialog stay there.
  useEffect(() => {
    if (!inFront || shareToken) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isShortcut(event, "notes.new")) return;
      if (event.target instanceof HTMLElement && event.target.closest("[role=dialog], [role=menu], [role=listbox]")) return;
      event.preventDefault();
      createNote();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  const download = (note: TodoList) =>
    note.id === selected?.id && noteDownload.current
      ? noteDownload.current()
      : downloadMarkdown(note.name, note.note?.markdown ?? "", t.note.defaultFileName);
  const quiet = online && !error && !pending && connection !== "connecting";
  const connectionText = !online
    ? t.sync.offline
    : error
      ? t.sync.failed
      : pending
        ? t.sync.saving
        : connection === "connected"
          ? t.sync.synced
          : connection === "connecting"
            ? t.sync.connecting
            : t.sync.polling;
  // The notes are the places this app offers in the shell's search.
  useSearchCommands("notes", shareToken ? [] : notes.map((note) => ({
    id: note.id,
    label: note.name,
    keywords: [(note.note?.markdown ?? "").slice(0, 2000)],
    icon: <Note />,
    group: t.spotlight.notes,
    current: note.id === selected?.id,
    run: () => selectNote(note.id),
  })));
  if (shareToken && unavailable) return <main className="account-content"><Brand /><div className="account-heading"><h1>{t.linkUnavailable.title}</h1><p>{t.linkUnavailable.body}</p></div></main>;
  return (
    <div className={cn("workspace-shell", sidebarCollapsed && "sidebar-collapsed", shareToken && "shared-workspace")}>
      <a href="#notes" className="skip-link">
        {t.skipToNote}
      </a>
      {!shareToken && <aside id="list-sidebar" className="list-sidebar" aria-label={t.sidebar.label} inert={sidebarCollapsed} aria-hidden={sidebarCollapsed}>
        {/* Nothing but notes in this sidebar, so no heading over them; a new one starts beside the search. */}
        <ShellSidebarHead fallback={<Brand />}>
          <ShellNewButton label={t.sidebar.newNote} shortcut={newHint} onClick={createNote} disabled={!!disabled} />
        </ShellSidebarHead>
        <div className="list-navigation sidebar-sections">
          <section className="sidebar-list-section">
            <nav aria-label={t.sidebar.notes}>
              <Sortable className="sidebar-section-links" items={notes} label={(note) => note.name} keyboard="content" itemClassName="sidebar-sortable-item" disabled={disabled} onMove={(move) => run({ type: "move-list", ...move })}>
                {(note) => <div className="note-row">
                  <button className={cn("list-link note-link", selected?.id === note.id && "is-selected")} onClick={() => selectNote(note.id)} aria-current={selected?.id === note.id ? "page" : undefined}>
                    <Note className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{note.name}</span>
                  </button>
                  {/* Kept out of the row's own dragging and selecting. */}
                  <span className="note-row-menu" onPointerDown={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" aria-label={t.sidebar.rowOptions(note.name)} disabled={disabled}><MoreHorizontal aria-hidden="true" /></button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuGroup>
                          {note.role === "owner" && <DropdownMenuItem onSelect={() => setSharingNote(note)}><Share aria-hidden="true" />{t.note.share}</DropdownMenuItem>}
                          <DropdownMenuItem onSelect={() => download(note)}><Download aria-hidden="true" />{t.note.downloadMarkdown}</DropdownMenuItem>
                          {note.role === "owner" && <DropdownMenuItem variant="destructive" onSelect={() => setDeletion({ id: note.id, title: note.name })}><Trash2 aria-hidden="true" />{t.note.delete}</DropdownMenuItem>}
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </span>
                </div>}
              </Sortable>
              {!notes.length && (
                <button className="list-link note-link is-ghost" onClick={createNote} disabled={disabled}>
                  <Plus className="shrink-0" aria-hidden="true" />
                  <span>{t.sidebar.newNote}</span>
                </button>
              )}
            </nav>
          </section>
        </div>
        {user && activeWorkspace && onSelectWorkspace && (
          <WorkspaceSettings user={user} workspaces={workspaces} activeWorkspace={activeWorkspace} onSelectWorkspace={onSelectWorkspace} />
        )}
        <ShellSidebarFoot />
      </aside>}
      <main id="notes" className="workspace-main" tabIndex={-1}>
      {!shareToken && <Button ref={sidebarExpand} variant="ghost" size="icon" className="sidebar-corner-toggle"
          aria-label={t.sidebar.expand} title={t.sidebar.expandTitle} aria-keyshortcuts={sidebarAria}
          aria-hidden={!sidebarCollapsed} inert={!sidebarCollapsed} tabIndex={sidebarCollapsed ? 0 : -1}
          aria-expanded={false} aria-controls="list-sidebar" onClick={toggleSidebar}>
          <SidebarToggle className="size-5" aria-hidden="true" />
        </Button>}
        <div className="collapsed-brand" aria-hidden={!sidebarCollapsed && !shareToken}>
          <Brand />
        </div>
        <div className="note-bar">
          <button
            className={cn("sync-status", quiet && "is-quiet")}
            title={quiet ? connectionText : t.sync.syncNow}
            onClick={() => void refresh()}
            aria-label={t.sync.syncNowLabel(connectionText)}
          >
            {!online || error ? (
              <CloudOff className="size-4" />
            ) : pending || connection === "connecting" ? (
              <RefreshCw className={cn("size-4", pending && "animate-spin")} />
            ) : (
              <CloudCheck className="size-4" />
            )}
            <span role="status">{connectionText}</span>
          </button>
          {selected && !shareToken && <>
            {selected.role === "owner" && (
              <Button variant="ghost" size="icon-sm" aria-label={t.note.share} title={t.note.share} disabled={disabled} onClick={() => setSharingNote(selected)}>
                <Share />
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t.note.options} disabled={disabled}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={() => download(selected)}><Download aria-hidden="true" />{t.note.downloadMarkdown}</DropdownMenuItem>
                  {selected.role === "owner" && (
                    <DropdownMenuItem variant="destructive" onSelect={() => setDeletion({ id: selected.id, title: selected.name })}>
                      <Trash2 />
                      {t.note.delete}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </>}
        </div>
        <div ref={pageScroller} className="task-content note-content">
          <div className="note-page">
          {(!online || error) && (
            <Alert>
              <AlertTitle>
                {!online ? t.sync.offlineTitle : t.sync.failedTitle}
              </AlertTitle>
              <AlertDescription>
                {!online ? t.sync.offlineBody : t.sync.failedBody}
              </AlertDescription>
            </Alert>
          )}
          {selected ? (
            <>
              <div className="note-heading">
                <NoteTitle key={selected.id} value={selected.name} untitled={t.sidebar.untitled} label={t.note.renameLabel}
                  disabled={!!disabled || selected.role !== "owner"} autoFocus={selected.id === fresh} focusRef={titleFocus}
                  onSave={(name) => run({ type: "rename-list", id: selected.id, name })}
                  onLeave={() => noteFocus.current?.()} />
                {selected.role === "viewer" && <p>{t.note.readOnly}</p>}
              </div>
              <Suspense fallback={<NoteBodyLoading />}><NoteEditor key={selected.id} list={selected} identity={shareToken ?? user!.id} endpoint={listEndpoint} saveRef={noteSave} downloadRef={noteDownload} focusRef={noteFocus} onExitUp={() => titleFocus.current?.()} /></Suspense>
            </>
          ) : (
            <Empty className="py-20">
              <EmptyHeader>
                <EmptyMedia>
                  <Note className="size-8 text-primary" />
                </EmptyMedia>
                <EmptyTitle>{t.noNotes.title}</EmptyTitle>
                <EmptyDescription>{t.noNotes.body}</EmptyDescription>
              </EmptyHeader>
              {!shareToken && <EmptyContent>
                <Button disabled={disabled} onClick={createNote}>
                  <Plus data-icon="inline-start" />
                  {t.noNotes.create}
                </Button>
              </EmptyContent>}
            </Empty>
          )}
          </div>
        </div>
      </main>
      {sharingNote && (
        <ShareListDialog
          list={sharingNote}
          workspaceName={activeWorkspace?.name ?? ""}
          onClose={() => setSharingNote(null)}
        />
      )}
      <AlertDialog open={!!deletion} onOpenChange={(open) => { if (!open) setDeletion(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.deletion.title}</AlertDialogTitle>
            <AlertDialogDescription>{t.deletion.body(deletion?.title ?? "")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.deletion.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                if (deletion) void run({ type: "delete-list", id: deletion.id });
              }}
            >
              {t.deletion.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
