#!/usr/bin/env bash
set -euo pipefail

run_as_admin() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Se necesitan permisos de administrador para instalar la voz." >&2
    return 1
  fi
}

if command -v apt-get >/dev/null 2>&1; then
  packages=(speech-dispatcher speech-dispatcher-espeak-ng espeak-ng)
  missing=false
  for package in "${packages[@]}"; do
    if ! dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -qx 'install ok installed'; then
      missing=true
    fi
  done
  if [ "$missing" = true ]; then
    echo "Instalando voz local en español mediante apt..."
    run_as_admin apt-get update
    run_as_admin apt-get install -y "${packages[@]}"
  fi
elif command -v dnf >/dev/null 2>&1; then
  packages=(speech-dispatcher speech-dispatcher-espeak-ng espeak-ng)
  if ! rpm -q "${packages[@]}" >/dev/null 2>&1; then
    echo "Instalando voz local en español mediante dnf..."
    run_as_admin dnf install -y "${packages[@]}"
  fi
elif command -v pacman >/dev/null 2>&1; then
  packages=(speech-dispatcher espeak-ng)
  if ! pacman -Q "${packages[@]}" >/dev/null 2>&1; then
    echo "Instalando voz local en español mediante pacman..."
    run_as_admin pacman -S --needed --noconfirm "${packages[@]}"
  fi
else
  echo "Gestor de paquetes no soportado: instala Speech Dispatcher y eSpeak NG manualmente." >&2
  exit 1
fi

echo "Componentes de voz instalados. Reinicia el navegador y activa los avisos en Mesa."
