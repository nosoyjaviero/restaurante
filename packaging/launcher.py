import argparse
import ctypes
import http.client
import importlib
import ipaddress
import json
import logging
import os
import secrets
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import datetime, timedelta, timezone as datetime_timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path

from cheroot.wsgi import Server

PREFERRED_PORTS = (8443, 8444, 8445, 8446, 8447, 8448, 8449, 8450)
APP_VERSION_FALLBACK = "1.0.9"

logger = logging.getLogger("mesa.launcher")


def runtime_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parents[1]


def app_version() -> str:
    version_file = runtime_root() / "VERSION"
    if version_file.is_file():
        try:
            text = version_file.read_text(encoding="utf-8").strip()
            if text:
                return text
        except OSError:
            pass
    return APP_VERSION_FALLBACK


def user_data_dir() -> Path:
    override = os.getenv("MESA_DATA_DIR", "").strip()
    if override:
        return Path(override)
    if os.name == "nt":
        base = Path(os.getenv("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.getenv("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    return base / "Mesa"


class _LoggerStream:
    def __init__(self, target_logger: logging.Logger, level: int) -> None:
        self._logger = target_logger
        self._level = level
        self._buffer = ""

    def write(self, message: str) -> int:
        if not message:
            return 0
        self._buffer += message
        while "\n" in self._buffer:
            line, self._buffer = self._buffer.split("\n", 1)
            if line.strip():
                self._logger.log(self._level, line.rstrip())
        return len(message)

    def flush(self) -> None:
        if self._buffer.strip():
            self._logger.log(self._level, self._buffer.rstrip())
            self._buffer = ""

    def isatty(self) -> bool:
        return False


def configure_logging(data_dir: Path) -> Path:
    log_dir = data_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "mesa.log"

    root_logger = logging.getLogger("mesa")
    root_logger.setLevel(logging.INFO)
    root_logger.handlers.clear()

    formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")
    file_handler = RotatingFileHandler(
        log_file,
        maxBytes=1_048_576,
        backupCount=3,
        encoding="utf-8",
    )
    file_handler.setFormatter(formatter)
    root_logger.addHandler(file_handler)

    if sys.stdout is not None and not isinstance(sys.stdout, _LoggerStream):
        stream_handler = logging.StreamHandler(sys.stdout)
        stream_handler.setFormatter(formatter)
        root_logger.addHandler(stream_handler)

    if sys.stdout is None:
        sys.stdout = _LoggerStream(root_logger, logging.INFO)
    if sys.stderr is None:
        sys.stderr = _LoggerStream(root_logger, logging.ERROR)

    return log_file


def _log_and_print(message: str) -> None:
    logger.info(message)


def show_error_dialog(title: str, message: str, log_path: Path | None = None) -> None:
    full_message = message
    if log_path is not None:
        full_message = f"{message}\n\nRegistro de diagnóstico:\n{log_path}"

    if os.name == "nt":
        try:
            ctypes.windll.user32.MessageBoxW(0, full_message, title, 0x10)
            return
        except Exception:
            pass
    elif sys.platform == "darwin":
        try:
            escaped = full_message.replace("\\", "\\\\").replace('"', '\\"')
            escaped_title = title.replace("\\", "\\\\").replace('"', '\\"')
            subprocess.run(
                [
                    "osascript",
                    "-e",
                    f'display alert "{escaped_title}" message "{escaped}" as critical',
                ],
                check=False,
                timeout=10,
            )
            return
        except Exception:
            pass
    else:
        for command in (
            ["zenity", "--error", f"--title={title}", f"--text={full_message}"],
            ["kdialog", "--error", full_message, "--title", title],
        ):
            try:
                result = subprocess.run(command, check=False, timeout=10)
                if result.returncode == 0:
                    return
            except OSError:
                continue

    if sys.stderr is not None:
        print(f"{title}: {full_message}", file=sys.stderr, flush=True)


def copy_to_clipboard(text: str) -> bool:
    if os.name == "nt":
        try:
            subprocess.run(
                ["clip"],
                input=text.encode("utf-8"),
                check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return True
        except Exception:
            return False
    if sys.platform == "darwin":
        try:
            subprocess.run(["pbcopy"], input=text.encode("utf-8"), check=True)
            return True
        except Exception:
            return False
    for command in (
        ["wl-copy"],
        ["xclip", "-selection", "clipboard"],
        ["xsel", "--clipboard", "--input"],
    ):
        try:
            subprocess.run(command, input=text.encode("utf-8"), check=True)
            return True
        except Exception:
            continue
    return False


def open_path_in_os(target: Path) -> None:
    try:
        if os.name == "nt":
            os.startfile(str(target))
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(target)])
        else:
            subprocess.Popen(["xdg-open", str(target)])
    except Exception as error:
        logger.warning("No se pudo abrir %s: %s", target, error)


def verify_running_certificate(data_dir: Path, port: int) -> None:
    try:
        ca = (data_dir / "tls" / "ca-certificate.cer").read_bytes()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(ca))
        with socket.create_connection(("127.0.0.1", port), timeout=3) as connection:
            with context.wrap_socket(connection, server_hostname="127.0.0.1") as secure:
                secure.sendall(b"HEAD / HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
                if not secure.recv(1):
                    raise OSError("El servidor cerró la conexión sin responder.")
    except (OSError, ValueError) as error:
        raise RuntimeError("El certificado del servidor no coincide con la CA local de Mesa; no se instalará. Reinicia Mesa y revisa el registro.") from error


def setup_browser_trust(data_dir: Path, port: int) -> None:
    from certificate_trust import setup_desktop_trust

    try:
        verify_running_certificate(data_dir, port)
        if not setup_desktop_trust(data_dir):
            show_error_dialog(
                "Mesa — Certificado no instalado",
                "La CA de Mesa no se instaló. El navegador seguirá mostrando una advertencia; "
                "no la ignores. Puedes instalarla más tarde siguiendo la guía de seguridad de red.",
            )
    except RuntimeError as error:
        logger.warning("No se pudo configurar la confianza HTTPS: %s", error)
        show_error_dialog("Mesa — No se pudo confiar en el certificado", str(error))


def probe_running_mesa(port: int) -> tuple[str, str | None] | None:
    unverified_ssl = ssl._create_unverified_context()
    for scheme in ("https", "http"):
        conn = None
        try:
            if scheme == "https":
                conn = http.client.HTTPSConnection("127.0.0.1", port, timeout=0.6, context=unverified_ssl)
            else:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=0.6)
            conn.request("GET", "/api/health/")
            response = conn.getresponse()
            body = response.read()
            if response.status != 200:
                continue
            payload = json.loads(body.decode("utf-8"))
            if payload.get("service") == "mesa-api":
                version = payload.get("version")
                return (
                    f"{scheme}://127.0.0.1:{port}/",
                    version if isinstance(version, str) else None,
                )
        except (OSError, http.client.HTTPException, ssl.SSLError, ValueError, TimeoutError):
            continue
        finally:
            if conn is not None:
                conn.close()
    return None


