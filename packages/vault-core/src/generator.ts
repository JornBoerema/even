/** New passwords, from the system's random source, every character equally likely. */

export type GeneratorOptions = {
  length: number
  lower: boolean
  upper: boolean
  digits: boolean
  symbols: boolean
  /** Leaves out characters that look alike: 0 O o, 1 l I. */
  noLookalikes: boolean
}

export const GENERATOR_DEFAULTS: GeneratorOptions = {
  length: 24,
  lower: true,
  upper: true,
  digits: true,
  symbols: true,
  noLookalikes: false,
}

const SETS = {
  lower: "abcdefghijklmnopqrstuvwxyz",
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  digits: "0123456789",
  symbols: "!@#$%^&*-_=+?.,:;",
}
const LOOKALIKES = /[0Oo1lI]/g

/** A whole number below `max`, without the bias a plain remainder would give. */
export function randomBelow(max: number) {
  if (!Number.isInteger(max) || max < 1 || max > 0x100000000) throw new Error("Out of range")
  const limit = Math.floor(0x100000000 / max) * max
  const word = new Uint32Array(1)
  do crypto.getRandomValues(word)
  while (word[0] >= limit)
  return word[0] % max
}

export function generatePassword(options: GeneratorOptions = GENERATOR_DEFAULTS) {
  const sets = (["lower", "upper", "digits", "symbols"] as const)
    .filter((name) => options[name])
    .map((name) => (options.noLookalikes ? SETS[name].replace(LOOKALIKES, "") : SETS[name]))
  if (sets.length === 0) throw new Error("Choose at least one kind of character")
  const length = Math.min(Math.max(Math.trunc(options.length), sets.length, 4), 128)
  const all = sets.join("")
  // Drawn again until every chosen kind is in it: no position is special, so nothing is given away.
  for (;;) {
    let password = ""
    for (let i = 0; i < length; i++) password += all[randomBelow(all.length)]
    if (sets.every((set) => [...password].some((char) => set.includes(char)))) return password
  }
}

/** Rough strength of a generated password, in bits. */
export function generatorBits(options: GeneratorOptions) {
  const size = (["lower", "upper", "digits", "symbols"] as const)
    .filter((name) => options[name])
    .reduce((sum, name) => sum + (options.noLookalikes ? SETS[name].replace(LOOKALIKES, "") : SETS[name]).length, 0)
  return size > 0 ? Math.floor(options.length * Math.log2(size)) : 0
}
