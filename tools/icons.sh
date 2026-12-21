#!/bin/sh
# Renders assets/icon-*.png from the SVG masters with macOS sips. Run from the repo root: sh tools/icons.sh
set -e
cd "$(dirname "$0")/../assets"
tmp=$(mktemp -d)
# 128 keeps the Web Store's 16 px transparent padding; 32 and 48 crop to the tile so the toolbar icon isn't shrunk.
sed 's/viewBox="0 0 128 128"/viewBox="16 16 96 96"/' icon.svg > "$tmp/tile.svg"
sips -s format png -z 16 16 icon-16.svg --out icon-16.png >/dev/null
sips -s format png -z 32 32 "$tmp/tile.svg" --out icon-32.png >/dev/null
sips -s format png -z 48 48 "$tmp/tile.svg" --out icon-48.png >/dev/null
sips -s format png -z 128 128 icon.svg --out icon-128.png >/dev/null
rm -r "$tmp"
for s in 16 32 48 128; do [ "$(sips -g pixelWidth icon-$s.png | awk '/pixelWidth/{print $2}')" = "$s" ] || { echo "icon-$s.png wrong size" >&2; exit 1; }; done
