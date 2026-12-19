#!/usr/bin/env bash
set -euo pipefail

DEFAULT_REPO_URL="https://github.com/nosoyjaviero/mesa.git"
CHECK_ONLY=false
NO_LAUNCH=false
REPO_ARG=""
DIR_ARG=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h)
      echo "Instalador automatico de requisitos y ejecucion para Mesa (macOS / Linux)"
      echo "Opciones:"
      echo "  --repo <url>    URL del repositorio GitHub"
      echo "  --dir <ruta>    Carpeta destino al clonar (por defecto ~/Mesa)"
      echo "  --no-launch     Instalar todo sin iniciar Mesa al final"
      echo "  --check-only    Mostrar requisitos detectados sin hacer cambios"
      exit 0
      ;;
    --check-only|--dry-run) CHECK_ONLY=true; shift ;;
    --no-launch) NO_LAUNCH=true; shift ;;
    --repo) REPO_ARG="${2:-}"; shift 2 ;;
    --dir) DIR_ARG="${2:-}"; shift 2 ;;
    *) echo "Opcion desconocida: $1" >&2; exit 1 ;;
  esac
done

OS_NAME="$(uname -s)"

find_local_project() {
  local base
  for base in "$(pwd)" "$(cd "$(dirname "$0")" && pwd)"; do
    local cur="$base"
    local depth=0
    while [ "$depth" -lt 4 ]; do
      if [ -f "$cur/backend/manage.py" ] && [ -f "$cur/frontend/package.json" ]; then
        echo "$cur"
        return 0
      fi
      local parent
      parent="$(dirname "$cur")"
      [ "$parent" = "$cur" ] && break
      cur="$parent"
      depth=$((depth + 1))
    done
  done
  return 1
}

find_python() {
  local candidate
  for candidate in python3.13 python3.12 python3.11 python3.10 python3 /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      if "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
        command -v "$candidate"
        return 0
      fi
    fi
  done
  return 1
}

find_node() {
  local candidate
  for candidate in node /opt/homebrew/bin/node /usr/local/bin/node; do
    if command -v "$candidate" >/dev/null 2>&1; then
      if "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' >/dev/null 2>&1; then
        command -v "$candidate"
        return 0
      fi
    fi
  done
  return 1
}

run_privileged() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Se requieren permisos de administrador (sudo) para ejecutar: $*" >&2
    exit 1
  fi
}

install_macos_deps() {
  if ! command -v brew >/dev/null 2>&1; then
    echo "Instalando Homebrew para instalar Python, Node.js y Git..."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
    if [ -x /opt/homebrew/bin/brew ]; then
      eval "$(/opt/homebrew/bin/brew shellenv)"
    elif [ -x /usr/local/bin/brew ]; then
      eval "$(/usr/local/bin/brew shellenv)"
    fi
  fi
  command -v git >/dev/null 2>&1 || brew install git
  find_python >/dev/null 2>&1 || brew install python@3.12
  find_node >/dev/null 2>&1 || brew install node
}

install_linux_deps() {
  if command -v apt-get >/dev/null 2>&1; then
    run_privileged apt-get update
    run_privileged apt-get install -y curl git python3 python3-venv python3-pip
    if ! find_node >/dev/null 2>&1; then
      run_privileged apt-get install -y ca-certificates gnupg
      curl -fsSL https://deb.nodesource.com/setup_22.x | run_privileged bash -
      run_privileged apt-get install -y nodejs
    fi
  elif command -v dnf >/dev/null 2>&1; then
    run_privileged dnf install -y git python3 python3-pip nodejs npm
  elif command -v pacman >/dev/null 2>&1; then
    run_privileged pacman -S --noconfirm git python python-pip nodejs npm
  else
    echo "Gestor de paquetes no soportado automaticamente. Instala manualmente: git, python3 (>=3.10) y nodejs (>=18)." >&2
    exit 1
  fi
}

ensure_prerequisites() {
  if [ "$OS_NAME" = "Darwin" ]; then
    if ! command -v git >/dev/null 2>&1 || ! find_python >/dev/null 2>&1 || ! find_node >/dev/null 2>&1; then
      install_macos_deps
    fi
  elif [ "$OS_NAME" = "Linux" ]; then
    if ! command -v git >/dev/null 2>&1 || ! find_python >/dev/null 2>&1 || ! find_node >/dev/null 2>&1; then
      install_linux_deps
    fi
  else
    echo "Sistema no soportado por este script: $OS_NAME" >&2
    exit 1
  fi
}

LOCAL_PROJECT="$(find_local_project || true)"

if [ "$CHECK_ONLY" = "true" ]; then
  echo "Proyecto local: ${LOCAL_PROJECT:-(no encontrado)}"
  echo "Git: $(command -v git || echo Falta)"
  echo "Python 3.10+: $(find_python || echo Falta)"
  echo "Node.js 18+: $(find_node || echo Falta)"
  exit 0
