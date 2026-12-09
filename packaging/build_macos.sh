#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(tr -d '[:space:]' < "$ROOT_DIR/VERSION")"
ARCH="$(uname -m)"
RELEASE_DIR="$ROOT_DIR/release"
DIST_DIR="$ROOT_DIR/packaging/dist"
WORK_DIR="$ROOT_DIR/packaging/build"

cd "$ROOT_DIR"
mkdir -p "$RELEASE_DIR" "$DIST_DIR" "$WORK_DIR"

if [ ! -d "$ROOT_DIR/frontend/node_modules" ] || [ "${CI:-}" = "true" ]; then
  npm --prefix frontend ci
fi
npm --prefix frontend run build

python3 -m pip install -r backend/requirements.txt -r packaging/requirements.txt
python3 packaging/generate_icons.py

python3 -m PyInstaller \
  --clean \
  --noconfirm \
  --windowed \
  --onedir \
  --name Mesa \
  --osx-bundle-identifier com.mesa.restaurante \
  --icon "$ROOT_DIR/packaging/icons/mesa.icns" \
  --add-data "$ROOT_DIR/frontend/dist:frontend/dist" \
  --add-data "$ROOT_DIR/backend/config:backend/config" \
  --add-data "$ROOT_DIR/backend/apps:backend/apps" \
  --add-data "$ROOT_DIR/packaging/icons:packaging/icons" \
  --add-data "$ROOT_DIR/VERSION:." \
  --collect-all django \
  --collect-all rest_framework \
  --collect-all corsheaders \
  --collect-all dotenv \
  --collect-all cheroot \
  --collect-all cryptography \
  --collect-all PIL \
  --collect-all pystray \
  --exclude-module numpy \
  --exclude-module scipy \
  --exclude-module torch \
  --exclude-module matplotlib \
  --specpath packaging \
  --workpath "$WORK_DIR" \
  --distpath "$DIST_DIR" \
  packaging/launcher.py

APP_PATH="$DIST_DIR/Mesa.app"
PLIST_PATH="$APP_PATH/Contents/Info.plist"
if [ -f "$PLIST_PATH" ] && [ -x /usr/libexec/PlistBuddy ]; then
  /usr/libexec/PlistBuddy -c "Delete :CFBundleShortVersionString" "$PLIST_PATH" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string $VERSION" "$PLIST_PATH"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleVersion" "$PLIST_PATH" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string $VERSION" "$PLIST_PATH"
  /usr/libexec/PlistBuddy -c "Delete :NSHighResolutionCapable" "$PLIST_PATH" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" "$PLIST_PATH"
fi

DMG_STAGING="$WORK_DIR/dmg-staging"
rm -rf "$DMG_STAGING"
mkdir -p "$DMG_STAGING"
cp -R "$APP_PATH" "$DMG_STAGING/Mesa.app"
ln -s /Applications "$DMG_STAGING/Applications"

DMG_OUT="$RELEASE_DIR/Mesa-macOS-$ARCH-$VERSION.dmg"
ZIP_OUT="$RELEASE_DIR/Mesa-macOS-$ARCH-$VERSION.zip"
rm -f "$DMG_OUT" "$ZIP_OUT"

hdiutil create \
  -volname "Mesa $VERSION" \
  -srcfolder "$DMG_STAGING" \
  -ov \
  -format UDZO \
  "$DMG_OUT"

ditto -c -k --sequesterRsrc --keepParent "$APP_PATH" "$ZIP_OUT"

echo "Paquetes macOS creados:"
echo "  $DMG_OUT"
echo "  $ZIP_OUT"
