import { useQuery } from "@tanstack/react-query"
import { DesktopSettingsPages } from "@even/ui/components/desktop-settings"
import { EviIcon, EviMark } from "@even/ui/components/evi"
import { Progress } from "@even/ui/components/progress"
import { SettingsRow, SettingsRowSkeleton, SettingsSection, type SettingsPage } from "@even/ui/components/settings-dialog"
import { cn } from "@even/ui/lib/utils"
import { useI18n } from "@/i18n"
import { api } from "@/lib/api"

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
  ]
  return (
    <DesktopSettingsPages app="evi" pages={pages}>
      {(page) => page === "usage" && <UsageSettings />}
    </DesktopSettingsPages>
  )
}
