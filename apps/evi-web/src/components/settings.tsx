import { useEffect } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Notion01Icon, Plug01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { appUrl, isDesktop } from "@even/auth/client"
import { Button } from "@even/ui/components/button"
import { DesktopSettingsPages, useDesktopSettings } from "@even/ui/components/desktop-settings"
import { EviIcon, EviMark } from "@even/ui/components/evi"
import { Progress } from "@even/ui/components/progress"
import { SettingsRow, SettingsRowSkeleton, SettingsSection, type SettingsPage } from "@even/ui/components/settings-dialog"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { api, errorText } from "@/lib/api"

type Allowance = { spentMicros: number; limitMicros: number; chatLimitMicros: number; resetsAt: string }

const percentOf = (spent: number, limit: number) => Math.min(100, Math.round((spent / limit) * 100))

function Meter({ percent }: { percent: number }) {
  const { t } = useI18n()
  return (
    <div className="flex w-44 flex-col items-end gap-1.5">
      <Progress value={percent} className={cn("h-1.5", percent >= 100 && "[&>div]:bg-destructive")} />
      <span className={cn("text-xs tabular-nums text-muted-foreground", percent >= 100 && "text-destructive")}>
        {percent >= 100 ? t.settings.full : t.settings.used(percent)}
      </span>
    </div>
  )
}

/** How much of the month's allowance is used: no amounts, only how far along. */
function UsageSettings() {
  const { t, locale } = useI18n()
  const usage = useQuery({
    queryKey: ["evi", "usage"],
    queryFn: () => api<Allowance>("/api/evi/usage"),
    staleTime: 0,
  })
  const data = usage.data
  const resets = data
    ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(new Date(data.resetsAt))
    : ""
  return (
    <>
      <div className="flex items-center gap-3 px-1">
        <EviMark className="size-10 shrink-0" />
        <p className="text-sm text-pretty text-muted-foreground">{t.settings.intro}</p>
      </div>
      <SettingsSection title={t.settings.month} description={data && data.limitMicros ? t.settings.resets(resets) : undefined}>
        {usage.isPending ? (
          <>
            <SettingsRowSkeleton />
            <SettingsRowSkeleton />
          </>
        ) : !data ? (
          <SettingsRow title={t.settings.failed} />
        ) : !data.limitMicros ? (
          <SettingsRow title={t.settings.unlimited} description={t.settings.unlimitedHelp} />
        ) : (
          <>
            <SettingsRow title={t.settings.chats}>
              <Meter percent={percentOf(data.spentMicros, data.chatLimitMicros)} />
            </SettingsRow>
            <SettingsRow title={t.settings.mail} description={t.settings.mailHelp}>
              <Meter percent={percentOf(data.spentMicros, data.limitMicros)} />
            </SettingsRow>
          </>
        )}
      </SettingsSection>
    </>
  )
}

type PluginId = "notion" | "linear"
type Plugin = { id: PluginId; name: string; status: "disconnected" | "active" | "reauth_required"; tools: number }
const PLUGINS_KEY = ["evi", "plugins"] as const
const PLUGIN_ICONS: Record<PluginId, typeof Plug01Icon> = { notion: Notion01Icon, linear: Plug01Icon }
const isPluginId = (value: string | null): value is PluginId => value === "notion" || value === "linear"

