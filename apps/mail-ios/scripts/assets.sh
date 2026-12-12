#!/bin/sh
# Rebuilds the asset catalog from the shared sources: every Hugeicon the native
# desktop app carries (apps/even-native/assets/hi) as a template vector named
# hi-<name>, the brand mark, and the app icon from the web app's icon.
set -eu
cd "$(dirname "$0")/.."
catalog=EvenMail/Assets.xcassets
icons=$catalog/Icons
rm -rf "$icons" && mkdir -p "$icons"
printf '{"info":{"author":"xcode","version":1},"properties":{"provides-namespace":false}}\n' > "$icons/Contents.json"
for svg in ../even-native/assets/hi/*.svg; do
  name=hi-$(basename "$svg" .svg)
  set=$icons/$name.imageset
  mkdir -p "$set"
  cp "$svg" "$set/$name.svg"
  printf '{"images":[{"filename":"%s.svg","idiom":"universal"}],"info":{"author":"xcode","version":1},"properties":{"preserves-vector-representation":true,"template-rendering-intent":"template"}}\n' "$name" > "$set/Contents.json"
done
brand=$catalog/Brand.imageset
mkdir -p "$brand"
cp ../app-web/public/icon.svg "$brand/brand.svg"
printf '{"images":[{"filename":"brand.svg","idiom":"universal"}],"info":{"author":"xcode","version":1},"properties":{"preserves-vector-representation":true}}\n' > "$brand/Contents.json"
# iOS rounds the icon itself and refuses transparency: Even's mark, square,
# without the line along its edge.
app=$catalog/AppIcon.appiconset
mkdir -p "$app"
sed -e '/stroke-opacity/d' -e 's/ rx="8"//g' ../app-web/public/icon.svg > /tmp/even-mail-icon.svg
rsvg-convert -w 1024 -h 1024 -b '#f07a2b' /tmp/even-mail-icon.svg -o "$app/icon.png"
rm /tmp/even-mail-icon.svg
# Without a dark one iOS makes its own: black with the dot. The same orange is given for dark, so it stays.
cp "$app/icon.png" "$app/icon-dark.png"
printf '{"images":[{"filename":"icon.png","idiom":"universal","platform":"ios","size":"1024x1024"},{"appearances":[{"appearance":"luminosity","value":"dark"}],"filename":"icon-dark.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}\n' > "$app/Contents.json"
printf '{"info":{"author":"xcode","version":1}}\n' > "$catalog/Contents.json"
