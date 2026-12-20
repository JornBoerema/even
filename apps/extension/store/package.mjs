// Makes the zip for the Chrome Web Store: store/Even-inloggen-store.zip (not in git).
//   pnpm --filter @even/extension package:store
// It is the same extension as the zip on the download page, without the pinned
// key: the store signs with its own and refuses a package that brings one.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const zip = fileURLToPath(new URL("Even-inloggen-store.zip", import.meta.url))
const out = mkdtempSync(join(tmpdir(), "even-store-"))
try {
  const run = (command, args, options) => execFileSync(command, args, { stdio: "inherit", ...options })
  run("pnpm", ["exec", "tsc", "--noEmit", "-p", "tsconfig.app.json"], { cwd: root })
  run("pnpm", ["exec", "vite", "build", "--outDir", out, "--emptyOutDir"], { cwd: root, env: { ...process.env, EXTENSION_STORE: "1" } })
  const { key, version } = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))
  if (key) throw new Error("The build still has the pinned key.")
  rmSync(zip, { force: true })
  // The manifest lies at the top of the zip: the store looks nowhere else.
  run("zip", ["-qrX", zip, "."], { cwd: out })
  console.log(`${zip} (${version})`)
} finally {
  rmSync(out, { recursive: true, force: true })
}
