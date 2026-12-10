import http.server
import ipaddress
import json
import logging
import os
import socket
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
