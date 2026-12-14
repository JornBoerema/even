/**
 * A rough score for a master password, 0 (too weak) to 4. Not a promise: it counts
 * length and variety, and marks down repeats and runs. The slow key derivation
 * does the real work; this only steers people away from short passwords.
 */
export const MIN_MASTER_LENGTH = 12

export function passwordScore(password: string) {
  if (password.length < MIN_MASTER_LENGTH) return 0
  let pool = 0
  if (/[a-z]/.test(password)) pool += 26
  if (/[A-Z]/.test(password)) pool += 26
  if (/[0-9]/.test(password)) pool += 10
  if (/[^a-zA-Z0-9]/.test(password)) pool += 20
  // Each character counts less when the password keeps repeating itself.
  const distinct = new Set(password).size
  const variety = Math.min(1, distinct / Math.min(password.length, 14))
  const bits = password.length * Math.log2(Math.max(pool, 2)) * variety
  if (bits < 50) return 1
  if (bits < 70) return 2
  if (bits < 95) return 3
  return 4
}
