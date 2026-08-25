#!/bin/bash
set -e
cd "$(dirname "$0")/.."

APP="dist/MacSSH.app"
STAGING="dist/dmg-staging"

VERSION="1.7.0"

rm -rf dist
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$STAGING"

cp packaging/Info.plist "$APP/Contents/Info.plist"
sed -i '' "s/<string>1\.0\.0<\/string>/<string>${VERSION}<\/string>/" "$APP/Contents/Info.plist"
cp build/MacSSH "$APP/Contents/MacOS/MacSSH"
cp build/macssh-server "$APP/Contents/MacOS/macssh-server"
cp build/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"

codesign --force --deep -s - "$APP"

cp -R "$APP" "$STAGING/"
ln -s /Applications "$STAGING/Applications"

hdiutil create -volname "MacSSH" \
  -srcfolder "$STAGING" \
  -ov -format UDZO \
  "dist/MacSSH-${VERSION}.dmg"

rm -rf "$STAGING"
echo "--- done ---"
ls -lh dist/