def detect_running_mesa(port: int) -> str | None:
    running = probe_running_mesa(port)
    if running and running[1] == app_version():
        return running[0]
    return None


def _can_bind_port(port: int, lan_address: str | None) -> bool:
    addresses = [("127.0.0.1", port)]
    if lan_address and lan_address != "127.0.0.1":
        addresses.append((lan_address, port))
    listeners: list[socket.socket] = []
    try:
        for address in addresses:
            listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            listeners.append(listener)
            listener.bind(address)
        return True
    except OSError:
        return False
    finally:
        for listener in listeners:
            listener.close()


def available_port(lan_address: str | None = None, preferred_port: int | None = None) -> int:
    if preferred_port is not None:
        if not 1024 <= preferred_port <= 65535:
            raise RuntimeError("El puerto configurado debe estar entre 1024 y 65535.")
        if not _can_bind_port(preferred_port, lan_address):
            raise RuntimeError(
                f"El puerto {preferred_port} guardado por Mesa ya está ocupado. "
                "Cierra la otra instancia de Mesa o libera ese puerto e inténtalo de nuevo."
            )
        return preferred_port

    for candidate in PREFERRED_PORTS:
        if _can_bind_port(candidate, lan_address):
            return candidate

    for _attempt in range(10):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        if lan_address and lan_address != "127.0.0.1":
            if not _can_bind_port(port, lan_address):
                continue
        return port
    raise RuntimeError("No se encontró un puerto libre para iniciar Mesa.")


