import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import type {
  BookingLinkInput,
  BookingLinkView,
  BookingPage,
  BookingRequest,
  BookingView,
} from "@even/mail-core/booking"
import { api, errorText } from "./api"

const LINKS_KEY = ["plan", "links"]

/** The person's booking links in this organization. */
export function useBookingLinks(enabled = true) {
  return useQuery({
    queryKey: LINKS_KEY,
    queryFn: () => api<{ links: BookingLinkView[] }>("/api/plan/links"),
    enabled,
    staleTime: 5 * 60_000,
  })
}

export function useBookingLinkActions() {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: LINKS_KEY })
  const save = useMutation({
    mutationFn: ({ id, ...input }: BookingLinkInput & { id?: string }) =>
      api<{ link: BookingLinkView }>(id ? `/api/plan/links/${encodeURIComponent(id)}` : "/api/plan/links", {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/plan/links/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorText(error)),
  })
  return { save, remove }
}

// ─── The page itself: no session, anyone with the link ──────────────────────

export function useBookingPage(slug: string) {
  return useQuery({
    queryKey: ["book", slug],
    queryFn: () => api<BookingPage>(`/api/book/${encodeURIComponent(slug)}`),
    retry: false,
  })
}

/** The times still free in [from, to), read again every minute while the page is open. */
export function useBookingSlots(slug: string, from: Date, to: Date, enabled: boolean) {
  return useQuery({
    queryKey: ["book", slug, "slots", from.toISOString(), to.toISOString()],
    queryFn: () => {
      const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
      return api<{ slots: string[] }>(`/api/book/${encodeURIComponent(slug)}/slots?${params}`)
    },
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
}

export function useBook(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (request: BookingRequest) =>
      api<{ token: string }>(`/api/book/${encodeURIComponent(slug)}`, { method: "POST", body: JSON.stringify(request) }),
    // Taken or not, the times on the page are no longer what they were.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["book", slug, "slots"] }),
  })
}

export function useBooking(token: string) {
  return useQuery({
    queryKey: ["booking", token],
    queryFn: () => api<BookingView>(`/api/book/appointments/${encodeURIComponent(token)}`),
    retry: false,
  })
}

export function useCancelBooking(token: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api(`/api/book/appointments/${encodeURIComponent(token)}/cancel`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["booking", token] }),
  })
}
