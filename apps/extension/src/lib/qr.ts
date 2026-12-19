import decodeQR, { type FinderPoints } from "qr/decode.js"

/**
 * Reads the QR code a site shows when you switch two-factor on, from a picture of
 * the tab in front. The picture is taken when you ask for it, read here, and gone
 * when this returns: it is not stored and goes nowhere.
 */

export type Scan =
  | { ok: true; text: string }
  /** `none`: no QR code in sight. `other`: one that isn't for two-factor. `cant`: this page may not be looked at. */
  | { ok: false; reason: "none" | "other" | "cant" }

type Pixels = { width: number; height: number; data: Uint8ClampedArray }

/** A page may show more codes than one, such as where to get an authenticator app. */
const MOST_CODES = 8

const forTwoFactor = (text: string) => /^otpauth(-migration)?:\/\//i.test(text.trim())

/** The two-factor code among the QR codes in the picture. Paints over what it has read. */
export function readQr(pixels: Pixels): Scan {
  let other = false
  for (let round = 0; round < MOST_CODES; round++) {
    let where: FinderPoints | null = null
    let text: string
    try {
      text = decodeQR(pixels, { effort: Infinity, timeLimit: 2000, pointsOnDetect: (points) => (where = points) })
    } catch {
      break
    }
    if (forTwoFactor(text)) return { ok: true, text: text.trim() }
    other = true
    if (!where) break
    const box = (where as FinderPoints).boundingBox
    const left = Math.max(0, Math.floor(box.x))
    const right = Math.min(pixels.width, Math.ceil(box.x + box.width))
    const bottom = Math.min(pixels.height, Math.ceil(box.y + box.height))
    for (let y = Math.max(0, Math.floor(box.y)); y < bottom; y++) pixels.data.fill(255, (y * pixels.width + left) * 4, (y * pixels.width + right) * 4)
  }
  return { ok: false, reason: other ? "other" : "none" }
}

/** Looks at the tab the popup was opened on; opening it is what allows this. */
export async function scanTab(): Promise<Scan> {
  try {
    const picture = new Image()
    picture.src = await chrome.tabs.captureVisibleTab({ format: "png" })
    await picture.decode()
    const canvas = document.createElement("canvas")
    canvas.width = picture.naturalWidth
    canvas.height = picture.naturalHeight
    const context = canvas.getContext("2d", { willReadFrequently: true })!
    context.drawImage(picture, 0, 0)
    return readQr(context.getImageData(0, 0, canvas.width, canvas.height))
  } catch {
    return { ok: false, reason: "cant" }
  }
}
