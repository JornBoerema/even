import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, errorText } from "@/lib/api"

/** A mailbox Evi may read or not, and how much of it is read. */
export type EviMailbox = { accountId: string; email: string; enabled: boolean; total: number; indexed: number }

const KEY = ["mail-evi-index"]

/** Evi reads a mailbox in the background: while it does, the numbers are fetched again now and then. */
export function useEviMailboxes() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => api<{ mailboxes: EviMailbox[] }>("/api/mail/evi-index").then((body) => body.mailboxes),
    refetchInterval: (query) =>
      query.state.data?.some((mailbox) => mailbox.enabled && mailbox.indexed < mailbox.total) ? 4000 : false,
  })
}

export function useSetEviMailbox() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ accountId, enabled }: { accountId: string; enabled: boolean }) =>
      api(`/api/mail/accounts/${accountId}/evi-index`, { method: "PUT", body: JSON.stringify({ enabled }) }),
    onMutate: ({ accountId, enabled }) => {
      client.setQueryData<EviMailbox[]>(KEY, (mailboxes) =>
        mailboxes?.map((mailbox) =>
          mailbox.accountId === accountId ? { ...mailbox, enabled, indexed: enabled ? mailbox.indexed : 0 } : mailbox
        )
      )
    },
    onError: (error) => toast.error(errorText(error)),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  })
}
