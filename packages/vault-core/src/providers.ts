/**
 * The services a site lets you sign in with: "Sign in with Google". A login keeps
 * which one it was, so there is no second account made with another by mistake.
 * The same list as PROVIDERS in apps/vault-desktop/core/src/items.rs.
 */
export const PROVIDERS = [
  { key: "google", name: "Google", hosts: ["accounts.google.com"] },
  { key: "apple", name: "Apple", hosts: ["appleid.apple.com", "account.apple.com"] },
  { key: "microsoft", name: "Microsoft", hosts: ["login.microsoftonline.com", "login.live.com", "login.microsoft.com"] },
  { key: "github", name: "GitHub", hosts: ["github.com"] },
  { key: "facebook", name: "Facebook", hosts: ["facebook.com"] },
  { key: "linkedin", name: "LinkedIn", hosts: ["linkedin.com"] },
  { key: "x", name: "X", hosts: ["x.com", "twitter.com"] },
  { key: "gitlab", name: "GitLab", hosts: ["gitlab.com"] },
  { key: "discord", name: "Discord", hosts: ["discord.com"] },
  { key: "slack", name: "Slack", hosts: ["slack.com"] },
  { key: "amazon", name: "Amazon", hosts: ["amazon.com"] },
  { key: "paypal", name: "PayPal", hosts: ["paypal.com"] },
] as const satisfies { key: string; name: string; hosts: string[] }[]

export type ProviderKey = (typeof PROVIDERS)[number]["key"]

export const isProvider = (key: unknown): key is ProviderKey => PROVIDERS.some((provider) => provider.key === key)

/** What a provider is called; one this version doesn't know is called what it was saved as. */
export const providerName = (key: string) => PROVIDERS.find((provider) => provider.key === key)?.name ?? key

const within = (host: string, parent: string) => host === parent || host.endsWith(`.${parent}`)

/** Whether a host is the provider's own. There its name on a button means something else. */
export const ownHost = (key: ProviderKey, host: string) =>
  PROVIDERS.some((provider) => provider.key === key && (provider.hosts.some((own) => within(host, own)) || within(host, `${key}.com`)))
