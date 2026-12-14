// A page nobody sees, opened for a moment by the background to take a copied secret
// off the clipboard: a service worker has no clipboard of its own.
chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message.type !== "offscreen-clear-clipboard") return
  const area = document.getElementById("clip") as HTMLTextAreaElement
  // An empty selection copies nothing, so a single space takes the secret's place.
  area.value = " "
  area.select()
  document.execCommand("copy")
})
