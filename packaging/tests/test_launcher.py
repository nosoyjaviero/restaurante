import http.server
import ipaddress
import json
import logging
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from cryptography import x509
from cryptography.hazmat.primitives import serialization

PACKAGING_DIR = Path(__file__).resolve().parents[1]
if str(PACKAGING_DIR) not in sys.path:
    sys.path.insert(0, str(PACKAGING_DIR))

import generate_icons
import launcher
import certificate_trust


class _MockHealthHandler(http.server.BaseHTTPRequestHandler):
    payload = {"status": "ok", "service": "mesa-api"}

    def do_GET(self):
        if self.path == "/api/health/":
            body = json.dumps(self.payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        return


class PackagingTests(unittest.TestCase):
    def test_generate_icons_produces_valid_multi_format_assets(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            assets = generate_icons.generate_icons(out_dir)
            for key in ("png", "tray", "ico", "icns"):
                self.assertTrue(assets[key].is_file(), f"Falta {key}")
                self.assertGreater(assets[key].stat().st_size, 0)

            with Image.open(assets["png"]) as png:
                self.assertEqual(png.size, (512, 512))
            with Image.open(assets["tray"]) as tray:
                self.assertEqual(tray.size, (64, 64))
            with Image.open(assets["ico"]) as ico:
                self.assertEqual(ico.format, "ICO")

    def test_configure_logging_handles_none_streams_in_windowed_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            original_stdout, original_stderr = sys.stdout, sys.stderr
            try:
                sys.stdout = None
                sys.stderr = None
                log_path = launcher.configure_logging(data_dir)
                print("Mensaje en modo ventana")
                sys.stdout.flush()
                sys.stderr.write("Advertencia de prueba\n")
                sys.stderr.flush()
                for handler in logging.getLogger("mesa").handlers:
                    handler.flush()
                    handler.close()
                logging.getLogger("mesa").handlers.clear()
                text = log_path.read_text(encoding="utf-8")
                self.assertIn("Mensaje en modo ventana", text)
                self.assertIn("Advertencia de prueba", text)
            finally:
                sys.stdout = original_stdout
                sys.stderr = original_stderr

    def test_detect_running_mesa_identifies_active_health_endpoint(self):
        _MockHealthHandler.payload = {
            "status": "ok",
            "service": "mesa-api",
            "version": launcher.app_version(),
        }
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockHealthHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            self.assertEqual(
                launcher.detect_running_mesa(port),
                f"http://127.0.0.1:{port}/",
            )
        finally:
            server.shutdown()
            server.server_close()

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            closed_port = probe.getsockname()[1]
        self.assertIsNone(launcher.detect_running_mesa(closed_port))

    def test_old_running_mesa_does_not_block_starting_a_new_version(self):
        previous_payload = _MockHealthHandler.payload
        _MockHealthHandler.payload = {
            "status": "ok",
            "service": "mesa-api",
        }
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockHealthHandler)
        old_port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                data_dir = Path(tmp)
                (data_dir / "http_port").write_text(str(old_port), encoding="utf-8")
                with patch.dict(os.environ, {"MESA_PORT": ""}, clear=False):
                    new_port = launcher.runtime_port(None, data_dir)

                self.assertNotEqual(new_port, old_port)
                self.assertEqual((data_dir / "http_port").read_text(encoding="utf-8"), str(new_port))
                self.assertIsNone(launcher.detect_running_mesa(old_port))
        finally:
            server.shutdown()
            server.server_close()
            _MockHealthHandler.payload = previous_payload

    def test_available_port_rejects_invalid_and_occupied_preferred_ports(self):
        with self.assertRaises(RuntimeError):
            launcher.available_port(preferred_port=80)

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen(1)
            port = occupied.getsockname()[1]
            with self.assertRaises(RuntimeError):
                launcher.available_port(preferred_port=port)

    def test_lan_certificate_uses_persistent_ca_and_regenerates_for_changed_address(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            certificate_path, private_key_path = launcher.ensure_lan_certificate(data_dir, "192.168.1.20")
            ca_path = data_dir / "tls" / "ca-certificate.cer"
            ca_certificate = x509.load_der_x509_certificate(ca_path.read_bytes())
            certificate = x509.load_pem_x509_certificate(certificate_path.read_bytes())
            private_key = serialization.load_pem_private_key(private_key_path.read_bytes(), password=None)

            self.assertTrue(ca_certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca)
            self.assertEqual(certificate.issuer, ca_certificate.subject)
            self.assertEqual(certificate.public_key().public_numbers(), private_key.public_key().public_numbers())
            san_addresses = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName)
            san_ips = san_addresses.value.get_values_for_type(x509.IPAddress)
            self.assertEqual(
                san_ips,
                [ipaddress.ip_address("192.168.1.20"), ipaddress.ip_address("127.0.0.1")],
            )
            previous_certificate = certificate_path.read_bytes()
            previous_ca = ca_path.read_bytes()

            same_certificate_path, _ = launcher.ensure_lan_certificate(data_dir, "192.168.1.20")
            self.assertEqual(same_certificate_path.read_bytes(), previous_certificate)

            changed_certificate_path, _ = launcher.ensure_lan_certificate(data_dir, "192.168.1.21")
            changed_certificate = x509.load_pem_x509_certificate(changed_certificate_path.read_bytes())
            self.assertNotEqual(changed_certificate_path.read_bytes(), previous_certificate)
            self.assertEqual(changed_certificate.issuer, ca_certificate.subject)
            self.assertEqual(ca_path.read_bytes(), previous_ca)

    def test_lan_certificate_is_reissued_if_the_local_ca_changes(self):
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            data_dir, other_dir = Path(first), Path(second)
            certificate_path, _ = launcher.ensure_lan_certificate(data_dir, "192.168.1.20")
            old_certificate = certificate_path.read_bytes()
            launcher.ensure_lan_certificate(other_dir, "192.168.1.20")
            for name in ("ca-certificate.cer", "ca-private-key.pem"):
                (data_dir / "tls" / name).write_bytes((other_dir / "tls" / name).read_bytes())

            launcher.ensure_lan_certificate(data_dir, "192.168.1.20")
            self.assertNotEqual(certificate_path.read_bytes(), old_certificate)
            certificate = x509.load_pem_x509_certificate(certificate_path.read_bytes())
            ca = x509.load_der_x509_certificate((data_dir / "tls" / "ca-certificate.cer").read_bytes())
            certificate.verify_directly_issued_by(ca)

    def test_windows_certificate_install_requires_confirmation_and_verifies_result(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "tls").mkdir()
            (data_dir / "tls" / "ca-certificate.cer").write_bytes(b"public-ca")
            with patch.object(certificate_trust, "_platform", return_value="windows"), \
                 patch.object(certificate_trust, "_windows_trusted", side_effect=[False, True]), \
                 patch.object(certificate_trust, "_ask_permission", return_value=True) as consent, \
                 patch.object(certificate_trust, "_run") as run, \
                 patch.dict(os.environ, {"SystemRoot": str(data_dir)}, clear=False):
                self.assertTrue(certificate_trust.setup_desktop_trust(data_dir))
                consent.assert_called_once()
                self.assertEqual(run.call_args.args[0][1:4], ["-user", "-addstore", "Root"])

    def test_untrusted_certificate_is_not_installed_without_consent(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "tls").mkdir()
            (data_dir / "tls" / "ca-certificate.cer").write_bytes(b"public-ca")
            with patch.object(certificate_trust, "_platform", return_value="windows"), \
                 patch.object(certificate_trust, "_windows_trusted", return_value=False), \
                 patch.object(certificate_trust, "_ask_permission", return_value=False), \
                 patch.object(certificate_trust, "_run") as run:
                self.assertFalse(certificate_trust.setup_desktop_trust(data_dir))
                run.assert_not_called()

    def test_linux_installs_and_rechecks_selected_browser_databases(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "tls").mkdir()
            (data_dir / "tls" / "ca-certificate.cer").write_bytes(b"public-ca")
            database = data_dir / "browser"
            database.mkdir()
            (database / "cert9.db").touch()
            with patch.object(certificate_trust, "_platform", return_value="linux"), \
                 patch.object(certificate_trust.shutil, "which", return_value="/usr/bin/certutil"), \
                 patch.object(certificate_trust, "_linux_databases", return_value=[(database, False)]), \
                 patch.object(certificate_trust, "_nss_trusted", side_effect=[False, False, True]), \
                 patch.object(certificate_trust, "_ask_permission", return_value=True), \
                 patch.object(certificate_trust, "_run") as run:
                self.assertTrue(certificate_trust.setup_desktop_trust(data_dir))
                self.assertIn("-A", run.call_args.args[0])
                self.assertIn("C,,", run.call_args.args[0])

    def test_linux_nss_trust_checks_certificate_as_well_as_flags(self):
        with tempfile.TemporaryDirectory() as tmp:
            database = Path(tmp)
            (database / "cert9.db").touch()
            listing = subprocess.CompletedProcess([], 0, stdout="Mesa local CA abc  C,,\n", stderr="")
            public_cert = subprocess.CompletedProcess([], 0, stdout=ssl.DER_cert_to_PEM_cert(b"certificate"), stderr="")
            with patch.object(certificate_trust, "_run", side_effect=[listing, public_cert]):
                self.assertTrue(certificate_trust._nss_trusted("certutil", database, "Mesa local CA abc", b"certificate"))
            with patch.object(certificate_trust, "_run", side_effect=[listing, public_cert]):
                self.assertFalse(certificate_trust._nss_trusted("certutil", database, "Mesa local CA abc", b"other"))

    def test_linux_finds_chrome_and_existing_firefox_profiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            firefox = home / ".mozilla" / "firefox"
            profile = firefox / "profile"
            profile.mkdir(parents=True)
            (profile / "cert9.db").touch()
            (firefox / "profiles.ini").write_text("[Profile0]\nIsRelative=1\nPath=profile\n", encoding="utf-8")
            version = subprocess.CompletedProcess([], 0, stdout="Google Chrome 146.0.0.0", stderr="")
            with patch.object(certificate_trust.shutil, "which", side_effect=lambda name: "/usr/bin/google-chrome" if name == "google-chrome" else None), \
                 patch.object(certificate_trust, "_run", return_value=version):
                databases = certificate_trust._linux_databases(home)
            self.assertIn((home / ".local" / "share" / "pki" / "nssdb", True), databases)
            self.assertIn((profile.resolve(), False), databases)

    def test_macos_import_checks_trust_after_consent(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "tls").mkdir()
            (data_dir / "tls" / "ca-certificate.cer").write_bytes(b"public-ca")
            keychain = subprocess.CompletedProcess([], 0, stdout='"/Users/example/login.keychain-db"\n', stderr="")
            with patch.object(certificate_trust, "_platform", return_value="macos"), \
                 patch.object(certificate_trust, "_mac_trusted", side_effect=[False, True]), \
                 patch.object(certificate_trust, "_ask_permission", return_value=True), \
                 patch.object(certificate_trust, "_run", return_value=keychain) as run:
                self.assertTrue(certificate_trust.setup_desktop_trust(data_dir))
                self.assertEqual(run.call_args.args[0][1:4], ["add-trusted-cert", "-r", "trustRoot"])

    def test_failed_trust_verification_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp)
            (data_dir / "tls").mkdir()
            (data_dir / "tls" / "ca-certificate.cer").write_bytes(b"public-ca")
            with patch.object(certificate_trust, "_platform", return_value="windows"), \
                 patch.object(certificate_trust, "_windows_trusted", return_value=False), \
                 patch.object(certificate_trust, "_ask_permission", return_value=True), \
                 patch.object(certificate_trust, "_run"), \
                 patch.dict(os.environ, {"SystemRoot": str(data_dir)}, clear=False):
                with self.assertRaisesRegex(RuntimeError, "no se pudo comprobar"):
                    certificate_trust.setup_desktop_trust(data_dir)

    def test_mismatched_running_certificate_is_not_installed(self):
        with patch.object(launcher, "verify_running_certificate", side_effect=RuntimeError("certificado incorrecto")), \
             patch.object(certificate_trust, "setup_desktop_trust") as install, \
             patch.object(launcher, "show_error_dialog") as dialog:
            launcher.setup_browser_trust(Path("test"), 12345)
            install.assert_not_called()
            dialog.assert_called_once()

    def test_running_certificate_is_verified_against_local_ca(self):
        with tempfile.TemporaryDirectory() as tmp, socket.socket() as listener:
            data_dir = Path(tmp)
            certificate, key = launcher.ensure_lan_certificate(data_dir, "192.168.1.20")
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(certificate, key)
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            listener.settimeout(5)
            errors = []

            def serve_once():
                try:
                    with listener.accept()[0] as connection:
                        with context.wrap_socket(connection, server_side=True) as secure:
                            secure.recv(1024)
                            secure.sendall(b"HTTP/1.0 200 OK\r\n\r\n")
                except (OSError, ssl.SSLError) as error:
                    errors.append(error)

            server = threading.Thread(target=serve_once)
            server.start()
            try:
                launcher.verify_running_certificate(data_dir, listener.getsockname()[1])
            finally:
                server.join(timeout=6)
            self.assertFalse(server.is_alive())
            self.assertEqual(errors, [])

    def test_user_data_dir_honors_env_override_and_prepare_runtime_initializes_env(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "custom-data"
            with patch.dict(os.environ, {"MESA_DATA_DIR": str(data_dir), "MESA_BIND_HOST": "127.0.0.1"}, clear=False):
                self.assertEqual(launcher.user_data_dir(), data_dir)
                resolved = launcher.prepare_runtime(data_dir=data_dir)
                self.assertEqual(resolved, data_dir)
                self.assertTrue((data_dir / "django_secret_key").is_file())
                self.assertEqual(os.environ["DJANGO_DB_PATH"], str(data_dir / "mesa.sqlite3"))
                self.assertEqual(os.environ["MESA_LAN_ENABLED"], "false")
                self.assertEqual(os.environ["MESA_SHUTDOWN_ENABLED"], "true")
                self.assertEqual(os.environ["MESA_HTTPS"], "false")
                self.assertEqual(os.environ["MESA_APP_VERSION"], launcher.app_version())

    def test_tray_image_loads_without_errors(self):
        import pystray  # noqa: F401

        image = launcher._load_tray_image()
        self.assertEqual(image.mode, "RGBA")
        self.assertGreater(image.width, 0)
        self.assertGreater(image.height, 0)

    def test_windows_bootstrapper_compiles_and_checks_environment(self):
        if os.name != "nt":
            self.skipTest("Prueba específica de Windows")
        import subprocess

        root = PACKAGING_DIR.parent
        build_script = PACKAGING_DIR / "bootstrap" / "build_bootstrapper.ps1"
        built = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(build_script)],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(built.returncode, 0, built.stderr + built.stdout)

        exe_path = root / "release" / "Instalar-Mesa-Entorno.exe"
        self.assertTrue(exe_path.is_file())
        check = subprocess.run(
            [str(exe_path), "--check-only"],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(check.returncode, 0, check.stderr + check.stdout)
        self.assertIn("Proyecto local:", check.stdout)


if __name__ == "__main__":
    unittest.main()
