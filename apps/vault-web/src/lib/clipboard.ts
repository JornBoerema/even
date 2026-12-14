/** Copies a secret, and takes it off the clipboard again half a minute later. */
let clear: ReturnType<typeof setTimeout> | undefined

export async function copySecret(text: string) {
  await navigator.clipboard.writeText(text)
  clearTimeout(clear)
  clear = setTimeout(() => {
    // Fails quietly when the window is not in front; the secret then stays until the next copy.
    void navigator.clipboard.writeText("").catch(() => {})
  }, 30_000)
}
