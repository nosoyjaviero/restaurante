#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(tr -d '[:space:]' < "$ROOT_DIR/VERSION")"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64) DEB_ARCH="amd64" ;;
  aarch64|arm64) DEB_ARCH="arm64" ;;
  *) DEB_ARCH="$ARCH" ;;
esac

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
  --noconsole \
  --onedir \
  --name Mesa \
  --icon "$ROOT_DIR/packaging/icons/mesa.png" \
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

TAR_STAGE="$WORK_DIR/Mesa-linux-$ARCH-$VERSION"
rm -rf "$TAR_STAGE"
mkdir -p "$TAR_STAGE"
cp -R "$DIST_DIR/Mesa" "$TAR_STAGE/Mesa"
cp "$ROOT_DIR/packaging/icons/mesa.png" "$TAR_STAGE/mesa.png"
cp "$ROOT_DIR/packaging/bootstrap/install_linux_voice.sh" "$TAR_STAGE/install_linux_voice.sh"

cat > "$TAR_STAGE/install.sh" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ "$(id -u)" -eq 0 ]; then
  INSTALL_DIR="/opt/mesa"
  BIN_DIR="/usr/local/bin"
  APP_DIR="/usr/share/applications"
  ICON_DIR="/usr/share/icons/hicolor/512x512/apps"
else
  INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/mesa-app"
  BIN_DIR="$HOME/.local/bin"
  APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"
fi

rm -rf "$INSTALL_DIR"
mkdir -p "$INSTALL_DIR" "$BIN_DIR" "$APP_DIR" "$ICON_DIR"
cp -R "$SCRIPT_DIR/Mesa/"* "$INSTALL_DIR/"
chmod +x "$INSTALL_DIR/Mesa"

cat > "$BIN_DIR/mesa" << WRAPPER
#!/usr/bin/env sh
exec "$INSTALL_DIR/Mesa" "\$@"
WRAPPER
chmod +x "$BIN_DIR/mesa"

cp "$SCRIPT_DIR/mesa.png" "$ICON_DIR/mesa.png"

cat > "$APP_DIR/mesa.desktop" << DESKTOP
[Desktop Entry]
Type=Application
Name=Mesa
Comment=Gestión de restaurante, menú QR y punto de venta
Exec=$INSTALL_DIR/Mesa
Icon=mesa
Terminal=false
Categories=Office;Utility;
StartupNotify=true
DESKTOP

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

if ! bash "$SCRIPT_DIR/install_linux_voice.sh"; then
  echo "[AVISO] Mesa se instaló, pero falta preparar la voz. Instala Speech Dispatcher y eSpeak NG y reinicia el navegador." >&2
fi

echo "Mesa instalada en: $INSTALL_DIR"
echo "Acceso directo agregado en el menú de aplicaciones y comando: mesa"
EOF
chmod +x "$TAR_STAGE/install.sh"

cat > "$TAR_STAGE/uninstall.sh" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  INSTALL_DIR="/opt/mesa"
  BIN_DIR="/usr/local/bin"
  APP_DIR="/usr/share/applications"
  ICON_DIR="/usr/share/icons/hicolor/512x512/apps"
else
  INSTALL_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/mesa-app"
  BIN_DIR="$HOME/.local/bin"
  APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"
fi

rm -rf "$INSTALL_DIR"
rm -f "$BIN_DIR/mesa" "$APP_DIR/mesa.desktop" "$ICON_DIR/mesa.png"
echo "Mesa desinstalada. Los datos del restaurante se conservaron en ~/.local/share/Mesa."
EOF
chmod +x "$TAR_STAGE/uninstall.sh"

TAR_OUT="$RELEASE_DIR/Mesa-linux-$ARCH-$VERSION.tar.gz"
rm -f "$TAR_OUT"
tar -C "$WORK_DIR" -czf "$TAR_OUT" "Mesa-linux-$ARCH-$VERSION"
echo "Paquete Linux creado: $TAR_OUT"

if command -v dpkg-deb >/dev/null 2>&1; then
  DEB_STAGE="$WORK_DIR/deb-pkg"
  rm -rf "$DEB_STAGE"
  mkdir -p \
    "$DEB_STAGE/DEBIAN" \
    "$DEB_STAGE/opt/mesa" \
    "$DEB_STAGE/usr/bin" \
    "$DEB_STAGE/usr/share/applications" \
    "$DEB_STAGE/usr/share/icons/hicolor/512x512/apps"

  cp -R "$DIST_DIR/Mesa/"* "$DEB_STAGE/opt/mesa/"
  chmod +x "$DEB_STAGE/opt/mesa/Mesa"

  cat > "$DEB_STAGE/usr/bin/mesa" << 'EOF'
#!/usr/bin/env sh
exec /opt/mesa/Mesa "$@"
EOF
  chmod +x "$DEB_STAGE/usr/bin/mesa"

  cp "$ROOT_DIR/packaging/icons/mesa.png" "$DEB_STAGE/usr/share/icons/hicolor/512x512/apps/mesa.png"

  cat > "$DEB_STAGE/usr/share/applications/mesa.desktop" << 'EOF'
[Desktop Entry]
Type=Application
Name=Mesa
Comment=Gestión de restaurante, menú QR y punto de venta
Exec=/opt/mesa/Mesa
Icon=mesa
Terminal=false
Categories=Office;Utility;
StartupNotify=true
EOF

  cat > "$DEB_STAGE/DEBIAN/control" << EOF
Package: mesa-pos
Version: $VERSION
Section: utils
Priority: optional
Architecture: $DEB_ARCH
Maintainer: Mesa
Depends: libnss3-tools, zenity | kdialog, speech-dispatcher, speech-dispatcher-espeak-ng, espeak-ng
Description: Mesa - Gestión de restaurante, menú QR y punto de venta
 Aplicación local para administración de salón, menú digital QR,
 pedidos en cocina y cobros en red Wi-Fi privada.
EOF

  DEB_OUT="$RELEASE_DIR/mesa_${VERSION}_${DEB_ARCH}.deb"
  rm -f "$DEB_OUT"
  dpkg-deb --build --root-owner-group "$DEB_STAGE" "$DEB_OUT"
  echo "Paquete .deb creado: $DEB_OUT"
fi