def read_requested_or_saved_port(data_dir: Path) -> int | None:
    requested_port = os.getenv("MESA_PORT", "").strip()
    if requested_port:
        try:
            return int(requested_port)
        except ValueError as error:
            raise RuntimeError("MESA_PORT debe contener un número de puerto válido.") from error

    port_file = data_dir / "http_port"
    if port_file.exists():
        try:
            return int(port_file.read_text(encoding="utf-8").strip())
        except (OSError, ValueError) as error:
            raise RuntimeError("No se pudo leer el puerto guardado de Mesa.") from error
    return None


def runtime_port(lan_address: str | None, data_dir: Path) -> int:
    port_file = data_dir / "http_port"
    preferred = read_requested_or_saved_port(data_dir)
    try:
        port = available_port(lan_address, preferred_port=preferred)
    except RuntimeError:
        running = probe_running_mesa(preferred) if preferred is not None else None
        if (
            os.getenv("MESA_PORT", "").strip()
            or running is None
            or running[1] == app_version()
        ):
            raise
        logger.warning(
            "La versión %s de Mesa ocupa el puerto guardado %s; iniciando %s en otro puerto.",
            running[1] or "anterior",
            preferred,
            app_version(),
        )
        port = available_port(lan_address)
    try:
        port_file.write_text(str(port), encoding="utf-8")
    except OSError as error:
        raise RuntimeError("No se pudo guardar el puerto local de Mesa.") from error
    return port


def lan_addresses() -> list[str]:
    try:
        addresses = set(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        addresses = set()
    return sorted(
        address for address in addresses
        if _is_private_address(address)
    )


def _is_private_address(address: str) -> bool:
    try:
        parsed = ipaddress.ip_address(address)
    except ValueError:
        return False
    return parsed.version == 4 and parsed.is_private and not parsed.is_loopback


def preferred_lan_address() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 80))
            address = probe.getsockname()[0]
        if _is_private_address(address):
            return address
    except OSError:
        pass
    return next(iter(lan_addresses()), None)


