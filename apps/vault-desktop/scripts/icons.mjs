// Writes the Hugeicons the app uses as SVG files into assets/hi, the same
// signs as the web apps show. Run from the repository:
//   node apps/vault-desktop/scripts/icons.mjs
// A file is named after its icon in kebab case, without "Icon": square-lock-02.svg.
// Add a name to ICONS, run this, and use it with `theme::hi("…")`.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ICONS = [
  "Add01Icon",
  "Alert02Icon",
  "AmazonIcon",
  "ApiIcon",
  "AppleIcon",
  "ArrowDown01Icon",
  "ArrowLeft01Icon",
  "ArrowRight01Icon",
  "ArrowTurnBackwardIcon",
  "ArrowUpRight01Icon",
  "Calendar03Icon",
  "CallIcon",
  "Cancel01Icon",
  "Clock01Icon",
  "Copy01Icon",
  "CreditCardIcon",
  "Database01Icon",
  "Delete02Icon",
  "DiscordIcon",
  "Download04Icon",
  "Facebook01Icon",
  "FolderAddIcon",
  "GithubIcon",
  "GitlabIcon",
  "GoogleIcon",
  "GridViewIcon",
  "InformationCircleIcon",
  "Key01Icon",
  "Link04Icon",
  "Linkedin01Icon",
  "LinkSquare02Icon",
  "Loading03Icon",
  "LockPasswordIcon",
  "Login03Icon",
  "Logout01Icon",
  "MagicWand01Icon",
  "Mail01Icon",
  "MicrosoftIcon",
  "NewTwitterIcon",
  "Note01Icon",
  "PaintBoardIcon",
  "PaypalIcon",
  "PencilEdit02Icon",
  "PuzzleIcon",
  "QrCodeIcon",
  "Image01Icon",
  "RefreshIcon",
  "Search01Icon",
  "SecurityCheckIcon",
  "Share08Icon",
  "SlackIcon",
  "SortingAZ01Icon",
  "Settings01Icon",
  "SquareLock02Icon",
  "SquareUnlock02Icon",
  "StarIcon",
  "TextIcon",
  "Tick02Icon",
  "UserCircleIcon",
  "ViewIcon",
  "ViewOffIcon",
]

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, "../../..")
const require = createRequire(join(repo, "packages/ui/package.json"))
const icons = require("@hugeicons/core-free-icons")

const kebab = (name) =>
  name
    .replace(/Icon$/, "")
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/([A-Za-z])(\d)/g, "$1-$2")
    .replace(/(\d)([A-Za-z])/g, "$1-$2")
    .toLowerCase()
const attribute = (key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

const out = join(here, "../assets/hi")
mkdirSync(out, { recursive: true })
for (const file of readdirSync(out)) if (file.endsWith(".svg")) rmSync(join(out, file))
for (const name of ICONS) {
  const icon = icons[name]
  if (!Array.isArray(icon)) throw new Error(`No Hugeicon called ${name}`)
  const body = icon
    .map(([tag, attributes]) => {
      const pairs = Object.entries(attributes)
        .filter(([key]) => key !== "key")
        // The web draws them at 2 in the vault; the files carry that width.
        .map(([key, value]) => `${attribute(key)}="${key === "strokeWidth" ? "2" : value}"`)
      return `<${tag} ${pairs.join(" ")}/>`
    })
    .join("")
  writeFileSync(
    join(out, `${kebab(name)}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">${body}</svg>\n`
  )
}
console.log(`${ICONS.length} icons in assets/hi`)
