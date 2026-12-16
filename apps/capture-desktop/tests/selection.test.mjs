import assert from "node:assert/strict"
import test from "node:test"
import { selectionRect, targetAt, visibleRect } from "../src/selection.ts"

test("a fast drag only needs the down and up coordinates, in either direction", () => {
  const a = { x: 90, y: 30 }
  const b = { x: 10, y: 80 }
  const rect = { x: 10, y: 30, width: 80, height: 50 }
  assert.deepEqual(selectionRect(a, b), rect)
  assert.deepEqual(selectionRect(b, a), rect)
})

test("a first click selects the topmost window even without a hover event", () => {
  const front = { id: 1, x: -40, y: 5, width: 60, height: 50 }
  const back = { id: 2, x: 0, y: 0, width: 60, height: 50 }
  assert.equal(targetAt([front, back], { x: 10, y: 10 }), front)
  assert.equal(targetAt([front, back], { x: 20, y: 10 }), back)
  assert.equal(targetAt([front, back], { x: 60, y: 10 }), undefined)
})

test("a window spanning displays is clipped to the selected screen", () => {
  assert.deepEqual(visibleRect({ x: -80, y: 5, width: 110, height: 100 }, 100, 60), {
    x: 0,
    y: 5,
    width: 30,
    height: 55,
  })
})
