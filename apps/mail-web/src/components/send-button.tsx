import { AlarmClockIcon, ArrowDown01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@even/ui/components/button"
import {
  ButtonGroup,
  ButtonGroupSeparator,
} from "@even/ui/components/button-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@even/ui/components/dropdown-menu"
import { IconTip } from "@/components/icon-tip"
import { useShortcutAria, useShortcutHint } from "@even/ui/lib/shortcuts"
import { useI18n } from "@/i18n"

/** No focus ring on this pair: it shows each time the menu hands focus back. */
const NO_RING = "focus-visible:border-transparent focus-visible:ring-0"

/**
 * Sends the form it sits in: its name, the shortcut in a tooltip.
 * With `onLater`, a split button: the arrow on its right opens "Send later".
 */
export function SendButton({
  label,
  disabled,
  onLater,
}: {
  label: string
  disabled?: boolean
  onLater?: () => void
}) {
  const t = useI18n().t.later
  const sendHint = useShortcutHint("general.submit")
  const sendAria = useShortcutAria("general.submit")
  const send = (
    <IconTip label={label} shortcut={sendHint}>
      <Button
        type="submit"
        className={NO_RING}
        disabled={disabled}
        aria-keyshortcuts={sendAria}
      >
        {label}
      </Button>
    </IconTip>
  )
  if (!onLater) return send
  return (
    <ButtonGroup>
      {send}
      <ButtonGroupSeparator />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            className={NO_RING}
            disabled={disabled}
            aria-label={t.sendLater}
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              strokeWidth={2}
              aria-hidden="true"
              className="transition-transform duration-200 ease-out group-aria-expanded/button:rotate-180 motion-reduce:transition-none"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side="top"
          sideOffset={6}
          className="min-w-44 p-1"
        >
          <DropdownMenuItem
            className="min-h-7 gap-2.5 rounded-lg px-2 py-1 text-[13px]"
            onSelect={onLater}
          >
            <HugeiconsIcon
              icon={AlarmClockIcon}
              strokeWidth={1.75}
              aria-hidden="true"
              className="size-3.5"
            />
            {t.sendLater}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}
