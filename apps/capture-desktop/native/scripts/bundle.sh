#!/bin/sh
# Local macOS build. Leaves the installed release and its signing identity alone.
set -eu
cd "$(dirname "$0")/.."
cargo build --release --locked
version=$(sed -n 's/^version = "\([0-9.]*\).*/\1/p' Cargo.toml | head -1)
out="${CARGO_TARGET_DIR:-target}"
identity=${EVEN_CODESIGN_IDENTITY:-}
if [ -z "$identity" ]; then
  # An ad hoc signature changes with the executable, so macOS loses the
  # connection between a rebuilt app and its Screen Recording permission.
  identities=$(security find-identity -v -p codesigning)
  identity=$(printf '%s\n' "$identities" | awk '
    /"Apple Development:/ { count++; hash = $2 }
    END { if (count > 1) exit 1; print count ? hash : "-" }
  ') || {
    echo "Meerdere Apple Development-certificaten gevonden. Kies er een met EVEN_CODESIGN_IDENTITY." >&2
    exit 1
  }
fi
if [ "$identity" = "-" ]; then
  echo "Geen vaste ondertekening. macOS kan na een nieuwe build opnieuw om schermopname vragen." >&2
fi
app="$out/bundle/Even vastleggen Native.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
# Never overwrite pages of the currently running executable in place.
cp "$out/release/even-vastleggen-native" "$app/Contents/MacOS/even-vastleggen-native.new"
mv -f "$app/Contents/MacOS/even-vastleggen-native.new" "$app/Contents/MacOS/even-vastleggen-native"
cp ../src-tauri/icons/icon.icns "$app/Contents/Resources/Vastleggen.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Even vastleggen Native</string>
  <key>CFBundleDisplayName</key><string>Even vastleggen Native</string>
  <key>CFBundleIdentifier</key><string>nl.jornboerema.vastleggen.native</string>
  <key>CFBundleExecutable</key><string>even-vastleggen-native</string>
  <key>CFBundleIconFile</key><string>Vastleggen</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleDevelopmentRegion</key><string>nl</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --timestamp=none --sign "$identity" "$app"
codesign --verify --strict "$app"
printf '%s\n' "$app"
if [ "${1:-}" = "--open" ]; then
  open "$app"
fi
