// The disk image a person installs from: the app, and where to drag it, in a
// window with a look of its own (assets/dmg, made with scripts/dmg-look.sh).
//
//   node apps/vault-desktop/scripts/disk-image.mjs "target/bundle/Even inloggen.app" out.dmg
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const NAME = "Even inloggen"
const look = (file) => fileURLToPath(new URL(`../assets/dmg/${file}`, import.meta.url))
const run = (command, args) => execFileSync(command, args, { stdio: ["ignore", "ignore", "inherit"] })
const UUID = /[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}/g

export function makeDiskImage(app, image) {
  assert.equal(basename(app), `${NAME}.app`, "The look goes by the app's name")
  const temporary = mkdtempSync(join(tmpdir(), "even-inloggen-disk-"))
  const [folder, disk, draft] = ["folder", "disk", "draft.dmg"].map((name) => join(temporary, name))
  let mounted = false
  try {
    mkdirSync(folder)
    mkdirSync(disk)
    run("ditto", [app, join(folder, `${NAME}.app`)])
    symlinkSync("/Applications", join(folder, "Applications"))
    copyFileSync(look("background.tiff"), join(folder, ".background.tiff"))
    run("hdiutil", ["create", "-quiet", "-volname", NAME, "-srcfolder", folder, "-fs", "HFS+", "-format", "UDRW", draft])

    // Finder only finds the picture when the look names this very disk, which got
    // its number just now: it goes in the place of the one the look was made on.
    run("hdiutil", ["attach", "-quiet", "-nobrowse", "-noautoopen", "-mountpoint", disk, draft])
    mounted = true
    const info = execFileSync("diskutil", ["info", disk], { encoding: "utf8" })
    const uuid = /Volume UUID:\s+([0-9A-F-]{36})/.exec(info)?.[1]
    assert.ok(uuid, "The disk image has no volume UUID")
    const layout = readFileSync(look("DS_Store"), "latin1")
    assert.equal(layout.match(UUID)?.length, 1, "The look should name one disk")
    writeFileSync(join(disk, ".DS_Store"), layout.replace(UUID, uuid), "latin1")
    run("hdiutil", ["detach", "-quiet", disk])
    mounted = false

    run("hdiutil", ["convert", "-quiet", "-ov", draft, "-format", "UDZO", "-o", image])
  } finally {
    if (mounted) run("hdiutil", ["detach", "-quiet", "-force", disk])
    rmSync(temporary, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [app, image] = process.argv.slice(2)
  assert.ok(app && image, "Which app, and where to?")
  makeDiskImage(resolve(app), resolve(image))
}