def ensure_lan_certificate(data_dir: Path, bind_host: str) -> tuple[Path, Path]:
    try:
        from cryptography import x509
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
    except ImportError as error:
        raise RuntimeError("No se pudo cargar el soporte HTTPS de Mesa.") from error

    certificate_dir = data_dir / "tls"
    ca_certificate_path = certificate_dir / "ca-certificate.cer"
    ca_private_key_path = certificate_dir / "ca-private-key.pem"
    certificate_path = certificate_dir / "certificate.pem"
    private_key_path = certificate_dir / "private-key.pem"
    address_path = certificate_dir / "address"

    certificate_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name != "nt":
        certificate_dir.chmod(0o700)
    try:
        now = datetime.now(datetime_timezone.utc)
        ca_certificate = None
        ca_private_key = None
        if ca_certificate_path.is_file() and ca_private_key_path.is_file():
            try:
                ca_certificate = x509.load_der_x509_certificate(ca_certificate_path.read_bytes())
                ca_private_key = serialization.load_pem_private_key(
                    ca_private_key_path.read_bytes(),
                    password=None,
                )
                if (
                    ca_certificate.not_valid_after_utc <= now + timedelta(days=30)
                    or ca_certificate.public_key().public_numbers()
                    != ca_private_key.public_key().public_numbers()
                    or not ca_certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
                ):
                    ca_certificate = None
                    ca_private_key = None
            except (OSError, TypeError, ValueError, x509.ExtensionNotFound):
                ca_certificate = None
                ca_private_key = None

        if ca_certificate is None or ca_private_key is None:
            ca_private_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
            ca_subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Mesa local CA")])
            ca_certificate = (
                x509.CertificateBuilder()
                .subject_name(ca_subject)
                .issuer_name(ca_subject)
                .public_key(ca_private_key.public_key())
                .serial_number(x509.random_serial_number())
                .not_valid_before(now - timedelta(minutes=5))
                .not_valid_after(now + timedelta(days=3650))
                .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
                .add_extension(
                    x509.KeyUsage(
                        digital_signature=False,
                        content_commitment=False,
                        key_encipherment=False,
                        data_encipherment=False,
                        key_agreement=False,
                        key_cert_sign=True,
                        crl_sign=True,
                        encipher_only=None,
                        decipher_only=None,
                    ),
                    critical=True,
                )
                .add_extension(
                    x509.SubjectKeyIdentifier.from_public_key(ca_private_key.public_key()),
                    critical=False,
                )
                .sign(ca_private_key, hashes.SHA256())
            )
            ca_private_key_path.write_bytes(ca_private_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            ))
            ca_certificate_path.write_bytes(ca_certificate.public_bytes(serialization.Encoding.DER))

        certificate_bytes = certificate_path.read_bytes() if certificate_path.is_file() else b""
        private_key_bytes = private_key_path.read_bytes() if private_key_path.is_file() else b""
        address_lines = address_path.read_text(encoding="utf-8").splitlines() if address_path.is_file() else []
        address = address_lines[0] if address_lines else ""
        if certificate_bytes and private_key_bytes and address == bind_host:
            try:
                certificate = x509.load_pem_x509_certificate(certificate_bytes)
                private_key = serialization.load_pem_private_key(private_key_bytes, password=None)
                if (
                    certificate.issuer == ca_certificate.subject
                    and certificate.not_valid_after_utc > now + timedelta(days=7)
                    and certificate.public_key().public_numbers()
                    == private_key.public_key().public_numbers()
                    and certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
                    == x509.SubjectAlternativeName([
                        x509.IPAddress(ipaddress.ip_address(bind_host)),
                        x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
                        x509.DNSName("localhost"),
                    ])
                ):
                    certificate.verify_directly_issued_by(ca_certificate)
                    return certificate_path, private_key_path
            except (InvalidSignature, TypeError, ValueError, x509.ExtensionNotFound):
                pass

        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        valid_until = now + timedelta(days=365)
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Mesa local")])
        certificate = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(ca_certificate.subject)
            .public_key(private_key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(valid_until)
            .add_extension(
                x509.SubjectAlternativeName([
                    x509.IPAddress(ipaddress.ip_address(bind_host)),
                    x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
                    x509.DNSName("localhost"),
                ]),
                critical=False,
            )
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(
                x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),
                critical=False,
            )
            .add_extension(
                x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_private_key.public_key()),
                critical=False,
            )
            .sign(ca_private_key, hashes.SHA256())
        )
        private_key_path.write_bytes(private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        ))
        certificate_path.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
        address_path.write_text(f"{bind_host}\n{valid_until.isoformat()}", encoding="utf-8")
        if os.name != "nt":
            private_key_path.chmod(0o600)
            ca_private_key_path.chmod(0o600)
            certificate_path.chmod(0o600)
            address_path.chmod(0o600)
            ca_certificate_path.chmod(0o600)
    except (OSError, ValueError) as error:
        raise RuntimeError("No se pudo generar el certificado HTTPS local de Mesa.") from error
    return certificate_path, private_key_path


