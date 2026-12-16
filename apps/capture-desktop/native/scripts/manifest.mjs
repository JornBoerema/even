// Both the Tauri 0.2.x updater and the native client consume this release.
import { execFileSync } from "node:child_process"
import { readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
const root = fileURLToPath(new URL("../../", import.meta.url))
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
assert.match(version, /^\d+\.\d+\.\d+$/)
const path = process.argv[2]
const platforms = {}
for (const [platform, basename] of Object.entries({
  "darwin-aarch64": "mac-apple-silicon",
  "darwin-x86_64": "mac-intel",
  "windows-x86_64": "windows-setup",
})) {
  const mac = platform.startsWith("darwin")
  const asset = "Even-vastleggen-" + basename
  const name = asset + (mac ? ".app.tar.gz" : ".exe")
  for (const file of mac ? [name, asset + ".dmg"] : [name])
    assert.ok(statSync(join(path, file)).size > 1000000)
  const signature = readFileSync(join(path, name + ".sig"), "utf8").trim()
  const url = `https://github.com/JornBoerema/even/releases/download/capture-v${version}/${name}`
  platforms[platform] = platforms[platform + (mac ? "-app" : "-nsis")] = {
    url,
    signature,
  }
}
const manifest = join(path, "latest.json")
writeFileSync(
  manifest,
  JSON.stringify(
    {
      version,
      notes: "Even vastleggen " + version,
      pub_date: new Date().toISOString(),
      platforms,
    },
    null,
    2
  ) + "\n"
)
execFileSync(process.execPath, [
  join(root, "node_modules/@tauri-apps/cli/tauri.js"),
  "signer",
  "sign",
  "--app-version",
  version,
  manifest,
])
