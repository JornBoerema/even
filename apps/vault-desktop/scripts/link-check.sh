#!/bin/sh
# Checks the way from the browser extension to this app, with the real app:
# starts the debug build behind every other window with the demo vault, on a
# socket of its own (no browser hears of it, the real vault is not touched), and
# asks it what the extension asks, as a browser would: through the app's own
# executable as helper (packages/vault-core/test/browser.app.test.ts).
#   scripts/link-check.sh
# Needs `cargo build` first.
set -e
cd "$(dirname "$0")/.."
APP="$PWD/target/debug/even-inloggen"
# Short: a socket's path may not be long.
FOLDER=$(mktemp -d /tmp/even-link.XXXXXX)
export EVEN_BROWSER_SOCKET="$FOLDER/browser.sock"
EVEN_BACKGROUND=1 EVEN_DEMO=open "$APP" >/dev/null 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; rm -rf "$FOLDER"' EXIT
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  [ -S "$EVEN_BROWSER_SOCKET" ] && break
  sleep 0.5
done
[ -S "$EVEN_BROWSER_SOCKET" ] || { echo "The app did not start listening." >&2; exit 1; }
sleep 1
# The suite below uses the zip's ID. Check the store build against the same
# demo app before the suite locks it.
node - "$APP" <<'NODE'
const { execFileSync } = require("node:child_process")
const assert = require("node:assert/strict")
const request = Buffer.from(JSON.stringify({ v: 2, type: "status" }))
const length = Buffer.alloc(4)
length.writeUInt32LE(request.length)
const answer = execFileSync(process.argv[2], ["chrome-extension://gfaebnkdaidppphcafhejaajninehmkl/"], {
  input: Buffer.concat([length, request]),
})
assert.equal(answer.readUInt32LE(), answer.length - 4)
assert.equal(JSON.parse(answer.subarray(4).toString()).state, "open")
console.log("Chrome Web Store extension reached the demo vault.")
NODE
cd ../../packages/vault-core
EVEN_INLOGGEN="$APP" pnpm exec vitest run test/browser.app.test.ts
