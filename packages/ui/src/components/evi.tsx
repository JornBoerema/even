import { useId, type SVGProps } from "react"
import type { IconSvgElement } from "@hugeicons/react"

/** The Even tile, looking at you: two eyes cut out of it. */
const EVI = "M9 3h6a6 6 0 0 1 6 6v6a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6V9a6 6 0 0 1 6-6Zm.25 6.5a1.25 1.25 0 0 0-1.25 1.25v2.5a1.25 1.25 0 0 0 2.5 0v-2.5A1.25 1.25 0 0 0 9.25 9.5Zm5.5 0a1.25 1.25 0 0 0-1.25 1.25v2.5a1.25 1.25 0 0 0 2.5 0v-2.5a1.25 1.25 0 0 0-1.25-1.25Z"

/**
 * Evi, the assistant in every Even app: the Even tile with eyes. A filled
 * glyph on the 24 grid in currentColor, so it drops in where Hugeicons go.
 */
export function EviIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={24} height={24} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path fillRule="evenodd" d={EVI} />
    </svg>
  )
}

/** Evi in colour: the orange tile with light eyes, for places that show Evi by name. */
export function EviMark({ className }: { className?: string }) {
  const fill = useId()
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffb070" />
          <stop offset="0.55" stopColor="#f07a2b" />
          <stop offset="1" stopColor="#c94d12" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${fill})`} />
      <rect x="10.6" y="11.6" width="3.4" height="8" rx="1.7" fill="#fff4ea" />
      <rect x="18" y="11.6" width="3.4" height="8" rx="1.7" fill="#fff4ea" />
    </svg>
  )
}

const LINE = { stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", strokeWidth: "1.5" }

/**
 * Evi as a line icon in Hugeicons' own form, for places that take one (the
 * shell's row of apps): the tile's outline with its two eyes as short strokes.
 */
export const EVI_ICON: IconSvgElement = [
  [
    "path",
    {
      d: "M9 2.75h6A6.25 6.25 0 0 1 21.25 9v6A6.25 6.25 0 0 1 15 21.25H9A6.25 6.25 0 0 1 2.75 15V9A6.25 6.25 0 0 1 9 2.75Z",
      ...LINE,
      key: "0",
    },
  ],
  ["path", { d: "M9.5 10.25v3.5M14.5 10.25v3.5", ...LINE, key: "1" }],
]
