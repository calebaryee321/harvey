#!/bin/sh
# npm run app: builds Harvey.app for Apple Silicon, signs it ad hoc and installs it in /Applications.
set -eu
cd "$(dirname "$0")/.."

APP=dist/Harvey-darwin-arm64/Harvey.app
INSTALLED=/Applications/Harvey.app

rm -rf out
npm run build

# No asar: the Swift helpers, the Grok Build SDK's native binaries and Playwright must stay plain files to be run.
electron-packager . Harvey \
  --platform=darwin --arch=arm64 --out=dist --overwrite --no-asar \
  --app-bundle-id=com.calebaryee.harvey --icon=assets/Harvey.icns --extend-info=assets/Info.plist \
  --ignore='^/(assets|dist|docs|native|scripts|src|tests)($|/)' \
  --ignore='^/out/tests($|/)' \
  --ignore='^/(README\.md|tsconfig\.json)$'

# Helpers first: the app's signature seals them as they are at that point.
for helper in "$APP"/Contents/Resources/app/out/harvey-*; do
  codesign --force --sign - --identifier "com.calebaryee.${helper##*/}" "$helper"
done
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

if pgrep -xq Harvey; then
  echo "Quitting the running Harvey.app…"
  pkill -x Harvey
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    pgrep -xq Harvey || break
    sleep 1
  done
  if pgrep -xq Harvey; then
    echo "Harvey.app is still running. Quit it (× or Cmd+Q) and run npm run app again." >&2
    exit 1
  fi
fi

rm -rf "$INSTALLED"
ditto "$APP" "$INSTALLED"
echo "Installed $INSTALLED ($(du -sh "$INSTALLED" | cut -f1))"
