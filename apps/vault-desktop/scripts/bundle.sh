#!/bin/sh
# Builds the release binary and puts it in an app bundle that runs on this Mac:
#   scripts/bundle.sh            -> target/bundle/Even inloggen.app
#   scripts/bundle.sh --open     the same, and starts it
# The bundle's id is nl.jornboerema.inloggen: an app of its own beside Even,
# with its own session. Signed ad hoc unless EVEN_CODESIGN_IDENTITY names a
# certificate; not notarized, not published anywhere, and it doesn't update
# itself. For a release, scripts/package.mjs calls this with EVEN_TARGET (which
# Mac it is for; the app then goes to target/bundle/<target>) and EVEN_FEATURES.
set -e
cd "$(dirname "$0")/.."

VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
APP="target/bundle/${EVEN_TARGET:+$EVEN_TARGET/}Even inloggen.app"
ICON_SOURCE=assets/app/icon.svg
ICON=assets/app/Inloggen.icns

# The icon from its drawing, when that changed and rsvg-convert is here to draw it.
if [ ! -f "$ICON" ] || [ "$ICON_SOURCE" -nt "$ICON" ]; then
  if command -v rsvg-convert >/dev/null; then
    SET=target/bundle/Inloggen.iconset
    rm -rf "$SET"; mkdir -p "$SET"
    for SIZE in 16 32 128 256 512; do
      DOUBLE=$((SIZE * 2))
      rsvg-convert -w $SIZE -h $SIZE "$ICON_SOURCE" -o "$SET/icon_${SIZE}x${SIZE}.png"
      rsvg-convert -w $DOUBLE -h $DOUBLE "$ICON_SOURCE" -o "$SET/icon_${SIZE}x${SIZE}@2x.png"
    done
    iconutil -c icns "$SET" -o "$ICON"
    rm -rf "$SET"
  elif [ ! -f "$ICON" ]; then
    echo "No $ICON, and no rsvg-convert to draw it (brew install librsvg)." >&2
    exit 1
  fi
fi

cargo build --release --locked ${EVEN_TARGET:+--target "$EVEN_TARGET"} ${EVEN_FEATURES:+--features "$EVEN_FEATURES"}

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "target/${EVEN_TARGET:+$EVEN_TARGET/}release/even-inloggen" "$APP/Contents/MacOS/even-inloggen"
cp "$ICON" "$APP/Contents/Resources/Inloggen.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Even inloggen</string>
  <key>CFBundleDisplayName</key><string>Even inloggen</string>
  <key>CFBundleIdentifier</key><string>nl.jornboerema.inloggen</string>
  <key>CFBundleExecutable</key><string>even-inloggen</string>
  <key>CFBundleIconFile</key><string>Inloggen</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array><string>en</string><string>nl</string></array>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>LSMinimumSystemVersion</key><string>12.3</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
</dict>
</plist>
PLIST

# Apple notarizes only what has the hardened runtime and a time stamp of its own.
if [ -n "$EVEN_CODESIGN_IDENTITY" ]; then
  codesign --force --options runtime --timestamp -s "$EVEN_CODESIGN_IDENTITY" "$APP"
else
  codesign --force -s - "$APP"
fi
echo "$APP ($VERSION)"
[ "$1" = "--open" ] && open "$APP"
exit 0
