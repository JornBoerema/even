import { useAppSwitcher } from "@even/ui/components/app-switcher";
import { ShellNewButton, ShellSidebarFoot, ShellSidebarHead } from "@even/ui/components/shell-sidebar";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { motion } from "motion/react";
import {
  SidebarToggle,
  CloudCheck,
  CloudOff,
  CheckCheck,
  ListTodo,
  Mail,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Share,
  Trash2,
  Kanban,
  CalendarIcon,
} from "@/components/icons";
import { BoardView } from "@/components/board/board-view";
import { useSearchCommands } from "@even/ui/components/shell-search";
import { WorkspaceSettings } from "@/components/settings/workspace-settings";
import type { WorkspaceSummary } from "@even/todo-core/workspaces";
import {
  sortTodos,
  taskStatus,
  type WorkspaceData,
  type Todo,
  type Command,
  listColor,
  listColors,
} from "@even/todo-core/workspace";
import { InlineName } from "@/components/inline-name";
import { DueChip, SchedulePopover } from "@/components/schedule";
import { Sortable } from "@/components/sortable";
import { ShareListDialog } from "@/components/share-list-dialog";
import type { TodoList, TodoMail } from "@even/todo-core/workspace";
import { useWorkspace } from "@/hooks/use-workspace";
import { appUrl } from "@even/auth/client";
import { isShortcut, useShortcutAria, useShortcutHint } from "@even/ui/lib/shortcuts";
import { useI18n } from "@/i18n";
import { cn } from "@even/ui/lib/utils";
import { useCollapsibleSidebar } from "@even/ui/hooks/use-collapsible-sidebar";
import { useScrollFade } from "@even/ui/hooks/use-scroll-fade";
import { Brand } from "@/components/brand";
import { Button } from "@even/ui/components/button";
import { Checkbox } from "@even/ui/components/checkbox";
import { Input } from "@even/ui/components/input";
import { InputGroup, InputGroupInput, InputGroupAddon, InputGroupButton } from "@even/ui/components/input-group";
import { Field, FieldGroup, FieldLabel } from "@even/ui/components/field";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@even/ui/components/dialog";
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
  DropdownMenuSeparator,
} from "@even/ui/components/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyMedia,
  EmptyContent,
} from "@even/ui/components/empty";
import { Alert, AlertTitle, AlertDescription } from "@even/ui/components/alert";

