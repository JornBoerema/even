#!/bin/sh
# Makes the look of the installer's window again, after a change to
# assets/dmg/background.svg or scripts/dmg-look.py:
#   assets/dmg/background.tiff   what is behind the icons
#   assets/dmg/DS_Store          where everything is, as Finder keeps it
# Both are in the repo and scripts/disk-image.mjs puts them in the installer, so a
# release needs neither Finder nor anything from outside. A made-up app stands in for the real one:
# only its name counts.
#
#   pip install dmgbuild==1.6.5; brew install librsvg
#   sh scripts/dmg-look.sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'hdiutil detach "$work/disk" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
rsvg-convert -w 660 -h 400 assets/dmg/background.svg -o "$work/background.png"
rsvg-convert -w 1320 -h 800 assets/dmg/background.svg -o "$work/background@2x.png"
tiffutil -cathidpicheck "$work/background.png" "$work/background@2x.png" -out assets/dmg/background.tiff
mkdir -p "$work/Even inloggen.app/Contents" "$work/disk"
dmgbuild -s scripts/dmg-look.py -D app="$work/Even inloggen.app" -D background=assets/dmg/background.tiff "Even inloggen" "$work/look.dmg"
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$work/disk" "$work/look.dmg" >/dev/null
ls -A "$work/disk"
cp "$work/disk/.DS_Store" assets/dmg/DS_Store