def prepare_runtime(data_dir: Path | None = None) -> Path:
    root = runtime_root()
    backend_dir = root / "backend"
    frontend_dir = root / "frontend" / "dist"
    if not (frontend_dir / "index.html").is_file():
        raise FileNotFoundError(f"No se encontró la interfaz compilada: {frontend_dir}")
    if backend_dir.is_dir():
        backend_str = str(backend_dir)
        if backend_str not in sys.path:
            sys.path.insert(0, backend_str)

    if os.name != "nt":
        os.umask(0o077)
    if data_dir is None:
        data_dir = user_data_dir()
    data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name != "nt":
        data_dir.chmod(0o700)
    secret_path = data_dir / "django_secret_key"
    if not secret_path.exists():
        secret_path.write_text(secrets.token_urlsafe(48), encoding="utf-8")
        if os.name != "nt":
            secret_path.chmod(0o600)

    os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings"
    os.environ["DJANGO_SECRET_KEY"] = secret_path.read_text(encoding="utf-8").strip()
    os.environ["MESA_APP_VERSION"] = app_version()
    os.environ["DJANGO_DEBUG"] = "false"
    requested_host = os.getenv("MESA_BIND_HOST", "").strip()
    bind_host = (
        requested_host
        if requested_host
        else preferred_lan_address() or "127.0.0.1"
    )
    lan_mode = bind_host not in {"127.0.0.1", "localhost", "::1"}
    lan_ips = lan_addresses()
    if lan_mode:
        if not _is_private_address(bind_host):
            raise RuntimeError("La IP solicitada no pertenece a una interfaz privada activa de esta computadora.")
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
                listener.bind((bind_host, 0))
        except OSError as error:
            raise RuntimeError("No se pudo usar la IP privada detectada para abrir el acceso QR.") from error
        lan_ips = sorted(set(lan_ips) | {bind_host})
    allowed_hosts = {"127.0.0.1", "localhost", *lan_ips}
    os.environ["DJANGO_ALLOWED_HOSTS"] = ",".join(sorted(allowed_hosts))
    os.environ["DJANGO_DB_PATH"] = str(data_dir / "mesa.sqlite3")
    os.environ["MESA_DATA_DIR"] = str(data_dir)
    os.environ["MESA_FRONTEND_DIST"] = str(frontend_dir)
    os.environ["MESA_LAN_ENABLED"] = "true" if lan_mode else "false"
    os.environ["MESA_LAN_GUEST_ONLY"] = "true" if lan_mode else "false"
    os.environ["MESA_SHUTDOWN_ENABLED"] = "true"
    if lan_mode:
        certificate_path, private_key_path = ensure_lan_certificate(data_dir, bind_host)
        os.environ["MESA_HTTPS"] = "true"
        os.environ["MESA_LAN_ADDRESS"] = bind_host
        os.environ["MESA_TLS_CERTIFICATE"] = str(certificate_path)
        os.environ["MESA_TLS_PRIVATE_KEY"] = str(private_key_path)
    else:
        os.environ["MESA_HTTPS"] = "false"
        os.environ.pop("MESA_LAN_ADDRESS", None)
        os.environ.pop("MESA_TLS_CERTIFICATE", None)
        os.environ.pop("MESA_TLS_PRIVATE_KEY", None)
    return data_dir


def _load_tray_image():
    from PIL import Image, ImageDraw

    root = runtime_root()
    for candidate in (
        root / "packaging" / "icons" / "mesa-tray.png",
        root / "packaging" / "icons" / "mesa.png",
    ):
        if candidate.is_file():
            try:
                return Image.open(candidate).convert("RGBA")
            except OSError:
                pass

    fallback = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(fallback)
    draw.rounded_rectangle([0, 0, 63, 63], radius=14, fill=(114, 129, 104, 255))
    draw.ellipse([16, 16, 48, 48], outline=(255, 255, 255, 255), width=4)
    draw.ellipse([29, 29, 35, 35], fill=(255, 255, 255, 255))
    return fallback