/** Notion, Linear: connected by signing in there; Evi then reads them and asks before changing anything. */
function PluginSettings() {
  const { t } = useI18n()
  const client = useQueryClient()
  const plugins = useQuery({ queryKey: PLUGINS_KEY, queryFn: () => api<{ plugins: Plugin[] }>("/api/evi/plugins") })
  const connect = useMutation({
    mutationFn: async (id: PluginId) => {
      // The service sends the browser back with a cookie session, which the
      // desktop app doesn't have, so plugins are connected on the web.
      if (isDesktop()) return { url: appUrl("evi", "/?settings=plugins"), external: true }
      return api<{ url: string }>(`/api/evi/plugins/${id}/connect`, { method: "POST" })
    },
    onSuccess: ({ url, external }: { url: string; external?: boolean }) =>
      external ? window.open(url, "_blank") : window.location.assign(url),
    onError: (error) => toast.error(errorText(error)),
  })
  const disconnect = useMutation({
    mutationFn: (plugin: Plugin) => api(`/api/evi/plugins/${plugin.id}`, { method: "DELETE" }),
    onSuccess: (_, plugin) => toast.success(t.settings.disconnectedToast(plugin.name)),
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => client.invalidateQueries({ queryKey: PLUGINS_KEY }),
  })
  return (
    <SettingsSection title={t.settings.pluginsTitle} description={t.settings.pluginsHelp}>
      {plugins.isPending ? (
        <>
          <SettingsRowSkeleton />
          <SettingsRowSkeleton />
        </>
      ) : !plugins.data ? (
        <SettingsRow title={t.settings.pluginsFailed} />
      ) : (
        plugins.data.plugins.map((plugin) => (
          <SettingsRow
            key={plugin.id}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <HugeiconsIcon icon={PLUGIN_ICONS[plugin.id]} strokeWidth={1.75} aria-hidden="true" className="size-4 shrink-0" />
                <span className="truncate">{plugin.name}</span>
              </span>
            }
            description={
              plugin.status === "active"
                ? t.settings.connectedTools(plugin.tools)
                : plugin.status === "reauth_required"
                  ? t.settings.reauth
                  : t.settings.pluginHelp[plugin.id]
            }
          >
            {plugin.status !== "active" && (
              <Button size="sm" disabled={connect.isPending} onClick={() => connect.mutate(plugin.id)}>
                {plugin.status === "reauth_required" ? t.settings.reconnect : t.settings.connect}
              </Button>
            )}
            {plugin.status !== "disconnected" && (
              <Button size="sm" variant="outline" disabled={disconnect.isPending} onClick={() => disconnect.mutate(plugin)}>
                {t.settings.disconnect}
              </Button>
            )}
          </SettingsRow>
        ))
      )}
    </SettingsSection>
  )
}

/**
 * Back from connecting a plugin (or sent here by the desktop app to connect
 * one): says how it went and opens the plugins page, once.
 */
function usePluginReturn() {
  const { t } = useI18n()
  const settings = useDesktopSettings("evi")
  const client = useQueryClient()
  useEffect(() => {
    const url = new URL(window.location.href)
    const plugin = url.searchParams.get("plugin")
    const result = url.searchParams.get("result")
    const asked = url.searchParams.get("settings") === "plugins"
    if (!asked && !result) return
    if (result) {
      const name = plugin === "notion" ? "Notion" : plugin === "linear" ? "Linear" : ""
      if (result === "connected" && isPluginId(plugin)) toast.success(t.settings.connectedToast(name))
      else {
        const errors = t.settings.connectErrors
        toast.error(errors[result as keyof typeof errors] ?? errors.failed)
      }
      void client.invalidateQueries({ queryKey: PLUGINS_KEY })
    }
    for (const name of ["plugin", "result", "settings"]) url.searchParams.delete(name)
    window.history.replaceState(window.history.state, "", url)
    settings?.open("plugins")
    // Once, on arrival.
  }, [Boolean(settings)])
}

/** Evi's pages in the shell's settings window. */
export function EviSettings() {
  const { t } = useI18n()
  const pages: SettingsPage[] = [
    {
      id: "usage",
      label: t.settings.usage,
      group: t.settings.group,
      icon: <EviIcon aria-hidden="true" />,
      keywords: ["tegoed", "allowance", "limit", "credits"],
    },
    {
      id: "plugins",
      label: t.settings.plugins,
      group: t.settings.group,
      icon: <HugeiconsIcon icon={Plug01Icon} strokeWidth={1.75} aria-hidden="true" />,
      keywords: ["notion", "linear", "koppelingen", "integraties", "connections", "integrations", "mcp"],
    },
  ]
  usePluginReturn()
  return (
    <DesktopSettingsPages app="evi" pages={pages}>
      {(page) => (page === "usage" ? <UsageSettings /> : page === "plugins" ? <PluginSettings /> : null)}
    </DesktopSettingsPages>
  )
}
