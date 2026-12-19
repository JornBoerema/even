// What scripts/package.mjs and scripts/manifest.mjs share.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

/** The app's version, as Cargo.toml has it. */
export const version = /^version = "(\d+\.\d+\.\d+)"$/m.exec(readFileSync(new URL("../Cargo.toml", import.meta.url), "utf8"))?.[1]
assert.ok(version, "No version in Cargo.toml")

// The same tool and key as the other Even apps: apps/desktop brings the tool along.
const tauri = createRequire(new URL("../../desktop/package.json", import.meta.url)).resolve("@tauri-apps/cli/tauri.js")

/** Signs a file with the update key, bound to this version: writes `<file>.sig`. */
export function signUpdate(file) {
  assert.ok(process.env.TAURI_SIGNING_PRIVATE_KEY, "Missing the update key")
  execFileSync(process.execPath, [tauri, "signer", "sign", "--app-version", version, file], {
    stdio: ["ignore", "ignore", "inherit"],
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  })
}
