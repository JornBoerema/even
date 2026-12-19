// Writes the list running apps read (latest.json, signed) beside the files of a
// release, once those for both kinds of Mac are there:
//   node apps/vault-desktop/scripts/manifest.mjs <folder>
import assert from "node:assert/strict"
import { readFileSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { signUpdate, version } from "./release-files.mjs"

const folder = resolve(process.argv[2])
const platforms = {}
for (const [platform, mac] of [["darwin-aarch64", "mac-apple-silicon"], ["darwin-x86_64", "mac-intel"]]) {
  const name = `Even-inloggen-${mac}`
  for (const file of [`${name}.dmg`, `${name}.app.tar.gz`]) assert.ok(statSync(join(folder, file)).size > 1_000_000, `${file} is too small`)
  platforms[platform] = {
    url: `https://github.com/JornBoerema/even/releases/download/inloggen-v${version}/${name}.app.tar.gz`,
    signature: readFileSync(join(folder, `${name}.app.tar.gz.sig`), "utf8").trim(),
  }
}
const list = join(folder, "latest.json")
writeFileSync(list, JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2) + "\n")
signUpdate(list)
