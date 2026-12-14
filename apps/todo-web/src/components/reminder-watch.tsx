import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAppSwitcher } from "@even/ui/components/app-switcher";
import { apiFetch } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { useI18n } from "@/i18n";

type Reminder = { id: string; title: string; listId: string; listName: string; workspaceId: string; remindAt: string };

/** Said by the lists when a reminder was set or moved here, so the timers follow at once. */
export const REMINDERS_CHANGED = "even:reminders-changed";
/** A reminder this late still rings when the app opens; older ones have passed. */
const LATE_MS = 10 * 60 * 1000;
/** Rung here already, also in another tab: what and when, so a moved one rings again. */
const rungKey = (reminder: Reminder) => `even-reminded:${reminder.id}:${reminder.remindAt}`;

function Watch() {
  const { t: { schedule: t } } = useI18n();
  const client = useQueryClient();
  const shell = useAppSwitcher();
  const open = useRef(shell?.open);
  open.current = shell?.open;
  const { data } = useQuery({
    queryKey: ["todo-reminders"],
    queryFn: async ({ signal }) => {
      const response = await apiFetch("/api/todo/reminders", { signal });
      if (!response.ok) throw new Error(`Reminders ${response.status}`);
      return ((await response.json()) as { reminders: Reminder[] }).reminders;
    },
    // Set elsewhere (another device, or Evi) shows up within a few minutes.
    refetchInterval: 3 * 60 * 1000,
    refetchOnWindowFocus: "always",
  });
  useEffect(() => {
    const changed = () => void client.invalidateQueries({ queryKey: ["todo-reminders"] });
    window.addEventListener(REMINDERS_CHANGED, changed);
    return () => window.removeEventListener(REMINDERS_CHANGED, changed);
  }, [client]);
  useEffect(() => {
    if (!data) return;
    const ring = (reminder: Reminder) => {
      try {
        if (localStorage.getItem(rungKey(reminder))) return;
        localStorage.setItem(rungKey(reminder), "1");
      } catch {
        // Without storage it may ring twice in two tabs; better than not at all.
      }
      const show = () => {
        window.focus();
        open.current?.("todo", `/?${new URLSearchParams({ list: reminder.listId, todo: reminder.id })}`);
      };
      // In the app, always; while Even isn't in front, also as the system's own notification.
      toast(reminder.title, { description: t.notificationBody(reminder.listName), duration: 15_000, action: { label: t.open, onClick: show } });
      const looking = document.visibilityState === "visible" && document.hasFocus();
      if (!looking && "Notification" in window && Notification.permission === "granted") {
        const notification = new Notification(reminder.title, {
          body: t.notificationBody(reminder.listName),
          tag: `reminder-${reminder.id}`,
          icon: "/apple-touch-icon.png",
        });
        notification.onclick = () => {
          show();
          notification.close();
        };
      }
    };
    const now = Date.now();
    const timers = data.flatMap((reminder) => {
      const wait = new Date(reminder.remindAt).getTime() - now;
      if (wait < -LATE_MS) return [];
      return [window.setTimeout(() => ring(reminder), Math.max(0, wait))];
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [data, t]);
  return null;
}

/** Rings the user's reminders while Even is open, from any app in the shell. */
export function ReminderWatch() {
  const { data } = authClient.useSession();
  return data ? <Watch /> : null;
}
