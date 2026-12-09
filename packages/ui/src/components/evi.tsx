import { useId, type SVGProps } from "react"

/**
 * Evi, the assistant in every Even app: an open ring with a dot and a smile.
 * The round sibling of the Even tile and its dot. Drawn like the line icons
 * around it (24 grid, currentColor), so it drops in where Hugeicons go.
 */
export function EviIcon({
  strokeWidth = 1.75,
  ...props
}: SVGProps<SVGSVGElement> & { strokeWidth?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={24}
      height={24}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      {...props}
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
      <path d="M8.5 13.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2" />
      <circle cx="19" cy="5" r="2.25" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** Evi in colour: the mark on the Even orange, for places that show Evi by name. */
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
      <circle cx="16" cy="16" r="16" fill={`url(#${fill})`} />
      <g fill="none" stroke="#fff4ea" strokeWidth={2.25} strokeLinecap="round">
        <path d="M16 8.5a7.5 7.5 0 1 0 7.5 7.5" />
        <path d="M13.1 17.3c.75 1.1 1.75 1.65 2.9 1.65s2.15-.55 2.9-1.65" />
      </g>
      <circle cx="21.8" cy="10.2" r="1.9" fill="#fff4ea" />
    </svg>
  )
}