def _run_tray(
    *,
    dashboard_url: str,
    lan_enabled: bool,
    lan_base_url: str,
    data_dir: Path,
    log_path: Path,
    stop_servers,
    shutdown_requested: threading.Event,
    server_threads: list[threading.Thread],
    server_errors: list[Exception],
) -> bool:
    try:
        import pystray
    except Exception as error:
        logger.warning("Bandeja del sistema no disponible (%s); ejecutando en modo segundo plano.", error)
        return False

    stop_requested = threading.Event()
    menu_url = f"{lan_base_url}/menu" if lan_enabled else ""
    waiter_url = f"{lan_base_url}/waiter" if lan_enabled else ""

    def open_dashboard(_icon=None, _item=None) -> None:
        webbrowser.open(dashboard_url, new=2)

    def open_menu(_icon=None, _item=None) -> None:
        if menu_url:
            webbrowser.open(menu_url, new=2)

    def open_waiter(_icon=None, _item=None) -> None:
        if waiter_url:
            webbrowser.open(waiter_url, new=2)

    def copy_lan(icon, _item=None) -> None:
        if lan_base_url and copy_to_clipboard(lan_base_url):
            try:
                icon.notify(f"Enlace copiado: {lan_base_url}", "Mesa")
            except Exception:
                pass

    def open_data(_icon=None, _item=None) -> None:
        open_path_in_os(data_dir)

    def open_logs(_icon=None, _item=None) -> None:
        open_path_in_os(log_path)

    def quit_app(icon, _item=None) -> None:
        stop_requested.set()
        stop_servers()
        icon.stop()

    items = [
        pystray.MenuItem("Abrir Mesa (Panel)", open_dashboard, default=True),
    ]
    if lan_enabled:
        items.extend([
            pystray.MenuItem("Abrir Menú QR", open_menu),
            pystray.MenuItem("Abrir App Mesera", open_waiter),
            pystray.MenuItem(f"Copiar enlace Wi-Fi ({lan_base_url})", copy_lan),
        ])
    items.extend([
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Abrir carpeta de datos", open_data),
        pystray.MenuItem("Ver registro (log)", open_logs),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Salir", quit_app),
    ])

    tooltip = f"Mesa — {lan_base_url}" if lan_enabled else f"Mesa — {dashboard_url}"
    icon = pystray.Icon("mesa", _load_tray_image(), tooltip[:127], pystray.Menu(*items))

    def monitor_servers() -> None:
        while not stop_requested.is_set():
            if shutdown_requested.is_set():
                _log_and_print("Cerrando Mesa por solicitud del panel...")
                quit_app(icon)
                return
            if server_errors or not all(thread.is_alive() for thread in server_threads):
                icon.stop()
                return
            stop_requested.wait(1.0)

    threading.Thread(target=monitor_servers, name="mesa-tray-monitor", daemon=True).start()

    try:
        icon.run()
    except Exception as error:
        logger.warning("No se pudo iniciar el ícono de bandeja (%s); continuando sin bandeja.", error)
        return False

    if not stop_requested.is_set():
        stop_servers()
    return True


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Iniciador local de Mesa")
    parser.add_argument("--console", action="store_true", help="Mostrar salida en consola sin bandeja.")
    parser.add_argument("--no-tray", action="store_true", help="Ejecutar sin ícono en la bandeja.")
    parser.add_argument("--no-browser", action="store_true", help="No abrir el navegador automáticamente.")
    parser.add_argument("--port", type=int, default=None, help="Puerto TCP para servir Mesa.")
    parser.add_argument("--version", action="store_true", help="Mostrar la versión de Mesa y salir.")
    args, _unknown = parser.parse_known_args(argv)
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.version:
        print(f"Mesa {app_version()}")
        return 0

    if args.port is not None:
        os.environ["MESA_PORT"] = str(args.port)

    console_mode = args.console or os.getenv("MESA_CONSOLE", "").lower() in {"1", "true"}
    no_tray = args.no_tray or console_mode or os.getenv("MESA_NO_TRAY", "").lower() in {"1", "true"}

    data_dir = user_data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)
    log_path = configure_logging(data_dir)

    try:
        saved_port = read_requested_or_saved_port(data_dir)
        if saved_port is not None:
            existing_url = detect_running_mesa(saved_port)
            if existing_url:
                _log_and_print(f"Mesa ya está en ejecución en {existing_url}")
                if not args.no_browser:
                    if existing_url.startswith("https://"):
                        setup_browser_trust(data_dir, saved_port)
                    webbrowser.open(existing_url, new=2)
                return 0

        prepare_runtime(data_dir=data_dir)
        import django

        django.setup()
        from config.runtime import shutdown_requested

        shutdown_requested.clear()

        from django.core.management import call_command
        application = importlib.import_module("config.wsgi").application
        call_command("migrate", interactive=False, verbosity=0)

        lan_enabled = os.getenv("MESA_LAN_ENABLED") == "true"
        bind_host = os.getenv("MESA_LAN_ADDRESS", "127.0.0.1").strip()
        try:
            port = runtime_port(
                bind_host if lan_enabled else None,
                data_dir,
            )
        except RuntimeError:
            if saved_port is not None:
                time.sleep(0.5)
                existing_url = detect_running_mesa(saved_port)
                if existing_url:
                    _log_and_print(f"Mesa ya está en ejecución en {existing_url}")
                    if not args.no_browser:
                        if existing_url.startswith("https://"):
                            setup_browser_trust(data_dir, saved_port)
                        webbrowser.open(existing_url, new=2)
                    return 0
            raise

        scheme = "https" if lan_enabled else "http"
        lan_base_url = f"{scheme}://{bind_host}:{port}" if lan_enabled else ""
        if lan_enabled:
            os.environ["MESA_PUBLIC_URL"] = lan_base_url
        else:
            os.environ.pop("MESA_PUBLIC_URL", None)

        server_errors: list[Exception] = []
        bind_addresses = [("127.0.0.1", port)]
        if lan_enabled:
            bind_addresses.append((bind_host, port))

        servers: list[Server] = []
        for address in bind_addresses:
            server = Server(address, application, numthreads=6)
            if lan_enabled:
                from cheroot.ssl.builtin import BuiltinSSLAdapter

                server.ssl_adapter = BuiltinSSLAdapter(
                    os.environ["MESA_TLS_CERTIFICATE"],
                    os.environ["MESA_TLS_PRIVATE_KEY"],
                )
            servers.append(server)

        def stop_servers() -> None:
            for server in servers:
                try:
                    server.stop()
                except Exception:
                    pass

        def run_server(server: Server) -> None:
            try:
                server.start()
            except Exception as error:
                server_errors.append(error)

        server_threads = [
            threading.Thread(target=run_server, args=(server,), name=f"mesa-server-{index}", daemon=True)
            for index, server in enumerate(servers)
        ]
        for server_thread in server_threads:
            server_thread.start()

        dashboard_url = f"{scheme}://127.0.0.1:{port}/"
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if server_errors:
                raise RuntimeError("No se pudo iniciar el servidor Django.") from server_errors[0]
            if not all(server_thread.is_alive() for server_thread in server_threads):
                raise RuntimeError("El servidor Django terminó inesperadamente.")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise TimeoutError("El servidor no estuvo listo dentro del tiempo esperado.")

        _log_and_print(f"Mesa {app_version()} lista en {dashboard_url}")
        if lan_enabled:
            _log_and_print(f"Acceso QR desde la Wi-Fi: {lan_base_url}/menu")
            _log_and_print(f"App de mesera: {lan_base_url}/waiter")

        if not args.no_browser:
            if lan_enabled:
                setup_browser_trust(data_dir, port)
            webbrowser.open(dashboard_url, new=2)

        def handle_signal(_signum, _frame) -> None:
            stop_servers()

        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                signal.signal(sig, handle_signal)
            except (ValueError, OSError):
                pass

        tray_used = False
        if not no_tray:
            tray_used = _run_tray(
                dashboard_url=dashboard_url,
                lan_enabled=lan_enabled,
                lan_base_url=lan_base_url,
                data_dir=data_dir,
                log_path=log_path,
                stop_servers=stop_servers,
                shutdown_requested=shutdown_requested,
                server_threads=server_threads,
                server_errors=server_errors,
            )

        if not tray_used:
            while all(server_thread.is_alive() for server_thread in server_threads) and not server_errors:
                if shutdown_requested.wait(0.25):
                    _log_and_print("Cerrando Mesa por solicitud del panel...")
                    stop_servers()
                    break
                server_threads[0].join(timeout=0.25)

        if server_errors:
            raise RuntimeError("El servidor Django se detuvo.") from server_errors[0]
        return 0
    except KeyboardInterrupt:
        _log_and_print("Cerrando Mesa...")
        return 0
    except Exception as error:
        logger.exception("Error al iniciar Mesa")
        show_error_dialog("Mesa — No se pudo iniciar", str(error), log_path=log_path)
        if console_mode and sys.stdin is not None and sys.stdin.isatty():
            input("Presiona Enter para cerrar esta ventana...")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
