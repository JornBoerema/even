import { memo, useState, type ComponentProps } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useI18n } from "@/i18n"
import { CitationChip } from "./sources"

function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  // The code element inside names its language as "language-…".
  const child = (children as { props?: { className?: string; children?: unknown } } | undefined)?.props
  const language = /language-([\w+-]+)/.exec(child?.className ?? "")?.[1]
  const copy = () => {
    void navigator.clipboard.writeText(String(child?.children ?? "").replace(/\n$/, ""))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className="evi-code">
      <div className="evi-code-head">
        <span>{language ?? ""}</span>
        <button type="button" onClick={copy} aria-label={t.message.copyCode}>
          <HugeiconsIcon icon={copied ? Tick02Icon : Copy01Icon} strokeWidth={2} aria-hidden="true" />
          <span>{copied ? t.message.copied : t.message.copy}</span>
        </button>
      </div>
      <pre {...props}>{children}</pre>
    </div>
  )
}

const components: Components = {
  pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
  a: ({ node: _node, href, ...props }) => {
    const cited = /^#evi-source-(\d+)$/.exec(href ?? "")
    if (cited) return <CitationChip n={Number(cited[1])} />
    return <a href={href} {...props} target="_blank" rel="noopener noreferrer" />
  },
  table: ({ node: _node, ...props }) => (
    <div className="evi-table">
      <table {...props} />
    </div>
  ),
}

/** Evi's answer, written in Markdown. Raw HTML in it stays text. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="evi-prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
