import { useEffect, useRef, useState } from "react"

/**
 * Text that arrives in bursts, shown at an even pace: a few characters a frame,
 * quicker the further behind it is, so a long answer never lags much. Once
 * `live` ends everything shows at once.
 */
export function useSmoothText(text: string, live: boolean) {
  const [shown, setShown] = useState(live ? 0 : text.length)
  const target = useRef(text)
  target.current = text
  const position = useRef(shown)

  useEffect(() => {
    if (!live) {
      position.current = target.current.length
      setShown(position.current)
      return
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      let frame = requestAnimationFrame(function follow() {
        position.current = target.current.length
        setShown(position.current)
        frame = requestAnimationFrame(follow)
      })
      return () => cancelAnimationFrame(frame)
    }
    let last = performance.now()
    let frame = requestAnimationFrame(function step(time) {
      // Text taken back (a lead-in before looking something up) starts over.
      if (position.current > target.current.length) {
        position.current = target.current.length
        setShown(position.current)
      }
      const behind = target.current.length - position.current
      // Each step parses the Markdown again: about 30 a second is smooth enough.
      if (behind > 0 && time - last >= 30) {
        // About 90 characters a second at rest, catching up within half a second.
        const perMs = Math.max(0.09, behind / 500)
        position.current = Math.min(target.current.length, position.current + Math.max(1, Math.round(perMs * Math.min(time - last, 60))))
        setShown(position.current)
        last = time
      }
      frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [live])

  return text.slice(0, live ? shown : text.length)
}
