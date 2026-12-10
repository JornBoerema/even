/** Saves a note's text as a Markdown file named after the note. */
export function downloadMarkdown(name: string, markdown: string, fallback: string) {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = `${name.replace(/[^\p{L}\p{N} _-]/gu, "") || fallback}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
