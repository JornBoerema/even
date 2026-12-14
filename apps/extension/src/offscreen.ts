// A page nobody sees, opened for a moment by the background to put something on
// the clipboard, or take a copied secret off it: a service worker has no clipboard
// of its own.
chrome.runtime.onMessage.addListener((message: { type?: string; text?: string }) => {
  if (message.type !== "offscreen-write-clipboard") return
  const area = document.getElementById("clip") as HTMLTextAreaElement
  // An empty selection copies nothing, so clearing puts a single space in the secret's place.
  area.value = message.text || " "
  area.select()
  document.execCommand("copy")
  area.value = ""
})
