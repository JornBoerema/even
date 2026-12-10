import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type { MailScreenerRule, MailSenderView } from "@even/mail-core/types"
import { api, errorText } from "@/lib/api"
import { MESSAGES_KEY, SCREENER_KEY, UNREAD_KEY } from "@/lib/mail"
import { useI18n } from "@/i18n"

const RULES_KEY = [...SCREENER_KEY, "rules"]

type Waiting = { senders: MailSenderView[] }

/** Who waits in the screener, newest first, for one mailbox or all. */
export function useScreenerList(accountId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...SCREENER_KEY, "waiting", accountId],
    queryFn: () => api<Waiting>(`/api/mail/screener${accountId ? `?account=${encodeURIComponent(accountId)}` : ""}`),
    enabled,
    staleTime: 30_000,
  })
}

/** Everyone let in or blocked so far, for the settings. */
export function useScreenerRules(enabled: boolean) {
  return useQuery({
    queryKey: RULES_KEY,
    queryFn: () => api<{ rules: MailScreenerRule[] }>("/api/mail/screener/rules"),
    enabled,
  })
}

type Decision = "allowed" | "blocked" | "forget"

const send = (email: string, decision: Decision) =>
  api<{ handled: number; remaining: number }>("/api/mail/screener/decision", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, decision }),
  })

/**
 * Lets a sender in, blocks them, or takes a decision back. Blocking also puts
 * away what they sent, in rounds the API can finish in time. The sender leaves
 * the list at once; a failure brings them back.
 */
export function useScreenerDecision() {
  const queryClient = useQueryClient()
  const t = useI18n().t.screener
  const settle = () => {
    void queryClient.invalidateQueries({ queryKey: SCREENER_KEY })
    void queryClient.invalidateQueries({ queryKey: MESSAGES_KEY })
    void queryClient.invalidateQueries({ queryKey: UNREAD_KEY })
  }
  const decide = useMutation({
    mutationFn: async ({ sender, decision }: { sender: Pick<MailSenderView, "email" | "name">; decision: Decision }) => {
      for (;;) {
        const round = await send(sender.email, decision)
        if (round.remaining === 0) return
        // A round that got nowhere won't do better next time; the block itself stands.
        if (round.handled === 0) throw new Error(t.stopped)
      }
    },
    onMutate: async ({ sender }) => {
      await queryClient.cancelQueries({ queryKey: SCREENER_KEY })
      for (const [key, data] of queryClient.getQueriesData<Waiting>({ queryKey: [...SCREENER_KEY, "waiting"] }))
        if (data) queryClient.setQueryData<Waiting>(key, { senders: data.senders.filter((item) => item.email !== sender.email) })
    },
    onSuccess: (_, { sender, decision }) => {
      if (decision === "forget") return
      const name = sender.name ?? sender.email
      toast.success(decision === "allowed" ? t.allowed(name) : t.blocked(name), {
        action: { label: t.undo, onClick: () => decide.mutate({ sender, decision: "forget" }) },
      })
    },
    onError: (error) => toast.error(errorText(error)),
    onSettled: settle,
  })
  return decide
}
