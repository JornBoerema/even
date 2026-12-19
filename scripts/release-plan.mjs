// What a release puts live, for .github/workflows/release.yml. Prints for $GITHUB_OUTPUT:
//   api=<Vercel project id, or nothing>
//   web=<matrix JSON of the web apps>
//   trigger=<true, or nothing>      the Trigger.dev tasks
//   desktop=<version, or nothing>   Even, the desktop app, when that version isn't out yet
//   inloggen=<version, or nothing>  Even inloggen, likewise
//   release=<N>                     of release-vN, built into the web app
//
//   node scripts/release-plan.mjs affected   what changed since the previous release (everything, if there is none)
//   node scripts/release-plan.mjs all
//   node scripts/release-plan.mjs @even/app-web,@even/api,trigger
import { readFileSync } from "node:fs"
import { DESKTOP, INLOGGEN, WEB_APPS, inloggenVersion, affectedSince, releaseNumber, releaseTags, run, triggerChanged } from "./release-apps.mjs"

/** The release before this one: the newest release tag that isn't the commit itself. */
function previousTag() {
  const head = run("git", ["rev-parse", "HEAD"])
  return releaseTags({ merged: true }).find((tag) => run("git", ["rev-list", "-n", "1", tag]) !== head) ?? null
}

function chosen(choice) {
  if (choice === "all") return [...Object.keys(WEB_APPS), "trigger"]
  if (choice !== "affected") {
    const names = choice.split(",").map((name) => name.trim()).filter(Boolean)
    const unknown = names.filter((name) => !(name in WEB_APPS) && name !== "trigger")
    if (unknown.length) throw new Error(`Not a web app: ${unknown.join(", ")}`)
    return names
  }
  const base = previousTag()
  if (!base) return [...Object.keys(WEB_APPS), "trigger"]
  console.error(`Changed since ${base}:`)
  const affected = affectedSince(base)
  return [...affected.filter((name) => name in WEB_APPS), ...(triggerChanged(base, affected) ? ["trigger"] : [])]
}

/**
 * The version of a desktop app in this commit, unless running apps are already
 * offered it. Asked of the update manifest itself, not of a tag, so a build that
 * failed halfway is picked up again by the next run.
 */
async function toBuild(version, updatesTag) {
  const repo =
    process.env.GITHUB_REPOSITORY ?? run("git", ["remote", "get-url", "origin"]).replace(/^.*github\.com[:/]/, "").replace(/\.git$/, "")
  const response = await fetch(`https://github.com/${repo}/releases/download/${updatesTag}/latest.json`)
  if (response.status === 404) return version
  if (!response.ok) throw new Error(`Could not read the update manifest of ${updatesTag}: ${response.status}`)
  return (await response.json()).version === version ? "" : version
}

const apps = chosen(process.argv[2] ?? "affected")
const desktop = await toBuild(JSON.parse(readFileSync(DESKTOP.config, "utf8")).version, "even-updates")
const inloggen = await toBuild(inloggenVersion(readFileSync(INLOGGEN.config, "utf8")), INLOGGEN.updatesTag)
console.error([...apps, ...(desktop ? [`Even ${desktop}`] : []), ...(inloggen ? [`Even inloggen ${inloggen}`] : [])].join("\n") || "nothing")

const tag = process.env.GITHUB_REF_NAME ?? ""
const web = apps
  .filter((name) => name in WEB_APPS && name !== "@even/api")
  .map((name) => ({ package: name, project: WEB_APPS[name] }))
console.log(`api=${apps.includes("@even/api") ? WEB_APPS["@even/api"] : ""}`)
console.log(`web=${JSON.stringify(web)}`)
console.log(`trigger=${apps.includes("trigger") ? "true" : ""}`)
console.log(`desktop=${desktop}`)
console.log(`inloggen=${inloggen}`)
console.log(`release=${releaseNumber(releaseTags({ merged: true }).find((item) => item === tag) ?? releaseTags({ merged: true })[0] ?? "")}`)
