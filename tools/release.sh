#!/bin/sh
# Publishes the version in manifest.json as a GitHub release: zip, signed crx, and the updates.xml that installed
# copies read to update themselves. Commit the new version first, then run: sh tools/release.sh ["What changed"]
# The signing key never enters the repository. DARKGIFT_KEY and BROWSER override where it and the browser are.
set -eu
cd "$(dirname "$0")/.."
REPO=zoltrons/darkgift
ID=fjhffpgakeppaidcllhidikbcdfonihb # follows from the key; installed copies only accept updates signed with it
KEY=${DARKGIFT_KEY:-$HOME/.keys/darkgift/darkgift.pem}
BROWSER=${BROWSER:-$HOME/Applications/Helium.app/Contents/MacOS/Helium}
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' manifest.json)
stop() { echo "release: $1" >&2; exit 1; }

[ -n "$VERSION" ] || stop "no version in manifest.json"
[ -z "$(git status --porcelain)" ] || stop "commit your changes first"
git fetch -q origin && [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || stop "push main first"
gh release view "v$VERSION" --repo "$REPO" >/dev/null 2>&1 && stop "v$VERSION exists already, raise the version"
[ "$(openssl rsa -in "$KEY" -pubout -outform DER 2>/dev/null | shasum -a 256 | cut -c1-32 | tr 0-9a-f a-p)" = "$ID" ] || stop "this is not the Darkgift key"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/src" "$tmp/out"
git archive HEAD | tar -x -C "$tmp/src" # what is committed, not what lies around here
for suite in test/color.test.js test/modules.test.js test/lifecycle.mjs; do
  [ -f "$tmp/src/$suite" ] || stop "missing $suite"
done
(cd "$tmp/src" && bun test test/color.test.js test/modules.test.js && CHROMIUM_PATH="$BROWSER" bun test/lifecycle.mjs)
sh "$tmp/src/tools/pack.sh"
"$BROWSER" --headless --no-first-run --user-data-dir="$tmp/profile" --pack-extension="$tmp/src/dist" --pack-extension-key="$KEY" >/dev/null 2>&1 || true
[ -s "$tmp/src/dist.crx" ] || stop "the browser did not make a crx"
mv "$tmp/src/dist.crx" "$tmp/out/darkgift-$VERSION.crx"
(cd "$tmp/src/dist" && zip -qrX "$tmp/out/darkgift-$VERSION.zip" .)
cat > "$tmp/out/updates.xml" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="$ID">
    <updatecheck codebase="https://github.com/$REPO/releases/download/v$VERSION/darkgift-$VERSION.crx" version="$VERSION"/>
  </app>
</gupdate>
XML
! grep -rqaE -e "-----BEGIN [A-Z ]*PRIVATE" "$tmp/src" || stop "found a private key in the files"

gh release create "v$VERSION" "$tmp/out"/* --repo "$REPO" --target "$(git rev-parse HEAD)" --title "Darkgift $VERSION" --notes "${1:-}"
