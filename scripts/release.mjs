// `pnpm release`: puts everything that changed live, in one go.
//
// Checks what changed since the previous release here first (typecheck, tests,
// build), applies new database migrations to production, gives Even (the
// desktop app) its next version when it changed, then pushes main and a new
// `release-vN` tag. The tag starts .github/workflows/release.yml, which
// deploys in order: Trigger.dev tasks, the API, the web apps, and builds Even
// and Even inloggen meanwhile, offered to running apps once the API they need is live.
//
//   pnpm release                         check, then release
//   pnpm release "with a calmer editor"  the same; the words end the desktop release's commit title
//   pnpm release --dry-run               only check, and say what would go live
//   pnpm release --desktop=0.2.0         give Even this version instead of the next patch
//   pnpm release --inloggen=0.2.0        the same for Even inloggen
//   pnpm release --no-desktop            leave Even as it is, though it changed
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import {
  DESKTOP,
  INLOGGEN,
  MIGRATIONS_PATH,
  TAG_PREFIX,
  triggerChanged,
  WEB_APPS,
  affectedSince,
  changedSince,
  inloggenVersion,
  releaseNumber,
  releaseTags,
  run,
} from "./release-apps.mjs"

const options = process.argv.slice(2).filter((argument) => argument.startsWith("--"))
const words = process.argv.slice(2).filter((argument) => !argument.startsWith("--")).join(" ").trim()
const dryRun = options.includes("--dry-run")
const desktopVersion = options.find((option) => option.startsWith("--desktop="))?.slice("--desktop=".length)
const inloggenChoice = options.find((option) => option.startsWith("--inloggen="))?.slice("--inloggen=".length)
const show = (command, args, env = {}) =>
  execFileSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } })
const fail = (message) => {
  console.error(`\n✗ ${message}`)
  process.exit(1)
}

if (run("git", ["status", "--porcelain"])) fail("Commit or stash your changes first: a release is made from main as committed.")
if (run("git", ["branch", "--show-current"]) !== "main") fail("Releases are made from main.")
run("git", ["fetch", "--tags", "--quiet", "origin"])
if (run("git", ["rev-list", "--count", "HEAD..origin/main"]) !== "0") fail("main is behind origin/main: pull first.")

const base = releaseTags()[0] ?? null
if (base && run("git", ["rev-list", "-n", "1", base]) === run("git", ["rev-parse", "HEAD"]))
  fail(`Nothing new since ${base}.`)

// What goes live.
const affected = base ? affectedSince(base) : [...Object.keys(WEB_APPS), DESKTOP.package]
const web = affected.filter((name) => name in WEB_APPS)
const trigger = triggerChanged(base, affected)
const migrations = base
  ? run("git", ["diff", "--name-only", "--diff-filter=A", base, "HEAD", "--", MIGRATIONS_PATH])
      .split("\n")
      .filter((file) => file.endsWith("migration.sql"))
      .map((file) => file.split("/").at(-2))
  : readdirSync(MIGRATIONS_PATH, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)

// Even gets a new version when it, or anything it is built from, changed since its last one.
const current = JSON.parse(readFileSync(DESKTOP.config, "utf8")).version
const desktopTag = `${DESKTOP.tagPrefix}${current}`
const desktopReleased = run("git", ["tag", "--list", desktopTag]) === desktopTag
const desktopChanged = !desktopReleased || affectedSince(desktopTag).includes(DESKTOP.package)
const nextPatch = (version) => version.replace(/\d+$/, (patch) => String(Number(patch) + 1))
// A version set by hand and not yet out goes as it is.
const desktop = options.includes("--no-desktop") || !desktopChanged ? null : (desktopVersion ?? (desktopReleased ? nextPatch(current) : current))
if (desktop && !/^\d+\.\d+\.\d+$/.test(desktop)) fail(`Not a version: ${desktop}`)

