import configparser
import hashlib
import os
import re
import shutil
import ssl
import subprocess
import sys
from pathlib import Path


def _platform() -> str:
    return "windows" if os.name == "nt" else "macos" if sys.platform == "darwin" else "linux"


def _run(command: list[str], *, check: bool = True) -> subprocess.CompletedProcess:
    try:
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=60,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError(f"No se pudo ejecutar {command[0]}: {error}") from error
    if check and result.returncode:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip() or f"Falló {command[0]}.")
    return result


def _windows_trusted(ca: bytes) -> bool:
    try:
        return any(
            cert == ca and encoding == "x509_asn" and (trust is True or "1.3.6.1.5.5.7.3.1" in trust)
            for cert, encoding, trust in ssl.enum_certificates("ROOT")
        )
    except OSError as error:
        raise RuntimeError(f"No se pudo consultar el almacén de certificados: {error}") from error


def _mac_trusted(leaf: Path) -> bool:
    result = _run(["/usr/bin/security", "verify-cert", "-c", str(leaf), "-p", "ssl", "-s", "127.0.0.1"], check=False)
    return result.returncode == 0


def _linux_databases(home: Path) -> list[tuple[Path, bool]]:
    databases: list[tuple[Path, bool]] = []
    browser = next((path for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser") if (path := shutil.which(name))), None)
    if browser:
        old = home / ".pki" / "nssdb"
        version = re.search(r"\b(\d+)\.", _run([browser, "--version"]).stdout)
        if not version:
            raise RuntimeError("No se pudo determinar la versión de Chrome o Chromium.")
        databases.append((old if old.is_dir() or int(version.group(1)) < 146 else home / ".local" / "share" / "pki" / "nssdb", True))
    profiles_file = home / ".mozilla" / "firefox" / "profiles.ini"
    if profiles_file.is_file():
        config = configparser.ConfigParser(interpolation=None)
        try:
            with profiles_file.open(encoding="utf-8") as file:
                config.read_file(file)
            for section in config.sections():
                if not section.startswith("Profile"):
                    continue
                path = Path(config[section]["Path"])
                if config[section].get("IsRelative", "1") == "1":
                    path = profiles_file.parent / path
                path = path.resolve()
                if not path.is_relative_to(home.resolve()):
                    raise RuntimeError("Hay un perfil de Firefox fuera de la carpeta del usuario; instala la CA manualmente en ese perfil.")
                if (path / "cert9.db").is_file():
                    databases.append((path, False))
        except (OSError, configparser.Error, KeyError) as error:
            raise RuntimeError(f"No se pudieron leer los perfiles de Firefox: {error}") from error
    if not databases:
        raise RuntimeError("No se encontró Chrome ni un perfil de Firefox preparado. Abre el navegador una vez y reinicia Mesa.")
    return list(dict.fromkeys(databases))


def _nss_trusted(tool: str, database: Path, nickname: str, ca: bytes) -> bool:
    if not (database / "cert9.db").is_file():
        return False
    result = _run([tool, "-d", f"sql:{database}", "-L"])
    for line in result.stdout.splitlines():
        parts = line.rsplit(None, 1)
        if len(parts) == 2 and parts[0] == nickname:
            if "C" not in parts[1].split(",")[0]:
                return False
            pem = _run([tool, "-d", f"sql:{database}", "-L", "-n", nickname, "-a"]).stdout
            try:
                return ssl.PEM_cert_to_DER_cert(pem) == ca
            except ValueError as error:
                raise RuntimeError("No se pudo leer el certificado instalado en el navegador.") from error
    return False


def _ask_permission(message: str) -> bool:
    if _platform() == "windows":
        import ctypes
        result = ctypes.windll.user32.MessageBoxW(0, message, "Mesa — Certificado local", 0x134)
        if not result:
            raise RuntimeError("No se pudo mostrar la confirmación del certificado.")
        return result == 6
    if _platform() == "macos":
        script = 'on run argv\n display dialog (item 1 of argv) with title "Mesa — Certificado local" buttons {"Cancelar", "Instalar"} default button "Cancelar" with icon caution\nend run'
        result = _run(["/usr/bin/osascript", "-e", script, message], check=False)
        if result.returncode and "-128" not in result.stderr:
            raise RuntimeError(result.stderr.strip() or "No se pudo mostrar la confirmación del certificado.")
        return result.returncode == 0 and "button returned:Instalar" in result.stdout
    if shutil.which("zenity"):
        command = ["zenity", "--question", "--title=Mesa — Certificado local", f"--text={message}"]
    elif shutil.which("kdialog"):
        command = ["kdialog", "--yesno", message, "--title", "Mesa — Certificado local"]
    else:
        raise RuntimeError("No hay un diálogo gráfico disponible para solicitar autorización.")
    result = _run(command, check=False)
    if result.returncode not in (0, 1):
        raise RuntimeError(result.stderr.strip() or "No se pudo mostrar la confirmación del certificado.")
    return result.returncode == 0


def setup_desktop_trust(data_dir: Path) -> bool:
    ca_path = data_dir / "tls" / "ca-certificate.cer"
    leaf_path = data_dir / "tls" / "certificate.pem"
    try:
        ca = ca_path.read_bytes()
    except OSError as error:
        raise RuntimeError(f"No se pudo leer el certificado público de Mesa: {error}") from error

    nickname = "Mesa local CA " + hashlib.sha256(ca).hexdigest()[:16]
    tool = None
    databases: list[tuple[Path, bool]] = []
    if _platform() == "windows":
        trusted = _windows_trusted(ca)
    elif _platform() == "macos":
        trusted = _mac_trusted(leaf_path)
    else:
        tool = shutil.which("certutil")
        if not tool:
            raise RuntimeError("Falta certutil de NSS. En Ubuntu instala libnss3-tools; en Fedora instala nss-tools y vuelve a iniciar Mesa.")
        databases = _linux_databases(Path.home())
        trusted = all(_nss_trusted(tool, database, nickname, ca) for database, _ in databases)
    if trusted:
        return True

    scope = "los perfiles de Chrome y Firefox encontrados de tu usuario" if tool else "el almacén de certificados de tu usuario"
    message = (
        f"Para abrir Mesa sin advertencias HTTPS, instala su autoridad certificadora local en {scope}.\n\n"
        "Una autoridad confiable puede validar certificados para otros sitios. Usa Mesa solo en equipos propios "
        "y protege sus claves privadas. Los teléfonos necesitan instalar la CA por separado. "
        "Después de instalarla, cierra y vuelve a abrir el navegador.\n\n"
        "¿Autorizas instalar la CA pública de esta instalación?"
    )
    if not _ask_permission(message):
        return False

    if _platform() == "windows":
        certutil = str(Path(os.environ["SystemRoot"]) / "System32" / "certutil.exe")
        _run([certutil, "-user", "-addstore", "Root", str(ca_path)])
        trusted = _windows_trusted(ca)
    elif _platform() == "macos":
        keychain = _run(["/usr/bin/security", "login-keychain", "-d", "user"]).stdout.strip().strip('"')
        if not keychain:
            raise RuntimeError("No se encontró el llavero del usuario.")
        _run(["/usr/bin/security", "add-trusted-cert", "-r", "trustRoot", "-k", keychain, str(ca_path)])
        trusted = _mac_trusted(leaf_path)
    else:
        for database, create in databases:
            if _nss_trusted(tool, database, nickname, ca):
                continue
            if create and not (database / "cert9.db").exists():
                if (database / "cert8.db").exists():
                    raise RuntimeError("El navegador usa un almacén NSS antiguo; importa la CA manualmente desde sus ajustes.")
                try:
                    database.mkdir(parents=True, exist_ok=True)
                except OSError as error:
                    raise RuntimeError(f"No se pudo preparar el almacén del navegador: {error}") from error
                _run([tool, "-d", f"sql:{database}", "-N", "--empty-password"])
            _run([tool, "-d", f"sql:{database}", "-A", "-t", "C,,", "-n", nickname, "-i", str(ca_path)])
        trusted = all(_nss_trusted(tool, database, nickname, ca) for database, _ in databases)
    if not trusted:
        raise RuntimeError("La CA se intentó instalar, pero no se pudo comprobar su confianza. Revisa la configuración del navegador y reinícialo.")
    return True
