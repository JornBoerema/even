#!/bin/sh
# Checks that macOS takes the app as a login item and lets it go again
# (src/login_item.rs). macOS only does that for an app bundle, so the test runs
# from one with an id of its own: the installed app's place on the list is left
# alone. macOS may tell for a moment that "Even inloggen test" was added.
set -e
cd "$(dirname "$0")/.."
TEST=$(cargo test --no-run --message-format=json -q --bin even-inloggen | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
APP="target/Even inloggen test.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS"
cp "$TEST" "$APP/Contents/MacOS/test"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Even inloggen test</string>
  <key>CFBundleIdentifier</key><string>nl.jornboerema.inloggen.test</string>
  <key>CFBundleExecutable</key><string>test</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
codesign --force -s - "$APP" 2>/dev/null
STATUS=0
"$APP/Contents/MacOS/test" --ignored --exact login_item::native::tests::goes_on_the_list_and_off_again || STATUS=$?
rm -rf "$APP"
exit $STATUS
