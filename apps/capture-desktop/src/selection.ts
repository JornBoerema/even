export type Point = { x: number; y: number }
export type Rect = Point & { width: number; height: number }

export function selectionRect(start: Point, end: Point): Rect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

export function targetAt<T extends Rect>(targets: T[], point: Point) {
  return targets.find((t) => point.x >= t.x && point.y >= t.y && point.x < t.x + t.width && point.y < t.y + t.height)
}

export function visibleRect(rect: Rect, width: number, height: number): Rect {
  const x = Math.max(0, rect.x)
  const y = Math.max(0, rect.y)
  return {
    x,
    y,
    width: Math.min(width, rect.x + rect.width) - x,
    height: Math.min(height, rect.y + rect.height) - y,
  }
}
