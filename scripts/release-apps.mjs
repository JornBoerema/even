import { execFileSync } from "node:child_process"

/** Each web app's package and the Vercel project it goes live in. */
export const WEB_APPS = {
  "@even/api": "prj_jTtXW7HKEV9KhiFi9Ql1rN1RBcFy", // jornboerema-api, api.jornboerema.nl
  "@even/app-web": "prj_vtns1l71QZ0WpuqeYHmSnnjNmYwF", // even-app, app.jornboerema.nl: the apps, signing in and the account
  "@even/home": "prj_m9FcwxCVCNdUHp28bWMG9r1ddhAV", // jornboerema, jornboerema.nl
  "@even/status": "prj_krds1UwqZcakfOLMViV9vgts45PG", // even-status, status.jornboerema.nl: the uptime page
}

/** A release is the tag release-vN. Until release-v60 they were web-vN, for the web apps only. */
export const TAG_PREFIX = "release-v"
const OLD_TAG_PREFIX = "web-v"

/** The Trigger.dev tasks: deployed when one of these changed, or anything the API is built from (see triggerChanged). */
export const TRIGGER_PATHS = ["apps/api/trigger", "apps/api/trigger.config.ts"]
/** Applied to the production database, before anything that needs them goes live. */
export const MIGRATIONS_PATH = "packages/db/prisma/migrations"
/** Even, the desktop app: where its version is written, and the tag each version gets. */
export const DESKTOP = { package: "@even/desktop", config: "apps/desktop/src-tauri/tauri.conf.json", tagPrefix: "even-v" }
/**
 * Even inloggen, the password manager: an app of its own in Rust, so turbo doesn't know it.
 * `paths` is all it is built from.
 */
export const INLOGGEN = {
  config: "apps/vault-desktop/Cargo.toml",
  lock: "apps/vault-desktop/Cargo.lock",
  tagPrefix: "inloggen-v",
  updatesTag: "inloggen-updates",
  paths: ["apps/vault-desktop", ":!apps/vault-desktop/README.md"],
}
/** Its version, from the text of its Cargo.toml. */
export const inloggenVersion = (toml) => /^version = "([^"]+)"$/m.exec(toml)[1]

export const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", ...options, env: { ...process.env, ...options.env } })?.trim?.() ?? ""

/** The number in release-v61 (and web-v59). */
export const releaseNumber = (tag) => Number(tag.replace(TAG_PREFIX, "").replace(OLD_TAG_PREFIX, "")) || 0

/** Every release so far, newest first; `merged` leaves out those not in HEAD's history. */
export function releaseTags({ merged = false } = {}) {
  const list = (prefix) =>
    run("git", ["tag", "--list", `${prefix}*`, ...(merged ? ["--merged", "HEAD"] : [])]).split("\n").filter(Boolean)
  return [...list(TAG_PREFIX), ...list(OLD_TAG_PREFIX)].sort((a, b) => releaseNumber(b) - releaseNumber(a))
}

/** Whether anything under these paths differs between the tag and HEAD. */
export function changedSince(base, paths) {
  if (!base) return true
  try {
    run("git", ["diff", "--quiet", base, "HEAD", "--", ...paths])
    return false
  } catch {
    return true
  }
}

/**
 * Whether the Trigger.dev tasks need deploying. They run the API's own code
 * (apps/api/src, @even/mail-core, @even/db…), so any change to @even/api counts,
 * not only the task files.
 */
export function triggerChanged(base, affected) {
  return changedSince(base, TRIGGER_PATHS) || affected.includes("@even/api")
}

/** The packages turbo counts as changed since the tag: their own files or anything they are built from. */
export function affectedSince(base) {
  const listed = JSON.parse(
    run("pnpm", ["-s", "turbo", "ls", "--affected", "--output=json"], {
      env: { TURBO_SCM_BASE: base, TURBO_SCM_HEAD: "HEAD" },
      stdio: ["ignore", "pipe", "ignore"],
    })
  )
  return listed.packages.items.map((item) => item.name)
}
