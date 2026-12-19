// Makes the files of a release for one kind of Mac, in target/release-files:
//   Even-inloggen-<mac>.dmg              to install from
//   Even-inloggen-<mac>.app.tar.gz(.sig) what running apps update to
//
//   node apps/vault-desktop/scripts/package.mjs aarch64-apple-darwin
//
// Runs in .github/workflows/release.yml with the Apple certificate and the update
// key. With EVEN_UNNOTARIZED=1 it signs ad hoc and skips Apple, to try the rest
// of the way on this computer (scripts/update-test.sh).
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { signUpdate, version } from "./release-files.mjs"

process.chdir(fileURLToPath(new URL("..", import.meta.url)))
const [target] = process.argv.slice(2)
const mac = { "aarch64-apple-darwin": "mac-apple-silicon", "x86_64-apple-darwin": "mac-intel" }[target]
assert.ok(mac, `Not a Mac this app is built for: ${target}`)
const trial = process.env.EVEN_UNNOTARIZED === "1"
const run = (command, args, env = {}) => execFileSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } })
const read = (command, args) => execFileSync(command, args, { encoding: "utf8" })

const APP = "Even inloggen.app"
const folder = `target/bundle/${target}`
const app = join(folder, APP)
const out = "target/release-files"
const name = `Even-inloggen-${mac}`
const temporary = mkdtempSync(join(tmpdir(), "even-inloggen-"))
mkdirSync(out, { recursive: true })

/** The certificate in a keychain of its own, for this run only. Only on a machine that is thrown away after it. */
function importCertificate() {
  const { APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY } = process.env
  assert.ok(process.env.CI, "Importing the certificate changes the keychains: only in CI")
  assert.ok(APPLE_CERTIFICATE && APPLE_CERTIFICATE_PASSWORD && APPLE_SIGNING_IDENTITY, "Missing the Apple certificate")
  const certificate = join(temporary, "certificate.p12")
  const keychain = join(temporary, "signing.keychain-db")
  const password = randomBytes(24).toString("hex")
  writeFileSync(certificate, Buffer.from(APPLE_CERTIFICATE, "base64"), { mode: 0o600 })
  // Not through run(): a failing command would print its arguments, passwords and all.
  const security = (...args) => {
    try {
      return execFileSync("security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    } catch {
      throw new Error(`security ${args[0]} failed`)
    }
  }
  security("create-keychain", "-p", password, keychain)
  security("set-keychain-settings", "-lut", "3600", keychain)
  security("unlock-keychain", "-p", password, keychain)
  security("import", certificate, "-k", keychain, "-P", APPLE_CERTIFICATE_PASSWORD, "-T", "/usr/bin/codesign")
  security("set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", password, keychain)
  const known = security("list-keychains", "-d", "user").split("\n").map((line) => line.trim().replaceAll('"', "")).filter(Boolean)
  security("list-keychains", "-d", "user", "-s", keychain, ...known)
  rmSync(certificate)
  return APPLE_SIGNING_IDENTITY
}

/** Apple looks the app over and says it is fine; the answer is stapled to it, so it opens offline too. */
function notarize() {
  const { APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_P8 } = process.env
  assert.ok(APPLE_API_KEY && APPLE_API_ISSUER && APPLE_API_KEY_P8, "Missing the App Store Connect key")
  const key = join(temporary, "AuthKey.p8")
  const zip = join(temporary, "app.zip")
  writeFileSync(key, APPLE_API_KEY_P8, { mode: 0o600 })
  run("ditto", ["-c", "-k", "--keepParent", app, zip])
  const access = ["--key", key, "--key-id", APPLE_API_KEY, "--issuer", APPLE_API_ISSUER]
  const answer = JSON.parse(read("xcrun", ["notarytool", "submit", zip, ...access, "--wait", "--timeout", "30m", "--output-format", "json"]))
  if (answer.status !== "Accepted") {
    run("xcrun", ["notarytool", "log", answer.id, ...access])
    throw new Error(`Apple answered: ${answer.status}`)
  }
  run("xcrun", ["stapler", "staple", app])
  run("xcrun", ["stapler", "validate", app])
  run("spctl", ["-a", "-vv", "-t", "exec", app])
}

try {
  const identity = trial ? "" : importCertificate()
  run("sh", ["scripts/bundle.sh"], { EVEN_TARGET: target, EVEN_FEATURES: "official", EVEN_CODESIGN_IDENTITY: identity })
  run("lipo", [join(app, "Contents/MacOS/even-inloggen"), "-verify_arch", target.startsWith("aarch64") ? "arm64" : "x86_64"])
  if (!trial) notarize()

  // What a person installs from: the app, and where to drag it.
  const disk = join(temporary, "disk")
  mkdirSync(disk)
  run("ditto", [app, join(disk, APP)])
  symlinkSync("/Applications", join(disk, "Applications"))
  const image = join(out, `${name}.dmg`)
  run("hdiutil", ["create", "-quiet", "-ov", "-volname", "Even inloggen", "-srcfolder", disk, "-format", "UDZO", image])
  if (!trial) run("codesign", ["--timestamp", "-s", identity, image])

  // What a running app takes: only files and folders, without the Mac's own "._" ones.
  const archive = join(out, `${name}.app.tar.gz`)
  run("tar", ["--no-xattrs", "--no-mac-metadata", "-czf", archive, "-C", folder, APP], { COPYFILE_DISABLE: "1" })
  signUpdate(archive)
  console.log(`${name} ${version}`)
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
