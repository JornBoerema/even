import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { cn } from "@even/ui/lib/utils"
import { api } from "@/lib/api"

/** A stable number for an address, so a person keeps their colour everywhere. */
function hueOf(email: string) {
  let hash = 0
  for (const char of email.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 360
}

/** "Jorn Boerema" → "JB", "jorn | Daize" → "JD", no name → the address's first letter. */
function initialsOf(name: string | null, email: string) {
  const words = (name ?? "").split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const letters = words.length > 1 ? [words[0], words.at(-1)] : words.length === 1 ? [words[0]] : [email]
  return letters.map((word) => word?.charAt(0) ?? "").join("").toUpperCase()
}

/**
 * A brand's own logo, as Gmail shows it (BIMI), looked up by the API from the
 * domain alone. Null for people and for brands without one.
 */
function useSenderLogo(email: string) {
  const domain = email.split("@")[1]?.trim().toLowerCase() ?? ""
  return useQuery({
    queryKey: ["sender-logo", domain],
    queryFn: () =>
      // The API lets the browser keep the answer for a week.
      api<{ logo: string | null }>(`/api/mail/sender-logo?domain=${encodeURIComponent(domain)}`, { cache: "default" }),
    enabled: domain.includes("."),
    select: (data) => data.logo,
    staleTime: Infinity,
    gcTime: 60 * 60 * 1000,
    retry: false,
    refetchOnWindowFocus: false,
  }).data
}

/**
 * The sender's logo when their domain publishes one, otherwise initials on a
 * colour from the address. No personal photos: those would need another Google
 * permission, or send contacts' addresses to a service like Gravatar.
 */
export function ContactAvatar({ name, email, className }: { name: string | null; email: string; className?: string }) {
  const logo = useSenderLogo(email)
  const [broken, setBroken] = useState<string | null>(null)
  if (logo && broken !== logo)
    return (
      <img
        src={logo}
        alt=""
        aria-hidden="true"
        draggable={false}
        onError={() => setBroken(logo)}
        className={cn("size-7 shrink-0 rounded-full bg-white object-cover", className)}
      />
    )
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white",
        className
      )}
      style={{ background: `oklch(0.6 0.12 ${hueOf(email)})` }}
    >
      {initialsOf(name, email)}
    </span>
  )
}