// Even inloggen the same way; a version that isn't out yet goes as it is.
const inloggenCurrent = inloggenVersion(readFileSync(INLOGGEN.config, "utf8"))
const inloggenTag = `${INLOGGEN.tagPrefix}${inloggenCurrent}`
const inloggenReleased = run("git", ["tag", "--list", inloggenTag]) === inloggenTag
const inloggen =
  inloggenReleased && !changedSince(inloggenTag, INLOGGEN.paths)
    ? null
    : (inloggenChoice ?? (inloggenReleased ? nextPatch(inloggenCurrent) : inloggenCurrent))
if (inloggen && !/^\d+\.\d+\.\d+$/.test(inloggen)) fail(`Not a version: ${inloggen}`)

const parts = [
  ...(migrations.length ? [`${migrations.length} database migration${migrations.length > 1 ? "s" : ""}`] : []),
  ...(trigger ? ["Trigger.dev tasks"] : []),
  ...web,
  ...(desktop ? [`Even ${desktop}`] : []),
  ...(inloggen ? [`Even inloggen ${inloggen}`] : []),
  // Its zip is built by every release; counted here so a change to it alone can go out.
  ...(affected.includes("@even/extension") ? ["the browser extension"] : []),
]
if (!parts.length) fail(`Nothing changed since ${base}. Nothing to put live.`)

console.log(`Changed since ${base ?? "the start"}: ${parts.join(", ")}\n`)
console.log("Checking: typecheck, tests and build of everything that changed…\n")
try {
  const filter = base ? ["--affected"] : []
  show("pnpm", ["turbo", "typecheck", "test", "build", ...filter, "--output-logs=errors-only"], base ? { TURBO_SCM_BASE: base } : {})
  // In Rust: turbo doesn't know its tests.
  if (inloggen) show("pnpm", ["test:inloggen"])
} catch {
  fail("The checks failed, so nothing went live.")
}

const next = `${TAG_PREFIX}${releaseNumber(base ?? "") + 1}`
if (dryRun) {
  console.log(`\n✓ All good. ${next} would put live: ${parts.join(", ")}`)
  if (migrations.length) console.log(`  Migrations: ${migrations.join(", ")}`)
  process.exit(0)
}

// The database first: what goes live after it may need the new tables and
// columns. Migrations only add (see apps/api/src/lib/clients.ts), so what is
// live now keeps working on them.
if (migrations.length) {
  console.log(`\nApplying to the production database: ${migrations.join(", ")}\n`)
  try {
    show("pnpm", ["db:deploy:prod"])
  } catch {
    fail("The migrations failed, so nothing went live.")
  }
}

const replace = (file, pattern, replacement) => {
  const text = readFileSync(file, "utf8")
  if (!pattern.test(text)) fail(`Could not find the version in ${file}.`)
  writeFileSync(file, text.replace(pattern, replacement))
}
const bumped = []
if (desktop && desktop !== current) {
  const version = /("version": ")[^"]+(")/
  replace(DESKTOP.config, version, `$1${desktop}$2`)
  replace("apps/desktop/package.json", version, `$1${desktop}$2`)
  replace("apps/desktop/src-tauri/Cargo.toml", /(\[package\]\nname = "even"\nversion = ")[^"]+(")/, `$1${desktop}$2`)
  replace("apps/desktop/src-tauri/Cargo.lock", /(\[\[package\]\]\nname = "even"\nversion = ")[^"]+(")/, `$1${desktop}$2`)
  bumped.push(`Even ${desktop}`)
}
if (inloggen && inloggen !== inloggenCurrent) {
  const version = /(name = "even-inloggen"\nversion = ")[^"]+(")/
  replace(INLOGGEN.config, version, `$1${inloggen}$2`)
  replace(INLOGGEN.lock, version, `$1${inloggen}$2`)
  bumped.push(`Even inloggen ${inloggen}`)
}
if (bumped.length)
  run("git", ["commit", "--quiet", "--all", "--message", `release(desktop): ${bumped.join(" and ")}${words ? `, ${words}` : ""}`])

run("git", ["tag", "-a", next, "-m", `Release ${next}: ${parts.join(", ")}`])
show("git", ["push", "--quiet", "origin", "main", next])
console.log(`\n✓ ${next} is on its way: ${parts.join(", ")}`)
console.log("  Follow it with: gh run watch $(gh run list --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId')")
