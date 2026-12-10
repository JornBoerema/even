import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type { Carrier, ShipmentStatus } from "@even/mail-core/shipments"
import type { MailShipmentView } from "@even/mail-core/types"
import { useBackgroundScan } from "@/lib/scan"
import { api, errorText } from "@/lib/api"
import { useI18n } from "@/i18n"
import { conversationUrl } from "@/lib/mail"

export const SHIPMENTS_KEY = ["mail-shipments"]

export const CARRIER_NAMES: Record<Carrier, string> = {
  postnl: "PostNL",
  dhl: "DHL",
  dpd: "DPD",
  gls: "GLS",
  ups: "UPS",
  budbee: "Budbee",
  trunkrs: "Trunkrs",
  dragonfly: "Dragonfly",
  amazon: "Amazon",
}

/** The colour of a status's dot: arrived, arriving, waiting for you, or in trouble. */
export const STATUS_TONE: Record<ShipmentStatus | "unknown", string> = {
  announced: "bg-muted-foreground/50",
  in_transit: "bg-sky-500",
  out_for_delivery: "bg-primary",
  pickup: "bg-violet-500",
  delivered: "bg-emerald-500",
  problem: "bg-destructive",
  unknown: "bg-muted-foreground/50",
}

/**
 * Parcels from shipping mail, straight from what is kept; shipping mail not
 * seen yet is read meanwhile, so `complete` false means more may follow.
 */
export function useShipments(enabled = true) {
  const complete = useBackgroundScan("/api/mail/shipments/scan", SHIPMENTS_KEY, enabled)
  const query = useQuery({
    queryKey: SHIPMENTS_KEY,
    queryFn: () => api<{ shipments: MailShipmentView[] }>("/api/mail/shipments"),
    enabled,
    staleTime: 60_000,
  })
  return { ...query, data: query.data && { ...query.data, complete } }
}

/** The parcel a conversation is about, for the card above it. */
export function useConversationShipment(threadId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["mail-shipment", threadId],
    queryFn: () => api<{ shipment: MailShipmentView | null }>(conversationUrl(threadId, "/shipment")),
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

type ShipmentAction = "remove" | "restore" | "delivered" | "undelivered"
const UNDO: Partial<Record<ShipmentAction, ShipmentAction>> = { remove: "restore", delivered: "undelivered" }

/**
 * Putting a parcel right by hand, for its whole delivery: off the list, or
 * marked as arrived. Both can be undone from the toast.
 */
export function useChangeShipment(threadId: string | undefined) {
  const queryClient = useQueryClient()
  const t = useI18n().t.parcels
  const change = useMutation({
    mutationFn: (action: ShipmentAction) =>
      api(`/api/mail/threads/${encodeURIComponent(threadId!)}/shipment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      }),
    onSuccess: (_, action) => {
      // Every conversation of the delivery may show it, so all cards are asked again.
      void queryClient.invalidateQueries({ queryKey: SHIPMENTS_KEY, exact: true })
      void queryClient.invalidateQueries({ queryKey: ["mail-shipment"] })
      const undo = UNDO[action]
      if (!undo) return
      toast.success(action === "remove" ? t.removed : t.markedDelivered, {
        action: { label: t.undo, onClick: () => change.mutate(undo) },
      })
    },
    onError: (error) => toast.error(errorText(error)),
  })
  return change
}
