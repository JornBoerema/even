// Safe to import from browsers: no Node APIs here.
//
// Split-off addresses: mail a mailbox receives on an address that isn't its own
// (a group, a distribution list, an alias) can be shown as a mailbox of its own.

import type { MailMessageData } from "./provider"

/** An address split off from the mailbox its mail arrives in. */
export type MailSplit = { id: string; email: string }

const same = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The split a message belongs to, or null when it stays in the mailbox itself.
 * Sent as the split address: the split's. Written to the split address and not
 * to the mailbox's own: the split's too. Everything else, such as mail the
 * owner sent to the group themselves, or mail that names both, stays put.
 */
export function splitOf(
  message: Pick<MailMessageData, "to" | "cc" | "fromEmail">,
  own: string,
  splits: MailSplit[]
): MailSplit | null {
  if (splits.length === 0) return null
  const sentAs = splits.find((split) => same(message.fromEmail, split.email))
  if (sentAs) return sentAs
  if (same(message.fromEmail, own)) return null
  const recipients = [...message.to.map((address) => address.email), ...(message.cc ?? [])]
  if (recipients.some((address) => same(address, own))) return null
  return splits.find((split) => recipients.some((address) => same(address, split.email))) ?? null
}

const ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/

/** A typed address, trimmed and lowercased, or null when it isn't one. */
export function normalizeAddress(value: string): string | null {
  const address = value.trim().toLowerCase()
  return address.length <= 320 && ADDRESS.test(address) ? address : null
}
