// Bundle the already-built Rust/GPUI executable using the installer conventions
// of 0.2.x. Nothing from the old UI is compiled or launched.
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"

process.chdir(fileURLToPath(new URL("../../", import.meta.url)))
const [target, outDir] = process.argv.slice(2)
const version = JSON.parse(readFileSync("package.json", "utf8")).version
const cargo = readFileSync("native/Cargo.toml", "utf8")
assert.equal(cargo.match(/^version = "([^"]+)"/m)[1], version)
const { GITHUB_REF_TYPE, GITHUB_REF_NAME, TAURI_SIGNING_PRIVATE_KEY } =
  process.env
if (GITHUB_REF_TYPE === "tag")
  assert.equal(GITHUB_REF_NAME, `capture-v${version}`)
assert.ok(TAURI_SIGNING_PRIVATE_KEY, "Missing update signing key")
const mac = process.platform === "darwin"
const ext = mac ? "" : ".exe"
const filename = {
  "aarch64-apple-darwin": "mac-apple-silicon",
  "x86_64-apple-darwin": "mac-intel",
  "x86_64-pc-windows-msvc": "windows-setup",
}[target]
assert.ok(filename)
const asset = "Even-vastleggen-" + filename
const out = resolve(outDir)
mkdirSync(out, { recursive: true })
const staging = resolve("native/target/installer")
const release = join(staging, target, "release")
rmSync(release, { recursive: true, force: true })
mkdirSync(release, { recursive: true })
copyFileSync(
  `native/target/${target}/release/even-vastleggen-native${ext}`,
  join(release, "even-vastleggen" + ext)
)
const config = {
  version,
  bundle: { windows: { webviewInstallMode: { type: "skip" } } },
}
const args = [
  "bundle",
  "--ci",
  "--no-binary-patching",
  "--target",
  target,
  "-b",
  mac ? "app,dmg" : "nsis",
  "--config",
  JSON.stringify(config),
]
if (mac) {
  args.push("--config", "src-tauri/tauri.macos-release.conf.json")
  assert.ok(
    process.env.APPLE_CERTIFICATE &&
      process.env.APPLE_SIGNING_IDENTITY &&
      process.env.APPLE_API_KEY_PATH,
    "Missing Apple signing configuration"
  )
  writeFileSync(
    "src-tauri/Info.plist",
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>LSUIElement</key><true/></dict></plist>`,
    { flag: "wx" }
  )
}
try {
  execFileSync(
    process.execPath,
    ["node_modules/@tauri-apps/cli/tauri.js", ...args],
    { stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: staging } }
  )
} finally {
  if (mac) rmSync("src-tauri/Info.plist")
}
function find(dir, suffix) {
  const folder = join(release, "bundle", dir)
  const files = readdirSync(folder).filter((name) => name.endsWith(suffix))
  assert.equal(files.length, 1, `Expected one ${suffix} in ${dir}`)
  return join(folder, files[0])
}
if (mac) {
  const app = find("macos", ".app")
  execFileSync(
    "codesign",
    [
      "--verify",
      "--strict",
      "--deep",
      "-R",
      '=identifier "nl.jornboerema.vastleggen" and anchor apple generic and certificate leaf[subject.OU] = "V3BNY54367" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
      app,
    ],
    { stdio: "inherit" }
  )
  execFileSync("xcrun", ["stapler", "validate", app], { stdio: "inherit" })
  execFileSync("lipo", [
    "-verify_arch",
    target.startsWith("aarch64") ? "arm64" : "x86_64",
    join(app, "Contents/MacOS/even-vastleggen"),
  ])
  copyFileSync(find("dmg", ".dmg"), join(out, asset + ".dmg"))
}
const file = mac ? find("macos", ".app.tar.gz") : find("nsis", "-setup.exe")
for (const suffix of ["", ".sig"])
  copyFileSync(
    file + suffix,
    join(out, asset + (mac ? ".app.tar.gz" : ".exe") + suffix)
  )