type Editor = {
  type: "create-list" | "update-todo";
  id?: string;
  value: string;
  kind?: "todo" | "board";
};
type Deletion =
  | { type: "delete-list" | "delete-todo"; id: string; title: string }
  | { type: "clear-done"; listId: string; count: number };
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
  const { t: { workspace: t, board: bt } } = useI18n();
  const { data, run, pending, online, connection, error, refresh, unavailable } =
    useWorkspace(user?.id ?? "guest", activeWorkspace?.id ?? "", initialData, realtimeEnabled, shareToken);
  // Notes live in Even noteren; this app has the task lists and boards.
  const lists = data.lists.filter((list) => list.kind !== "note");
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedId = searchParams.get("list");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [sharingList, setSharingList] = useState<TodoList | null>(null);
  const [taskTitle, setTaskTitle] = useState("");
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar, expandButton: sidebarExpand } = useCollapsibleSidebar({ enabled: !shareToken });
  const listScroller = useScrollFade<HTMLDivElement>();
  const pageScroller = useScrollFade<HTMLDivElement>();
  const taskInput = useRef<HTMLInputElement>(null);
  const selected = lists.find((l) => l.id === selectedId) ?? lists[0];
  // An old link to a note (?list=<note>) opens it in Even noteren. Only on the
  // web: the desktop app keeps its own (in-memory) address and has notes in the rail.
  const movedNoteId = !shareToken && selectedId && data.lists.some((l) => l.id === selectedId && l.kind === "note")
    && new URLSearchParams(window.location.search).get("list") === selectedId ? selectedId : null;
  const workspaceId = activeWorkspace?.id;
  useEffect(() => {
    if (!movedNoteId) return;
    const url = new URL(appUrl("notes"));
    if (workspaceId) url.searchParams.set("workspace", workspaceId);
    url.searchParams.set("note", movedNoteId);
    window.location.replace(url.toString());
  }, [movedNoteId, workspaceId]);
  const activeListId = selected?.id;
  function selectList(id: string) {
    const next = new URLSearchParams(window.location.search);
    if (next.get("list") !== id) {
      next.set("list", id);
      next.delete("issue");
      navigate({ search: next.toString() });
    }
    setTaskTitle("");
  }
  useEffect(() => {
    // Wait for mutations to settle before replacing a missing/deleted selection.
    if (pending || movedNoteId || selectedId === (activeListId ?? null)) return;
    const url = new URL(window.location.href);
    if (url.pathname !== "/" || url.searchParams.get("list") !== selectedId) return;
    if (activeListId) url.searchParams.set("list", activeListId);
    else url.searchParams.delete("list");
    navigate({ search: url.searchParams.toString() }, { replace: true });
  }, [activeListId, selectedId, pending, movedNoteId, navigate]);
  // In the Even shell only the app in front names the tab.
  const shellApp = useAppSwitcher()?.active;
  const inFront = !shellApp || shellApp === "todo";
  const newHint = useShortcutHint("todo.new");
  const sidebarAria = useShortcutAria("general.sidebar");
  // C makes something new, as in every Even app; letters typed in a field or a dialog stay there.
  useEffect(() => {
    if (!inFront || shareToken) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isShortcut(event, "todo.new")) return;
      if (event.target instanceof HTMLElement && event.target.closest("[role=dialog], [role=menu], [role=listbox]")) return;
      event.preventDefault();
      if (!disabled) setNewOpen(true);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  useEffect(() => {
    if (inFront) document.title = selected?.name ? t.pageTitle(selected.name) : t.appName;
  }, [selected?.name, t, inFront]);
  const items = sortTodos(data.todos.filter((t) => t.listId === selected?.id));
  const canEditTasks = selected?.role !== "viewer";
  const remaining = items.filter((t) => !t.completed).length;
  const doneCount = items.length - remaining;
  const isBoard = selected?.kind === "board";
  const isSimple = (selected?.kind ?? "todo") === "todo";
  const canClearDone = isSimple && canEditTasks && doneCount > 0;
  const hasListMenu = canClearDone || selected?.role === "owner";
  // Saving happens in the background; only offline (or a broken link) blocks editing.
  const disabled = !online || (!!shareToken && error);
  function addTask(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || !taskTitle.trim() || disabled || !canEditTasks) return;
    void run({
      type: "create-todo",
      id: crypto.randomUUID(),
      listId: selected.id,
      title: taskTitle.trim(),
    });
    setTaskTitle("");
    taskInput.current?.focus();
  }
  function saveEditor(event: React.FormEvent) {
    event.preventDefault();
    if (!editor || !editor.value.trim()) return;
    const id = editor.id ?? crypto.randomUUID();
    const value = editor.value.trim();
    const command: Command =
      editor.type === "update-todo"
        ? { type: editor.type, id, title: value }
        : { type: editor.type, id, workspaceId: activeWorkspace!.id, name: value, kind: editor.kind ?? "todo" };
    void run(command);
    setEditor(null);
    if (editor.type === "create-list") void selectList(id);
  }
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
  // A task found with the shell's search (`?list=…&todo=<id>`): shown and lit up once.
  const foundTodo = searchParams.get("todo");
  useEffect(() => {
    if (!foundTodo || selected?.id !== selectedId) return;
    const row = document.getElementById(`task-${foundTodo}`)?.closest<HTMLElement>(".todo-row");
    if (row) {
      row.scrollIntoView({ block: "center", behavior: "smooth" });
      row.classList.add("is-found");
      window.setTimeout(() => row.classList.remove("is-found"), 1800);
    }
    const next = new URLSearchParams(searchParams);
    next.delete("todo");
    navigate({ search: next.toString() }, { replace: true });
  }, [foundTodo, selected?.id, selectedId, searchParams, navigate]);
  // The lists and boards are the places this app offers in the shell's search.
  useSearchCommands("todo", shareToken ? [] : lists.map((list) => {
    const board = list.kind === "board";
    const Icon = board ? Kanban : ListTodo;
    return {
      id: list.id,
      label: list.name,
      keywords: [board ? bt.sidebar.boards : t.spotlight.tasksKeyword],
      icon: <Icon />,
      group: board ? bt.sidebar.boards : t.spotlight.taskLists,
      current: list.id === selected?.id,
      run: () => selectList(list.id),
    };
  }));
  if (shareToken && unavailable) return <main className="account-content"><Brand /><div className="account-heading"><h1>{t.linkUnavailable.title}</h1><p>{t.linkUnavailable.body}</p></div></main>;
  return (
    <div className={cn("workspace-shell", sidebarCollapsed && "sidebar-collapsed", shareToken && "shared-workspace")}>
      <a href="#tasks" className="skip-link">
        {t.skipToList}
      </a>
      {!shareToken && <aside id="list-sidebar" className="list-sidebar" aria-label={t.sidebar.label} inert={sidebarCollapsed} aria-hidden={sidebarCollapsed}>
        <ShellSidebarHead fallback={<Brand />}>
          {/* Two things start here, so the button asks which. */}
          <DropdownMenu open={newOpen} onOpenChange={setNewOpen}>
            <DropdownMenuTrigger asChild>
              <ShellNewButton label={t.sidebar.newList} shortcut={newHint} disabled={disabled} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-40">
              <DropdownMenuItem onSelect={() => setEditor({ type: "create-list", value: "", kind: "todo" })}><ListTodo aria-hidden="true" />{t.sidebar.newList}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setEditor({ type: "create-list", value: "", kind: "board" })}><Kanban aria-hidden="true" />{bt.sidebar.newBoard}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ShellSidebarHead>
        <div className="list-navigation sidebar-sections">
          {/* One run of rows, task lists and boards mixed in the order they were dragged to, told
              apart by their icon. */}
          <section className="sidebar-list-section">
            <nav aria-label={t.sidebar.taskLists}>
                <Sortable className="sidebar-section-links" items={lists} label={(list) => list.name} keyboard="content" itemClassName="sidebar-sortable-item" disabled={disabled} onMove={(move) => run({ type: "move-list", ...move })}>
                  {(list) => {
                    // Only show a count when there is something left to do.
                    const open = data.todos.filter((item) => item.listId === list.id && !item.completed && !item.parentId).length;
                    const board = list.kind === "board";
                    const Icon = board ? Kanban : ListTodo;
                    return <div className={cn("sidebar-row", list.role === "owner" && "has-menu")}>
                      <button className={cn("list-link", selected?.id === list.id && "is-selected")} onClick={() => selectList(list.id)} aria-current={selected?.id === list.id ? "page" : undefined}>
                        <Icon className="size-4 shrink-0" style={{ color: listColor(list) }} aria-hidden="true" />
                        <span className="truncate">{list.name}</span>
                        {open > 0 && <span className="sr-only">{open}</span>}
                      </button>
                      {/* The count and the ⋯ button share one spot at the end; hovering swaps them. */}
                      <span className="sidebar-row-end">
                        {open > 0 && <span className="list-count" aria-hidden="true">{open}</span>}
                        {list.role === "owner" && <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button className="sidebar-row-more" aria-label={t.list.optionsFor(list.name)} title={t.list.options} disabled={disabled}
                              // Not the start of dragging the row.
                              onPointerDown={(event) => event.stopPropagation()}>
                              <MoreHorizontal className="size-4" aria-hidden="true" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start" className="board-menu min-w-36">
                            {/* The colour of its icon; the menu stays open, so the choice shows at once. */}
                            <div className="list-swatches" role="group" aria-label={t.list.color}>
                              {listColors.map((color, index) => <button key={color} type="button" className="list-swatch" style={{ background: color }}
                                aria-label={`${t.list.color} ${index + 1}`} aria-pressed={listColor(list) === color}
                                onClick={() => void run({ type: "color-list", id: list.id, color })} />)}
                            </div>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setSharingList(list)}>
                              <Share aria-hidden="true" />{board ? bt.list.share : t.list.shareList}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => setDeletion({ type: "delete-list", id: list.id, title: list.name })}>
                              <Trash2 aria-hidden="true" />{board ? bt.list.delete : t.list.deleteList}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>}
                      </span>
                    </div>;
                  }}
                </Sortable>
                {!lists.length && (
                  <button className="list-link is-ghost" onClick={() => setEditor({ type: "create-list", value: "", kind: "todo" })} disabled={disabled}>
                    <Plus className="size-4 shrink-0" aria-hidden="true" />
                    <span>{t.sidebar.newList}</span>
                  </button>
                )}
            </nav>
          </section>
        </div>
        {user && activeWorkspace && onSelectWorkspace && (
          <WorkspaceSettings user={user} workspaces={workspaces} activeWorkspace={activeWorkspace} onSelectWorkspace={onSelectWorkspace} board={{ data, run, disabled }} />
        )}
        <ShellSidebarFoot />
      </aside>}
      <main id="tasks" className="workspace-main" tabIndex={-1}>
      {!shareToken && <Button ref={sidebarExpand} variant="ghost" size="icon" className="sidebar-corner-toggle"
          aria-label={t.sidebar.expand} title={t.sidebar.expandTitle} aria-keyshortcuts={sidebarAria}
          aria-hidden={!sidebarCollapsed} inert={!sidebarCollapsed} tabIndex={sidebarCollapsed ? 0 : -1}
          aria-expanded={false} aria-controls="list-sidebar" onClick={toggleSidebar}>
          <SidebarToggle className="size-5" aria-hidden="true" />
        </Button>}
        <div className="collapsed-brand" aria-hidden={!sidebarCollapsed && !shareToken}>
          <Brand />
        </div>
          <button
            className="sync-status"
            title={t.sync.syncNow}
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
        <div ref={pageScroller} className={cn("task-content", isBoard && "board-content")}>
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
              <div className="task-heading">
                <div className="min-w-0 flex-1">
                  <InlineName key={selected.id} heading value={selected.name} label={t.list.renameLabel} maxLength={80}
                    disabled={disabled || selected.role !== "owner"}
                    onSave={(name) => run({ type: "rename-list", id: selected.id, name })} />
                  {selected.role === "viewer" && <p>{t.list.readOnly}</p>}
                  {isSimple && <p className="list-summary">
                    <span>{remaining === 0 && items.length > 0
                      ? t.list.allDone
                      : t.list.tasksToDo(remaining)}</span>
                  </p>}
                </div>
                {!shareToken && <div className="flex shrink-0 items-center gap-1">
                {selected.role === "owner" && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={isBoard ? bt.list.share : t.list.shareList}
                    title={isBoard ? bt.list.share : t.list.shareList}
                    disabled={disabled}
                    onClick={() => setSharingList(selected)}
                  >
                    <Share />
                  </Button>
                )}
                {hasListMenu && <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t.list.options}
                      disabled={disabled}
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      {canClearDone && (
                        <DropdownMenuItem onSelect={() => setDeletion({ type: "clear-done", listId: selected.id, count: doneCount })}>
                          <CheckCheck aria-hidden="true" />
                          {t.list.clearDone}
                        </DropdownMenuItem>
                      )}
                      {selected.role === "owner" ? (
                        <>
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() =>
                              setDeletion({
                                type: "delete-list",
                                id: selected.id,
                                title: selected.name,
                              })
                            }
                          >
                            <Trash2 />
                            {isBoard ? bt.list.delete : t.list.deleteList}
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>}
                </div>}
              </div>
              {isBoard ? <BoardView key={selected.id} list={selected} data={data} run={run} disabled={disabled} readOnly={!canEditTasks}
                  shareToken={shareToken} userId={user?.id} canUpload={!shareToken && !!user} /> : <>
              {canEditTasks && (
                <form className="task-composer" onSubmit={addTask}>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="new-task" className="sr-only">
                        {t.composer.label}
                      </FieldLabel>
                      <InputGroup className="h-12" data-disabled={disabled}>
                        <InputGroupInput
                          ref={taskInput}
                          id="new-task"
                          value={taskTitle}
                          onChange={(e) => setTaskTitle(e.target.value)}
                          maxLength={500}
                          placeholder={t.composer.placeholder}
                          autoComplete="off"
                          disabled={disabled}
                        />
                        <InputGroupAddon align="inline-end" className="has-[>button]:mr-0">
                          <InputGroupButton
                            type="submit"
                            variant="default"
                            size="icon-sm"
                            aria-label={t.composer.addLabel}
                            title={t.composer.addLabel}
                            disabled={disabled || !taskTitle.trim()}
                          >
                            <Plus />
                          </InputGroupButton>
                        </InputGroupAddon>
                      </InputGroup>
                    </Field>
                  </FieldGroup>
                </form>
              )}
              {items.length === 0 ? (
                <Empty className="py-16">
                  <EmptyHeader>
                    <EmptyMedia>
                      <ListTodo className="size-7 text-muted-foreground" />
                    </EmptyMedia>
                    <EmptyTitle>{t.emptyList.title}</EmptyTitle>
                    <EmptyDescription>
                      {canEditTasks ? t.emptyList.canEdit : t.emptyList.readOnly}
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <motion.div
                  ref={listScroller}
                  className="todo-list scroll-fade"
                  layoutScroll
                  tabIndex={0}
                  role="list"
                  aria-label={t.list.tasksIn(selected.name)}
                >
                  {(["busy", "open", "done"] as const).map((status) => (
                    <div key={`${selected.id}-${status}`}>
                      {(status !== "open" || items.some((t) => taskStatus(t) === "busy")) && items.some((t) => taskStatus(t) === status) && (
                        <div className="completed-heading">
                          <h2>{t.status[status]} <span>{items.filter((t) => taskStatus(t) === status).length}</span></h2>
                        </div>
                      )}
                      <Sortable items={items.filter((t) => taskStatus(t) === status)} label={(todo) => todo.title} disabled={disabled || !canEditTasks} onMove={(move) => run({ type: "move-todo", ...move })}>
                        {(todo) => (
                          <TodoRow todo={todo} disabled={disabled || !canEditTasks} run={run} canRemind={!shareToken}
                            onRename={(title) => run({ type: "update-todo", id: todo.id, title })}
                            onToggle={() => void run({ type: "update-todo", id: todo.id, completed: !todo.completed && !!todo.inProgress, inProgress: !todo.completed && !todo.inProgress })}
                            onEdit={() => setEditor({ type: "update-todo", id: todo.id, value: todo.title })}
                            onDelete={() => setDeletion({ type: "delete-todo", id: todo.id, title: todo.title })}
                          />
                        )}
                      </Sortable>
                    </div>
                  ))}
                </motion.div>
              )}
              </>}
            </>
          ) : (
            <Empty className="py-20">
              <EmptyHeader>
                <EmptyMedia>
                  <ListTodo className="size-8 text-primary" />
                </EmptyMedia>
                <EmptyTitle>{t.noLists.title}</EmptyTitle>
                <EmptyDescription>
                  {t.noLists.body}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  disabled={disabled}
                  onClick={() => setEditor({ type: "create-list", value: "" })}
                >
                  <Plus data-icon="inline-start" />
                  {t.noLists.create}
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </div>
      </main>
      {sharingList && (
        <ShareListDialog
          list={sharingList}
          workspaceName={activeWorkspace?.name ?? ""}
          onClose={() => setSharingList(null)}
        />
      )}
      <Dialog
        open={!!editor}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editor?.type === "create-list"
                ? editor.kind === "board" ? bt.editor.newBoard : t.editor.newList
                : t.editor.editTask}
            </DialogTitle>
            <DialogDescription>
              {editor?.type === "update-todo"
                ? t.editor.editTaskDescription
                : editor?.kind === "board" ? bt.editor.boardDescription : t.editor.listDescription}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={saveEditor} className="flex flex-col gap-5">
            <FieldGroup>
              {editor?.type === "create-list" && (
                <Field>
                  <FieldLabel id="list-kind-label">{bt.kinds.label}</FieldLabel>
                  {/* Two kinds of task lists: the simple one stays the default. */}
                  <div className="kind-choice" role="radiogroup" aria-labelledby="list-kind-label">
                    {(["todo", "board"] as const).map((kind) => {
                      const Icon = kind === "board" ? Kanban : ListTodo;
                      const checked = (editor.kind ?? "todo") === kind;
                      return (
                        <button key={kind} type="button" role="radio" aria-checked={checked} className={cn("kind-option", checked && "is-checked")}
                          onClick={() => setEditor({ ...editor, kind })}>
                          <Icon className="size-5" aria-hidden="true" />
                          <span className="kind-option-title">{bt.kinds[kind]}</span>
                          <span className="kind-option-help">{kind === "board" ? bt.kinds.boardHelp : bt.kinds.todoHelp}</span>
                        </button>
                      );
                    })}
                  </div>
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="editor-value">
                  {editor?.type === "update-todo"
                    ? t.editor.task
                    : editor?.kind === "board" ? bt.editor.boardName : t.editor.listName}
                </FieldLabel>
                <Input
                  id="editor-value"
                  autoFocus
                  value={editor?.value ?? ""}
                  onChange={(e) =>
                    setEditor(
                      editor ? { ...editor, value: e.target.value } : null,
                    )
                  }
                  maxLength={editor?.type === "update-todo" ? 500 : 80}
                  required
                  placeholder={
                    editor?.type === "create-list"
                      ? editor.kind === "board" ? bt.editor.boardPlaceholder : t.editor.listPlaceholder
                      : undefined
                  }
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditor(null)}
              >
                {t.editor.cancel}
              </Button>
              <Button
                type="submit"
                disabled={disabled || !editor?.value.trim()}
              >
                {editor?.type === "create-list"
                    ? editor.kind === "board" ? bt.editor.createBoard : t.editor.createList
                    : t.editor.save}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={!!deletion}
        onOpenChange={(open) => {
          if (!open) setDeletion(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deletion?.type === "clear-done"
                ? t.deletion.doneTitle
                : deletion?.type === "delete-list" ? t.deletion.listTitle : t.deletion.taskTitle}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deletion?.type === "clear-done"
                ? t.deletion.doneBody(deletion.count)
                : t.deletion.body(deletion?.title ?? "", deletion?.type === "delete-list")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t.deletion.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={disabled}
              onClick={() => {
                if (deletion?.type === "clear-done") void run({ type: "clear-done", listId: deletion.listId });
                else if (deletion) void run({ type: deletion.type, id: deletion.id });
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
/**
 * The mail a task was made from in Even mailen. It opens there for whoever's
 * mailbox it is in; others in the workspace see where it came from.
 */
function MailSource({ mail }: { mail: TodoMail }) {
  const { t: { workspace: t } } = useI18n();
  const content = (
    <>
      <Mail aria-hidden="true" />
      <span className="todo-mail-subject">{mail.subject || t.task.mailNoSubject}</span>
      {mail.from && <span className="todo-mail-from">· {mail.from}</span>}
    </>
  );
  return mail.url ? (
    <a className="todo-mail" href={mail.url} target="_blank" rel="noopener noreferrer" aria-label={t.task.openMail(mail.subject)}>
      {content}
    </a>
  ) : (
    <span className="todo-mail">{content}</span>
  );
}
function TodoRow({
  todo,
  onRename,
  disabled,
  run,
  canRemind,
  onToggle,
  onEdit,
  onDelete,
}: {
  todo: Todo;
  onRename: (title: string) => Promise<boolean>;
  disabled: boolean;
  run: (command: Command) => Promise<boolean>;
  canRemind: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t: { workspace: t, schedule: st } } = useI18n();
  return (
    <div className={cn("todo-row", todo.completed && "is-complete")}>
      <Checkbox
        id={`task-${todo.id}`}
        checked={todo.completed ? true : todo.inProgress ? "indeterminate" : false}
        onCheckedChange={onToggle}
        disabled={disabled}
        aria-label={t.task.checkboxLabel(todo.title, todo.completed ? "done" : todo.inProgress ? "busy" : "open")}
      />
      <div className="todo-body">
        <InlineName value={todo.title} label={t.task.renameLabel} maxLength={500} disabled={disabled}
          className="todo-title" onSave={onRename} />
        {(todo.dueOn || todo.mail) && (
          <div className="todo-meta">
            {todo.dueOn && (
              <SchedulePopover todo={todo} run={run} disabled={disabled} canRemind={canRemind}>
                <button type="button" className="todo-when" aria-label={st.planFor(todo.title)}><DueChip todo={todo} /></button>
              </SchedulePopover>
            )}
            {todo.mail && <MailSource mail={todo.mail} />}
          </div>
        )}
      </div>
      {!todo.dueOn && !todo.completed && !disabled && (
        <SchedulePopover todo={todo} run={run} canRemind={canRemind} align="end">
          <Button variant="ghost" size="icon" className="task-menu task-plan" aria-label={st.planFor(todo.title)} title={st.plan}>
            <CalendarIcon />
          </Button>
        </SchedulePopover>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="task-menu"
            disabled={disabled}
            aria-label={t.task.optionsFor(todo.title)}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil />
              {t.task.edit}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              <Trash2 />
              {t.task.delete}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