fi

echo "============================================================"
echo "  MESA - Instalador automatico de requisitos y aplicacion"
echo "============================================================"
echo "[1/5] Verificando software base necesario..."
ensure_prerequisites

if [ -z "$LOCAL_PROJECT" ]; then
  REPO_URL="$REPO_ARG"
  if [ -z "$REPO_URL" ]; then
    printf "URL del repositorio GitHub [%s]: " "$DEFAULT_REPO_URL"
    read -r REPO_URL
    REPO_URL="${REPO_URL:-$DEFAULT_REPO_URL}"
  fi
  TARGET_DIR="$DIR_ARG"
  if [ -z "$TARGET_DIR" ]; then
    DEFAULT_DIR="$HOME/Mesa"
    printf "Carpeta donde instalar el proyecto [%s]: " "$DEFAULT_DIR"
    read -r TARGET_DIR
    TARGET_DIR="${TARGET_DIR:-$DEFAULT_DIR}"
  fi
  if [ -d "$TARGET_DIR/.git" ]; then
    git -C "$TARGET_DIR" pull --ff-only
  else
    git clone "$REPO_URL" "$TARGET_DIR"
  fi
  LOCAL_PROJECT="$TARGET_DIR"
fi

PYTHON_BIN="$(find_python)"
echo "  [OK] Python: $PYTHON_BIN"
echo "  [OK] Node.js: $(find_node)"

cd "$LOCAL_PROJECT"

echo "[2/5] Preparando entorno aislado Python (.venv)..."
if [ ! -x "$LOCAL_PROJECT/backend/.venv/bin/python" ]; then
  "$PYTHON_BIN" -m venv "$LOCAL_PROJECT/backend/.venv"
fi
VENV_PY="$LOCAL_PROJECT/backend/.venv/bin/python"

echo "[3/5] Instalando dependencias del backend y empaquetado..."
"$VENV_PY" -m pip install --upgrade pip
"$VENV_PY" -m pip install -r backend/requirements.txt -r packaging/requirements.txt

echo "[4/5] Instalando dependencias del frontend y compilando interfaz..."
if [ -f frontend/package-lock.json ]; then
  npm --prefix frontend ci || npm --prefix frontend install
else
  npm --prefix frontend install
fi
npm --prefix frontend run build
"$VENV_PY" packaging/generate_icons.py

echo "Preparando voz local para los avisos..."
if [ "$OS_NAME" = "Linux" ]; then
  if ! bash "$LOCAL_PROJECT/packaging/bootstrap/install_linux_voice.sh"; then
    echo "[AVISO] No se pudo instalar la voz. Instala Speech Dispatcher y eSpeak NG, y reinicia el navegador." >&2
  fi
else
  echo "[AVISO] En macOS, si falta la voz en español, descárgala en Ajustes del Sistema > Accesibilidad > Contenido hablado > Voz del sistema."
fi

echo "[5/5] Creando acceso directo de Mesa..."
if [ "$OS_NAME" = "Linux" ]; then
  BIN_DIR="$HOME/.local/bin"
  APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/512x512/apps"
  mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"
  cat > "$BIN_DIR/mesa" << WRAPPER
#!/usr/bin/env sh
exec "$VENV_PY" "$LOCAL_PROJECT/packaging/launcher.py" "\$@"
WRAPPER
  chmod +x "$BIN_DIR/mesa"
  cp "$LOCAL_PROJECT/packaging/icons/mesa.png" "$ICON_DIR/mesa.png"
  cat > "$APP_DIR/mesa.desktop" << DESKTOP
[Desktop Entry]
Type=Application
Name=Mesa
Comment=Gestion de restaurante, menu QR y punto de venta
Exec=$VENV_PY $LOCAL_PROJECT/packaging/launcher.py
Icon=mesa
Terminal=false
Categories=Office;Utility;
StartupNotify=true
DESKTOP
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
elif [ "$OS_NAME" = "Darwin" ]; then
  mkdir -p "$HOME/Desktop"
  cat > "$HOME/Desktop/Abrir Mesa.command" << MACCMD
#!/usr/bin/env bash
cd "$LOCAL_PROJECT"
exec "$VENV_PY" "$LOCAL_PROJECT/packaging/launcher.py"
MACCMD
  chmod +x "$HOME/Desktop/Abrir Mesa.command"
fi

if [ "$NO_LAUNCH" = "false" ]; then
  echo "Iniciando Mesa automaticamente..."
  nohup "$VENV_PY" "$LOCAL_PROJECT/packaging/launcher.py" >/dev/null 2>&1 &
  sleep 1
  echo "Mesa iniciada en segundo plano."
fi

echo "Proceso completado correctamente."
