import { useId } from "react"
import { cn } from "@even/ui/lib/utils"

/**
 * Evi's mark (see EviMark in @even/ui) with eyes that move: they blink now and
 * then, and while Evi thinks they look about.
 */
export function EviFace({ thinking = false, className }: { thinking?: boolean; className?: string }) {
  const fill = useId()
  return (
    <svg viewBox="0 0 32 32" className={cn("evi-face", thinking && "is-thinking", className)} aria-hidden="true">
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffb070" />
          <stop offset="0.55" stopColor="#f07a2b" />
          <stop offset="1" stopColor="#c94d12" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${fill})`} />
      <g className="evi-face-eyes">
        <rect x="10.6" y="11.6" width="3.4" height="8" rx="1.7" fill="#fff4ea" />
        <rect x="18" y="11.6" width="3.4" height="8" rx="1.7" fill="#fff4ea" />
      </g>
    </svg>
  )
}
