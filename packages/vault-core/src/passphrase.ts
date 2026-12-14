import { randomBelow } from "./generator"
import { WORDS } from "./wordlist"

/**
 * A master password a person can remember and type: random words, each drawn evenly
 * from the wordlist. Five words are about 64 bits, six about 77; behind the slow key
 * derivation either is far out of reach of guessing.
 */
export function generatePassphrase(words = 5) {
  if (!Number.isInteger(words) || words < 4 || words > 12) throw new Error("Out of range")
  return Array.from({ length: words }, () => WORDS[randomBelow(WORDS.length)]).join("-")
}

export const passphraseBits = (words: number) => Math.floor(words * Math.log2(WORDS.length))
