import { File01Icon, InboxIcon, PencilEdit02Icon, Settings01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"
import { MAIL_FOLDERS } from "@even/mail-core/types"
import { useSearchCommands, type SearchCommand } from "@even/ui/components/shell-search"
import { AccountDot } from "@/components/account-dot"
import { FOLDER_ICONS, type MailNavigation } from "@/components/sidebar"
import { useI18n } from "@/i18n"

const icon = (svg: IconSvgElement) => <HugeiconsIcon icon={svg} strokeWidth={2} aria-hidden="true" />

/** Mail's places in the shell's search: a new message, the folders, each mailbox, the settings. */
export function useMailSearchCommands(navigation: MailNavigation) {
  const { t } = useI18n()
  const commands: SearchCommand[] = [
    { id: "compose", label: t.spotlight.newMessage, icon: icon(PencilEdit02Icon), run: navigation.onCompose },
    {
      id: "inbox",
      label: t.spotlight.allMailboxes,
      icon: icon(InboxIcon),
      current: navigation.view === "inbox" && !navigation.accountId,
      run: () => navigation.onSelectAccount(""),
    },
    {
      id: "drafts",
      label: t.spotlight.drafts,
      icon: icon(File01Icon),
      current: navigation.view === "drafts",
      run: navigation.onSelectDrafts,
    },
    ...MAIL_FOLDERS.map((folder) => ({
      id: `folder-${folder}`,
      label: t.folders[folder],
      icon: icon(FOLDER_ICONS[folder]),
      current: navigation.view === folder,
      run: () => navigation.onSelectFolder(folder),
    })),
    ...navigation.accounts.map((account) => ({
      id: `mailbox-${account.id}`,
      label: account.email,
      icon: (
        <span className="flex size-4 items-center justify-center">
          <AccountDot color={account.color} />
        </span>
      ),
      current: navigation.view === "inbox" && navigation.accountId === account.id,
      run: () => navigation.onSelectAccount(account.id),
    })),
    { id: "settings", label: t.spotlight.settings, icon: icon(Settings01Icon), run: navigation.onSettings },
  ]
  useSearchCommands("mail", commands)
}
