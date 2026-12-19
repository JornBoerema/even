#!/bin/sh
# Looks at the app without getting in the way: starts the debug build behind
# every other window, waits, saves a picture of its window, and quits it.
#   scripts/shot.sh out.png [seconds]
# With made-up content and no API, pick the screen with EVEN_DEMO (signin,
# browser, waiting, loading, failed, setup, move, startover, unlock, recover,
# sheet, forget, open) and, for the open
# vault, EVEN_DEMO_VIEW (item, edit, new, fields, add, generator, bin, delete, settings, appearance, security, about, renew, key, lock,
# vault, name, share, shared, share-note, share-card, password, api, database, new-password, new-api, new-database, calendar, calendar-month):
#   EVEN_DEMO=open EVEN_DEMO_VIEW=item EVEN_THEME=dark EVEN_LANG=nl scripts/shot.sh /tmp/item.png
# EVEN_DEMO_TOAST (done, undo, error, long) adds a toast that stays.
# EVEN_DEMO_UPDATE (0.2.0, checking, current, failed) shows an update that waits, or a state.
# Needs `cargo build` first. Never click or type on the screen to test.
set -e
cd "$(dirname "$0")/.."
OUT="$1"; WAIT="${2:-4}"
BIN=target/winid
[ "$BIN" -nt scripts/winid.swift ] || swiftc -O -o "$BIN" scripts/winid.swift
EVEN_BACKGROUND=1 EVEN_DEMO="${EVEN_DEMO:-open}" ./target/debug/even-inloggen >/dev/null 2>&1 &
PID=$!
sleep "$WAIT"
ID=$("$BIN" $PID)
screencapture -x -o -l"$ID" "$OUT" || true
kill $PID
