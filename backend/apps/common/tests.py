import json
import os
import uuid
from datetime import timedelta
from decimal import Decimal, ROUND_HALF_UP
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse
from urllib.error import URLError

from django.core.cache import cache
from django.test import Client, TestCase
from django.urls import reverse
from django.test.utils import override_settings

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from PIL import Image

from apps.menu.models import MenuProduct
from apps.floorplan.models import FloorPlanConfiguration
from apps.orders.models import CashSession, Order, OrderItem, Payment, PaymentRequest, TableAccess, TableSession, WaiterCall
from apps.restaurants.models import BusinessProfile


class HealthCheckTests(TestCase):
    def test_health_check_returns_ok(self):
        response = self.client.get(reverse("health-check"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok", "service": "mesa-api", "version": "development"})


class FrontendServingTests(TestCase):
    def setUp(self):
        self.temp_dir = TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.frontend_dir = Path(self.temp_dir.name)
        (self.frontend_dir / "assets").mkdir()
        (self.frontend_dir / "index.html").write_text("<!doctype html><title>Mesa</title>", encoding="utf-8")
        (self.frontend_dir / "assets" / "app.js").write_text("console.log('mesa');", encoding="utf-8")
        settings_override = override_settings(FRONTEND_DIST_DIR=self.frontend_dir)
        settings_override.enable()
        self.addCleanup(settings_override.disable)

    def test_root_serves_the_frontend(self):
        response = self.client.get(reverse("frontend-index"))

        self.assertEqual(response.status_code, 200)
        content = b"".join(response.streaming_content)
        response.close()
        self.assertIn(b"<title>Mesa</title>", content)

    def test_frontend_asset_is_served_and_missing_asset_is_not_found(self):
        response = self.client.get("/assets/app.js")

        self.assertEqual(response.status_code, 200)
        self.assertIn(response["Content-Type"], {"application/javascript", "text/javascript"})
        content = b"".join(response.streaming_content)
        response.close()
        self.assertEqual(content, b"console.log('mesa');")
        self.assertEqual(self.client.get("/assets/missing.js").status_code, 404)


class DashboardSecurityTests(TestCase):
    def setUp(self):
        self.media_dir = TemporaryDirectory()
        self.addCleanup(self.media_dir.cleanup)
        media_override = override_settings(MEDIA_ROOT=Path(self.media_dir.name))
        media_override.enable()
        self.addCleanup(media_override.disable)
        cache.clear()
        self.addCleanup(cache.clear)
        self.client = Client(enforce_csrf_checks=True)
        status = self.client.get(reverse("dashboard-status")).json()
        self.csrf_token = status["csrfToken"]

    def request_json(self, path, data, **extra):
        return self.client.post(
            path,
            data=data,
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
            **extra,
        )

    def test_guest_csrf_endpoint_does_not_expose_dashboard_status(self):
        self.configure_dashboard()
        response = self.client.get(reverse("guest-csrf-token"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(set(response.json()), {"csrfToken"})
        self.assertTrue(response.json()["csrfToken"])

    def test_desktop_shutdown_requires_local_owner_and_autoexecutable(self):
        self.configure_dashboard()
        shutdown_url = reverse("desktop-shutdown")

        with patch.dict(os.environ, {"MESA_SHUTDOWN_ENABLED": "true"}):
            local_status = self.client.get(reverse("dashboard-status")).json()
            remote_status = self.client.get(
                reverse("dashboard-status"),
                REMOTE_ADDR="192.168.1.50",
            ).json()
        self.assertTrue(local_status["shutdownEnabled"])
        self.assertFalse(remote_status["shutdownEnabled"])

        with patch.dict(os.environ, {"MESA_SHUTDOWN_ENABLED": "false"}):
            unavailable = self.request_json(shutdown_url, {})
        self.assertEqual(unavailable.status_code, 503)

        remote = self.request_json(shutdown_url, {}, REMOTE_ADDR="192.168.1.50")
        self.assertEqual(remote.status_code, 403)

        staff_user = get_user_model().objects.create_user(
            username="staff-shutdown-test",
            password="staff-long-password",
            is_staff=True,
        )
        self.client.logout()
        self.client.force_login(staff_user)
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        with patch.dict(os.environ, {"MESA_SHUTDOWN_ENABLED": "true"}):
            denied = self.request_json(shutdown_url, {})
        self.assertEqual(denied.status_code, 403)

        owner = get_user_model().objects.get(username="admin")
        self.client.force_login(owner)
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        with (
            patch.dict(os.environ, {"MESA_SHUTDOWN_ENABLED": "true"}),
            patch("apps.common.dashboard_views.threading.Timer") as shutdown_timer,
        ):
            accepted = self.request_json(shutdown_url, {})

        self.assertEqual(accepted.status_code, 200, accepted.content)
        self.assertEqual(accepted.json(), {"shuttingDown": True})
        shutdown_timer.assert_called_once()
        shutdown_timer.return_value.start.assert_called_once_with()

    def test_theme_palette_is_validated_and_shared_with_guest_menu(self):
        self.configure_dashboard()
        palette = {
            "light": {
                "accent": "#456789",
                "background": "#F8F9FA",
                "surface": "#FFFFFF",
                "elevatedSurface": "#E8EAED",
                "text": "#202124",
                "mutedText": "#5F6368",
                "border": "#DADCE0",
                "success": "#188038",
                "warning": "#B06000",
                "danger": "#D93025",
            },
            "dark": {
                "accent": "#ABCDEF",
                "background": "#101112",
                "surface": "#202122",
                "elevatedSurface": "#303134",
                "text": "#F1F2F3",
                "mutedText": "#BDC1C6",
                "border": "#5F6368",
                "success": "#81C995",
                "warning": "#FDD663",
                "danger": "#F28B82",
            },
        }
        response = self.client.patch(
            "/api/business/",
            data=json.dumps({"themePalette": palette}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["themePalette"], palette)
        self.assertEqual(
            self.client.get("/api/business/branding/").json()["themePalette"],
            palette,
        )

        invalid_palette = {**palette, "dark": {**palette["dark"], "accent": "red"}}
        invalid_response = self.client.patch(
            "/api/business/",
            data=json.dumps({"themePalette": invalid_palette}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(invalid_response.status_code, 400)
        self.assertEqual(
            self.client.get("/api/business/branding/").json()["themePalette"],
            palette,
        )

    def test_pos_glass_setting_is_shared_validated_and_requires_management_permission(self):
        self.configure_dashboard()
        branding = "/api/business/branding/"
        self.assertTrue(self.client.get(branding).json()["posLiquidGlass"])
        response = self.client.patch("/api/business/", data=json.dumps({"posLiquidGlass": False}), content_type="application/json", HTTP_X_CSRFTOKEN=self.csrf_token)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["posLiquidGlass"])
        self.assertFalse(Client().get(branding).json()["posLiquidGlass"])
        invalid = self.client.patch("/api/business/", data=json.dumps({"posLiquidGlass": "true"}), content_type="application/json", HTTP_X_CSRFTOKEN=self.csrf_token)
        self.assertEqual(invalid.status_code, 400)
        self.assertFalse(BusinessProfile.get_current().pos_liquid_glass)
        viewer = get_user_model().objects.create_user("glass-viewer", password="long-test-password", is_staff=True)
        viewer.user_permissions.add(Permission.objects.get(content_type__app_label="restaurants", codename="view_business"))
        self.client.force_login(viewer)
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        denied = self.client.patch("/api/business/", data=json.dumps({"posLiquidGlass": True}), content_type="application/json", HTTP_X_CSRFTOKEN=self.csrf_token)
        self.assertEqual(denied.status_code, 403)
        self.assertFalse(BusinessProfile.get_current().pos_liquid_glass)

    def test_qr_scan_notifies_only_its_location_without_opening_a_session(self):
        self.configure_dashboard()
        seat = TableAccess.objects.create(
            floor_id="salon-principal", table_id=1, seat_index=2, token="a" * 32,
        )
        table = TableAccess.objects.create(
            floor_id="salon-principal", table_id=1, token="b" * 32,
        )
        guest = Client(enforce_csrf_checks=True)
        csrf = guest.get(reverse("guest-csrf-token")).json()["csrfToken"]
        session_url = f"/api/orders/guest/session/?qrToken={seat.token}"
        self.assertEqual(guest.get(session_url).json()["status"], "not_started")
        self.assertEqual(self.client.get("/api/orders/sessions/?floorId=salon-principal").json()["recentScans"], [])

        with override_settings(LAN_GUEST_ONLY=True):
            scan = guest.post(
                "/api/orders/guest/qr-scan/",
                data=json.dumps({"qrToken": seat.token}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=csrf,
                REMOTE_ADDR="192.168.1.15",
            )
        self.assertEqual(scan.status_code, 200, scan.content)
        result = self.client.get("/api/orders/sessions/?floorId=salon-principal").json()
        self.assertEqual(result["sessions"], [])
        self.assertEqual([(scan["tableId"], scan["seatIndex"]) for scan in result["recentScans"]], [(1, 2)])
        self.assertFalse(TableSession.objects.exists())
        self.assertEqual(self.client.get("/api/orders/sessions/?floorId=terraza").json()["recentScans"], [])
        self.assertEqual(guest.get("/api/orders/sessions/?floorId=salon-principal").status_code, 401)

        guest.get(session_url)
        seat.refresh_from_db()
        scanned_at = seat.last_scanned_at
        guest.get(session_url)
        seat.refresh_from_db()
        self.assertEqual(seat.last_scanned_at, scanned_at)
        seat.last_scanned_at = timezone.now() - timedelta(seconds=31)
        seat.save(update_fields=["last_scanned_at"])
        self.assertEqual(self.client.get("/api/orders/sessions/?floorId=salon-principal").json()["recentScans"], [])

        response = guest.post(
            "/api/orders/guest/qr-scan/", data=json.dumps({"qrToken": table.token}),
            content_type="application/json", HTTP_X_CSRFTOKEN=csrf,
        )
        self.assertEqual(response.status_code, 200)
        scans = self.client.get("/api/orders/sessions/?floorId=salon-principal").json()["recentScans"]
        self.assertEqual([(scan["tableId"], scan["seatIndex"]) for scan in scans], [(1, None)])

        table.enabled = False
        table.save(update_fields=["enabled"])
        for token in ("invalid", table.token):
            response = guest.post(
                "/api/orders/guest/qr-scan/", data=json.dumps({"qrToken": token}),
                content_type="application/json", HTTP_X_CSRFTOKEN=csrf,
            )
            self.assertEqual(response.status_code, 400)
        self.assertEqual(
            guest.post("/api/orders/guest/qr-scan/", data=json.dumps({"qrToken": seat.token}), content_type="application/json").status_code,
            403,
        )

    def test_table_qr_can_be_scoped_to_one_seat(self):
        self.configure_dashboard()
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            qr = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 1,
                "seatIndex": 2,
            })
        self.assertEqual(qr.status_code, 200)
        self.assertEqual(qr.json()["seatIndex"], 2)
        self.assertIn("Silla 3", qr.json()["tableName"])
        token = parse_qs(urlparse(qr.json()["url"]).query)["qrToken"][0]
        guest_client = Client(enforce_csrf_checks=True)
        guest_csrf = guest_client.get(reverse("guest-csrf-token")).json()["csrfToken"]
        session = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": token, "customerName": "Silla tres"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertIn(session.status_code, {200, 201})
        approved = self.approve_guest_access(session.json()["session"]["id"])
        self.assertEqual(approved.status_code, 200, approved.content)
        product = MenuProduct.objects.first()
        order = guest_client.post(
            "/api/orders/guest/",
            data=json.dumps({
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": "Silla tres",
                "seatIndex": 0,
                "items": [{"productId": str(product.pk), "quantity": 1}],
                "qrToken": token,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(order.status_code, 201)
        self.assertEqual(order.json()["order"]["seatIndex"], 2)

    def test_waiter_order_from_qr_is_approved_but_not_attached_to_customer_session(self):
        self.configure_dashboard()
        guest_client, _guest_csrf, qr_token = self.open_guest_table()
        active_session = TableSession.objects.get(
            access__floor_id="salon-principal",
            access__table_id=1,
        )
        self.assertEqual(active_session.status, TableSession.Status.OPEN)
        resolved = self.request_json("/api/orders/waiter/resolve-qr/", {"qrToken": qr_token})
        self.assertEqual(resolved.status_code, 200, resolved.content)
        self.assertEqual(resolved.json()["target"]["tableId"], 1)

        product = MenuProduct.objects.first()
        order_payload = {
            "qrToken": qr_token,
            "customer": "Cliente presencial",
            "items": [{"productId": str(product.pk), "quantity": 1}],
        }
        rejected = self.request_json(
            "/api/orders/waiter/orders/",
            {**order_payload, "password": "incorrecta"},
        )
        self.assertEqual(rejected.status_code, 403)
        self.assertEqual(Order.objects.count(), 0)

        created = self.request_json(
            "/api/orders/waiter/orders/",
            {**order_payload, "password": "restaurant-long-password"},
        )
        self.assertEqual(created.status_code, 201, created.content)
        created_order = Order.objects.get()
        self.assertIsNone(created_order.session_id)
        self.assertTrue(created_order.is_approved)
        self.assertEqual(created_order.approved_by.username, "admin")
        active_session.refresh_from_db()
        self.assertEqual(active_session.status, TableSession.Status.OPEN)

        guest_account = guest_client.get(
            f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={qr_token}"
        )
        self.assertEqual(guest_account.status_code, 200)
        self.assertEqual(guest_account.json()["orders"], [])

    def test_guest_order_waits_for_staff_approval_before_kitchen(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        product = MenuProduct.objects.filter(
            fulfillment=MenuProduct.Fulfillment.KITCHEN,
            available=True,
        ).first()
        self.assertIsNotNone(product)

        created = self.create_guest_order(guest_client, guest_csrf, qr_token, "Ana", product.pk)
        self.assertEqual(created.status_code, 201, created.content)
        order_id = created.json()["order"]["id"]
        order = Order.objects.get(pk=order_id)
        self.assertFalse(order.is_approved)
        self.assertFalse(created.json()["order"]["isApproved"])
        self.assertEqual(created.json()["order"]["items"][0]["fulfillment"], "kitchen")
        self.assertEqual(created.json()["order"]["items"][0]["status"], "pending")

        approved = self.request_json(
            f"/api/orders/{order_id}/action/",
            {"action": "approve"},
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        order.refresh_from_db()
        self.assertTrue(order.is_approved)
        self.assertIsNotNone(order.approved_by_id)

    def configure_dashboard(self):
        response = self.request_json(
            reverse("dashboard-setup"),
            {"password": "restaurant-long-password", "confirmation": "restaurant-long-password"},
        )
        self.assertEqual(response.status_code, 201)
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        CashSession.objects.create(opening_amount=0, opened_by=get_user_model().objects.get(is_superuser=True))

    def open_guest_table(self, approve=True, client_id=None):
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            qr = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 1,
            })
        self.assertEqual(qr.status_code, 200)
        token = parse_qs(urlparse(qr.json()["url"]).query)["qrToken"][0]
        guest_client = Client(enforce_csrf_checks=True)
        csrf_token = guest_client.get(reverse("guest-csrf-token")).json()["csrfToken"]
        session_payload = {"qrToken": token, "customerName": "Ana"}
        if client_id:
            session_payload["clientId"] = client_id
        session = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps(session_payload),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        self.assertIn(session.status_code, {200, 201})
        if approve and session.json()["session"]["approvalStatus"] == "pending":
            reviewed = self.approve_guest_access(session.json()["session"]["id"])
            self.assertEqual(reviewed.status_code, 200, reviewed.content)
        return guest_client, csrf_token, token

    def approve_guest_access(self, session_id):
        return self.request_json("/api/orders/sessions/", {
            "action": "approve_access",
            "sessionId": session_id,
        })

    def test_guest_access_request_blocks_menu_orders_until_staff_approval(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table(approve=False)
        session_response = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}")
        guest_session = session_response.json()["session"]
        self.assertEqual(guest_session["approvalStatus"], "pending")
        self.assertEqual(guest_session["customerName"], "Ana")
        self.assertTrue(guest_session["isConnected"])

        catalog = self.client.get("/api/menu/").json()
        product_id = catalog["products"][0]["id"]
        query = f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={qr_token}"
        self.assertEqual(guest_client.get(query).status_code, 403)
        self.assertEqual(self.create_guest_order(guest_client, guest_csrf, qr_token, "Ana", product_id).status_code, 403)
        floor_sessions = self.client.get("/api/orders/sessions/?floorId=salon-principal").json()["sessions"]
        self.assertTrue(any(item["id"] == guest_session["id"] and item["approvalStatus"] == "pending" for item in floor_sessions))

        approved = self.approve_guest_access(guest_session["id"])
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertEqual(approved.json()["session"]["approvalStatus"], "approved")
        self.assertEqual(guest_client.get(query).status_code, 200)

    def test_guest_cancels_only_own_pending_access_and_can_request_again(self):
        self.configure_dashboard()
        first_id, second_id = str(uuid.uuid4()), str(uuid.uuid4())
        guest, csrf, token = self.open_guest_table(approve=False, client_id=first_id)
        second = Client(enforce_csrf_checks=True)
        second_csrf = second.get(reverse("guest-csrf-token")).json()["csrfToken"]
        response = second.post("/api/orders/guest/session/", data=json.dumps({
            "qrToken": token, "clientId": second_id, "customerName": "Luis",
        }), content_type="application/json", HTTP_X_CSRFTOKEN=second_csrf)
        self.assertEqual(response.status_code, 200)
        session_id = response.json()["session"]["id"]
        cancel = guest.post("/api/orders/guest/session/cancel/", data=json.dumps({
            "qrToken": token, "clientId": first_id,
        }), content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(cancel.status_code, 200, cancel.content)
        self.assertEqual(guest.get(f"/api/orders/guest/session/?qrToken={token}&clientId={first_id}").json()["status"], "not_started")
        pending = second.get(f"/api/orders/guest/session/?qrToken={token}&clientId={second_id}").json()["session"]
        self.assertEqual((pending["id"], pending["approvalStatus"], pending["customerName"]), (session_id, "pending", "Luis"))
        self.assertEqual(self.approve_guest_access(session_id).status_code, 200)
        self.assertEqual(guest.get(f"/api/orders/guest/session/?qrToken={token}&clientId={first_id}").json()["status"], "not_started")
        self.assertEqual(guest.post("/api/orders/guest/session/", data=json.dumps({
            "qrToken": token, "clientId": first_id, "customerName": "Ana",
        }), content_type="application/json", HTTP_X_CSRFTOKEN=csrf).status_code, 200)

    def test_last_pending_access_cancelled_and_approval_race(self):
        self.configure_dashboard()
        client_id = str(uuid.uuid4())
        guest, csrf, token = self.open_guest_table(approve=False, client_id=client_id)
        session = guest.get(f"/api/orders/guest/session/?qrToken={token}&clientId={client_id}").json()["session"]
        payload = json.dumps({"qrToken": token, "clientId": client_id})
        cancel = guest.post("/api/orders/guest/session/cancel/", data=payload, content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(cancel.status_code, 200)
        self.assertEqual(self.approve_guest_access(session["id"]).status_code, 409)
        self.assertEqual(guest.get(f"/api/orders/guest/session/?qrToken={token}&clientId={client_id}").json()["status"], "not_started")
        retried = guest.post("/api/orders/guest/session/", data=json.dumps({
            "qrToken": token, "clientId": client_id, "customerName": "Ana",
        }), content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
        self.assertEqual(retried.status_code, 201)
        self.assertEqual(self.approve_guest_access(retried.json()["session"]["id"]).status_code, 200)
        self.assertEqual(guest.post("/api/orders/guest/session/cancel/", data=payload, content_type="application/json", HTTP_X_CSRFTOKEN=csrf).status_code, 409)

    def test_staff_can_reject_guest_access_request(self):
        self.configure_dashboard()
        guest_client, _guest_csrf, qr_token = self.open_guest_table(approve=False)
        session = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}").json()["session"]

        rejected = self.request_json("/api/orders/sessions/", {
            "action": "reject_access",
            "sessionId": session["id"],
        })
        self.assertEqual(rejected.status_code, 200, rejected.content)
        self.assertEqual(rejected.json()["session"]["approvalStatus"], "rejected")
        self.assertEqual(rejected.json()["session"]["status"], "closed")
        latest = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}").json()
        self.assertEqual(latest["status"], "closed")
        self.assertEqual(latest["session"]["approvalStatus"], "rejected")

    def test_guest_can_request_access_again_after_staff_rejection(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table(approve=False)
        rejected_session = guest_client.get(
            f"/api/orders/guest/session/?qrToken={qr_token}"
        ).json()["session"]
        rejected = self.request_json("/api/orders/sessions/", {
            "action": "reject_access",
            "sessionId": rejected_session["id"],
        })
        self.assertEqual(rejected.status_code, 200, rejected.content)

        retry = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": qr_token, "customerName": "Ana"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(retry.status_code, 201, retry.content)
        self.assertNotEqual(retry.json()["session"]["id"], rejected_session["id"])
        self.assertEqual(retry.json()["session"]["approvalStatus"], "pending")
        self.assertEqual(
            guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}").json()["session"]["id"],
            retry.json()["session"]["id"],
        )

    def test_guest_can_reconnect_and_retrieve_registered_customer_orders(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        product = MenuProduct.objects.filter(available=True).first()
        self.assertIsNotNone(product)
        created = self.create_guest_order(guest_client, guest_csrf, qr_token, "Ana", product.pk)
        self.assertEqual(created.status_code, 201, created.content)

        reconnected_client = Client()
        session = reconnected_client.get(
            f"/api/orders/guest/session/?qrToken={qr_token}"
        ).json()
        self.assertEqual(session["status"], "open")
        self.assertEqual(session["session"]["customerName"], "Ana")
        account = reconnected_client.get(
            f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={qr_token}"
        )
        self.assertEqual(account.status_code, 200, account.content)
        self.assertIn("Ana", account.json()["members"])
        self.assertTrue(any(order["customer"] == "Ana" for order in account.json()["orders"]))

    def test_guest_calls_waiter_and_staff_sees_and_attends_the_specific_caller(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        payload = {"qrToken": qr_token, "callerName": "Ana", "seatIndex": 1}
        called = guest_client.post(
            "/api/orders/guest/waiter-call/",
            data=json.dumps(payload),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(called.status_code, 201, called.content)
        first_call = called.json()["waiterCall"]
        self.assertEqual(first_call["callerName"], "Ana")
        self.assertEqual(first_call["seatIndex"], 1)

        duplicate = guest_client.post(
            "/api/orders/guest/waiter-call/",
            data=json.dumps({**payload, "callerName": "Luis"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(duplicate.status_code, 200)
        self.assertTrue(duplicate.json()["alreadyPending"])
        self.assertEqual(duplicate.json()["waiterCall"]["id"], first_call["id"])
        self.assertEqual(duplicate.json()["waiterCall"]["callerName"], "Ana")

        table_account = guest_client.get(
            f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={qr_token}"
        )
        self.assertEqual(table_account.json()["waiterCall"]["status"], WaiterCall.Status.PENDING)
        self.assertEqual(guest_client.get("/api/orders/waiter-calls/?floorId=salon-principal").status_code, 401)
        denied_attendance = guest_client.post(
            f"/api/orders/waiter-calls/{first_call['id']}/attend/",
            data=json.dumps({}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(denied_attendance.status_code, 401)

        calls = self.client.get("/api/orders/waiter-calls/?floorId=salon-principal")
        self.assertEqual(calls.status_code, 200)
        self.assertEqual(calls.json()["waiterCalls"][0]["callerName"], "Ana")
        self.assertEqual(calls.json()["waiterCalls"][0]["seatIndex"], 1)
        attended = self.request_json(
            f"/api/orders/waiter-calls/{first_call['id']}/attend/",
            {},
        )
        self.assertEqual(attended.status_code, 200, attended.content)
        self.assertEqual(attended.json()["waiterCall"]["status"], WaiterCall.Status.ATTENDED)
        self.assertEqual(
            guest_client.get(
                f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={qr_token}"
            ).json()["waiterCall"]["status"],
            WaiterCall.Status.ATTENDED,
        )
        self.assertEqual(
            self.client.get("/api/orders/waiter-calls/?floorId=salon-principal").json()["waiterCalls"],
            [],
        )

    def test_invalid_or_closed_guest_session_cannot_create_waiter_call(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        invalid_name = guest_client.post(
            "/api/orders/guest/waiter-call/",
            data=json.dumps({"qrToken": qr_token, "callerName": "  "}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(invalid_name.status_code, 400)
        called = guest_client.post(
            "/api/orders/guest/waiter-call/",
            data=json.dumps({"qrToken": qr_token, "callerName": "Sofía"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(called.status_code, 201)
        closed = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal",
            "tableId": 1,
            "action": "close",
        })
        self.assertEqual(closed.status_code, 200)
        self.assertEqual(WaiterCall.objects.get().status, WaiterCall.Status.EXPIRED)
        repeated = guest_client.post(
            "/api/orders/guest/waiter-call/",
            data=json.dumps({"qrToken": qr_token, "callerName": "Sofía"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(repeated.status_code, 410)

    def create_guest_order(self, guest_client, csrf_token, qr_token, customer, product_id):
        return guest_client.post(
            "/api/orders/guest/",
            data=json.dumps({
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": customer,
                "items": [{"productId": str(product_id), "quantity": 1}],
                "qrToken": qr_token,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )

    def test_setup_requires_local_machine_and_strong_matching_password(self):
        denied = self.request_json(
            reverse("dashboard-setup"),
            {"password": "restaurant-long-password", "confirmation": "restaurant-long-password"},
            REMOTE_ADDR="192.168.1.50",
        )
        self.assertEqual(denied.status_code, 403)

        weak = self.request_json(
            reverse("dashboard-setup"),
            {"password": "short", "confirmation": "short"},
        )
        self.assertEqual(weak.status_code, 400)
        self.assertFalse(get_user_model().objects.filter(username="admin").exists())

    def test_dashboard_requires_login_and_business_profile_is_persisted(self):
        denied = self.client.get(reverse("dashboard-business"))
        self.assertEqual(denied.status_code, 401)

        self.configure_dashboard()
        saved = self.client.patch(
            reverse("dashboard-business"),
            data='{"name":"Cocina Norte","address":"Calle 1","requireGuestOrderApproval":false}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["name"], "Cocina Norte")
        self.client.logout()

        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        login_response = self.request_json(
            reverse("dashboard-login"),
            {"password": "restaurant-long-password"},
        )
        self.assertEqual(login_response.status_code, 200)
        loaded = self.client.get(reverse("dashboard-business"))
        self.assertEqual(loaded.json()["address"], "Calle 1")
        self.assertEqual(loaded.json()["currency"], "CRC")
        self.assertEqual(loaded.json()["taxRate"], 13)
        self.assertFalse(loaded.json()["taxEnabled"])
        self.assertEqual(loaded.json()["serviceChargeRate"], 10)
        self.assertFalse(loaded.json()["requireGuestOrderApproval"])

    def test_guest_orders_follow_the_approval_setting_and_mark_qr_sessions_connected(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        guest_session = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}")
        self.assertTrue(guest_session.json()["requireOrderApproval"])
        catalog = self.client.get("/api/menu/").json()
        product_id = catalog["products"][0]["id"]

        pending = self.create_guest_order(guest_client, guest_csrf, qr_token, "Ana", product_id)
        self.assertEqual(pending.status_code, 201, pending.content)
        self.assertFalse(pending.json()["order"]["isApproved"])
        self.assertEqual(pending.json()["order"]["items"][0]["approvalStatus"], "pending")

        activity = guest_client.get(
            f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={qr_token}"
        )
        self.assertEqual(activity.status_code, 200, activity.content)
        self.assertTrue(TableSession.objects.get(access__token=qr_token).last_activity_at)
        sessions = self.client.get("/api/orders/sessions/?floorId=salon-principal").json()["sessions"]
        self.assertTrue(next(session for session in sessions if session["id"] == guest_session.json()["session"]["id"])["isConnected"])

        saved = self.client.patch(
            reverse("dashboard-business"),
            data='{"requireGuestOrderApproval":false}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertFalse(saved.json()["requireGuestOrderApproval"])
        self.assertFalse(guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}").json()["requireOrderApproval"])
        active = self.create_guest_order(guest_client, guest_csrf, qr_token, "Luis", product_id)
        self.assertEqual(active.status_code, 201, active.content)
        self.assertTrue(active.json()["order"]["isApproved"])
        self.assertEqual(active.json()["order"]["items"][0]["approvalStatus"], "approved")

    def test_configured_fees_are_snapshotted_and_used_for_table_and_counter_orders(self):
        self.configure_dashboard()
        configured = self.client.patch(
            reverse("dashboard-business"),
            data=json.dumps({
                "taxEnabled": True,
                "taxRate": 13,
                "serviceChargeEnabled": True,
                "serviceChargeRate": 10,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(configured.status_code, 200)
        catalog = self.client.get("/api/menu/?dashboard=1").json()
        product = catalog["products"][0]
        subtotal = Decimal(str(product["price"])) * 2
        tax = (subtotal * Decimal("13") / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        service = (subtotal * Decimal("10") / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        expected_total = subtotal + tax + service

        created = self.request_json("/api/orders/", {
            "floorId": "salon-principal",
            "floorName": "Salón principal",
            "tableId": 1,
            "tableName": "Mesa 01",
            "seatIndex": 0,
            "customer": "Ana",
            "items": [{"productId": product["id"], "quantity": 2}],
        })
        self.assertEqual(created.status_code, 201)
        order = created.json()["order"]
        self.assertEqual(Decimal(str(order["subtotal"])), subtotal)
        self.assertEqual(Decimal(str(order["taxAmount"])), tax)
        self.assertEqual(Decimal(str(order["serviceChargeAmount"])), service)
        self.assertEqual(Decimal(str(order["total"])), expected_total)

        counter_subtotal = Decimal(str(product["price"]))
        counter_tax = (counter_subtotal * Decimal("13") / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        counter_service = (counter_subtotal * Decimal("10") / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        counter_total = counter_subtotal + counter_tax + counter_service
        counter = self.request_json("/api/orders/counter/", {
            "customer": "Cliente",
            "items": [{"productId": product["id"], "quantity": 1}],
            "method": "cash",
            "details": {"amountReceived": str(counter_total)},
        })
        self.assertEqual(counter.status_code, 201)
        self.assertEqual(Decimal(str(counter.json()["order"]["total"])), counter_total)
        self.assertEqual(Decimal(str(counter.json()["payment"]["amount"])), counter_total)

        invalid = self.client.patch(
            reverse("dashboard-business"),
            data='{"taxRate":100.01}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(BusinessProfile.get_current().tax_rate, Decimal("13.00"))

    def test_currency_settings_use_the_official_buy_rate_and_manual_fallback(self):
        response_body = BytesIO(b'{"compra":{"fecha":"2026-12-07","valor":438.12},"venta":{"valor":445.26}}')
        with patch("apps.common.currency.urlopen", return_value=response_body):
            fetched = self.client.get(reverse("currency-settings"))
        self.assertEqual(fetched.status_code, 200)
        self.assertEqual(fetched.json()["currency"], "CRC")
        self.assertEqual(fetched.json()["usdExchangeRate"], 438.12)
        self.assertEqual(BusinessProfile.get_current().exchange_rate_source, "bank")

        self.configure_dashboard()
        saved = self.client.patch(
            reverse("currency-settings"),
            data=json.dumps({
                "showUsdEquivalent": True,
                "exchangeRateSource": "manual",
                "manualRate": 500.25,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertTrue(saved.json()["showUsdEquivalent"])
        self.assertEqual(saved.json()["exchangeRateSource"], "manual")
        self.assertEqual(saved.json()["usdExchangeRate"], 500.25)

    def test_currency_settings_report_bank_errors_and_validate_manual_rates(self):
        with patch("apps.common.currency.urlopen", side_effect=URLError("offline")):
            unavailable = self.client.get(reverse("currency-settings"))
        self.assertEqual(unavailable.status_code, 200)
        self.assertIsNone(unavailable.json()["usdExchangeRate"])
        self.assertIn("tipo de cambio oficial", unavailable.json()["exchangeRateError"])

        self.configure_dashboard()
        invalid = self.client.patch(
            reverse("currency-settings"),
            data=json.dumps({
                "showUsdEquivalent": True,
                "exchangeRateSource": "manual",
                "manualRate": 0,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertIsNone(BusinessProfile.get_current().usd_exchange_rate)

    def test_login_is_rate_limited_and_password_can_be_changed(self):
        self.configure_dashboard()
        self.client.logout()
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        login_url = reverse("dashboard-login")
        for _ in range(5):
            failure = self.request_json(login_url, {"password": "wrong-password"})
            self.assertEqual(failure.status_code, 401)
        locked = self.request_json(login_url, {"password": "restaurant-long-password"})
        self.assertEqual(locked.status_code, 429)

        cache.clear()
        successful_login = self.request_json(login_url, {"password": "restaurant-long-password"})
        self.assertEqual(successful_login.status_code, 200)
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        changed = self.request_json(
            reverse("dashboard-password"),
            {
                "currentPassword": "restaurant-long-password",
                "newPassword": "another-long-password",
                "confirmation": "another-long-password",
            },
        )
        self.assertEqual(changed.status_code, 200)
        self.assertTrue(get_user_model().objects.get(username="admin").check_password("another-long-password"))

    def test_staff_roles_control_dashboard_access_and_user_creation(self):
        self.configure_dashboard()
        service_role = self.request_json(
            reverse("staff-role-create"),
            {"name": "Mesero", "permissions": ["manage_orders"]},
        )
        self.assertEqual(service_role.status_code, 201)
        self.assertIn("deliver_orders", service_role.json()["role"]["permissions"])
        expense_role = self.request_json(
            reverse("staff-role-create"),
            {"name": "Control de gastos", "permissions": ["manage_expenses"]},
        )
        self.assertEqual(expense_role.status_code, 201)
        self.assertIn("view_expenses", expense_role.json()["role"]["permissions"])

        role = self.request_json(
            reverse("staff-role-create"),
            {"name": "Administración de pedidos", "permissions": ["manage_orders"]},
        )
        self.assertEqual(role.status_code, 201)
        self.assertIn("deliver_orders", role.json()["role"]["permissions"])

        created = self.request_json(
            reverse("staff-user-create"),
            {
                "username": "pedidos",
                "password": "orders-long-password",
                "firstName": "Ana",
                "roleIds": [role.json()["role"]["id"]],
            },
        )
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()["user"]["roles"], ["Administración de pedidos"])
        updated = self.client.patch(
            reverse("staff-user-update", args=[created.json()["user"]["id"]]),
            data='{"firstName":"Ana Sofía","roleIds":[' + str(role.json()["role"]["id"]) + ']}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["user"]["firstName"], "Ana Sofía")

        self.client.logout()
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        login = self.request_json(
            reverse("dashboard-login"),
            {"username": "pedidos", "password": "orders-long-password"},
        )
        self.assertEqual(login.status_code, 200)
        status = self.client.get(reverse("dashboard-status")).json()
        self.assertTrue(status["authenticated"])
        self.assertIn("manage_orders", status["permissions"])
        self.assertEqual(self.client.get(reverse("staff-access")).status_code, 403)
        self.assertEqual(self.client.get(reverse("dashboard-business")).status_code, 403)

    def test_staff_manager_cannot_grant_permissions_they_do_not_have(self):
        self.configure_dashboard()
        manager_role = self.request_json(
            reverse("staff-role-create"),
            {"name": "Encargado de personal", "permissions": ["manage_staff"]},
        )
        self.assertEqual(manager_role.status_code, 201)
        self.assertIn("view_staff", manager_role.json()["role"]["permissions"])
        manager = self.request_json(
            reverse("staff-user-create"),
            {
                "username": "encargado",
                "password": "manager-long-password",
                "roleIds": [manager_role.json()["role"]["id"]],
            },
        )
        self.assertEqual(manager.status_code, 201)

        self.client.logout()
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        self.assertEqual(self.request_json(
            reverse("dashboard-login"),
            {"username": "encargado", "password": "manager-long-password"},
        ).status_code, 200)
        forbidden_role = self.request_json(
            reverse("staff-role-create"),
            {"name": "Admin no autorizado", "permissions": ["manage_business"]},
        )
        self.assertEqual(forbidden_role.status_code, 403)

    def test_floor_plan_is_persisted_and_read_only_roles_cannot_change_it(self):
        self.assertEqual(self.client.get(reverse("floor-plan")).status_code, 401)
        self.configure_dashboard()

        initial = self.client.get(reverse("floor-plan"))
        self.assertEqual(initial.status_code, 200)
        floors = initial.json()["floors"]
        self.assertEqual(len(floors), 2)
        self.assertIsNotNone(floors[0]["entrance"])
        floors[0]["tables"][0]["scale"] = 1.4
        floors[0]["looseChairs"] = [
            {"id": 20, "x": 44, "y": 45, "angle": 0, "pairId": "pair-1", "qrEnabled": True},
            {"id": 21, "x": 50, "y": 45, "angle": 0, "pairId": "pair-1", "qrEnabled": False},
        ]
        floors[0]["bar"] = None
        saved = self.client.patch(
            reverse("floor-plan"),
            data=json.dumps({"floors": floors, "revision": initial.json()["revision"]}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["revision"], 1)
        persisted = self.client.get(reverse("floor-plan")).json()["floors"][0]
        self.assertIsNone(persisted["bar"])
        self.assertEqual(persisted["tables"][0]["scale"], 1.4)
        self.assertEqual(len(persisted["looseChairs"]), 2)
        floor_tables = self.client.get(reverse("floor-plan-tables")).json()["floors"][0]["tables"]
        independent_chair = next(item for item in floor_tables if item["id"] == 20)
        self.assertTrue(independent_chair["isIndependentChair"])
        self.assertEqual(independent_chair["seats"], 0)
        self.assertTrue(independent_chair["qrEnabled"])
        disabled_chair = next(item for item in floor_tables if item["id"] == 21)
        self.assertFalse(disabled_chair["qrEnabled"])
        duplicate_orderable_id = [dict(floor) for floor in floors]
        duplicate_orderable_id[0]["looseChairs"] = [dict(chair) for chair in floors[0]["looseChairs"]]
        duplicate_orderable_id[0]["looseChairs"][0]["id"] = duplicate_orderable_id[0]["tables"][0]["id"]
        collision = self.client.patch(
            reverse("floor-plan"),
            data=json.dumps({"floors": duplicate_orderable_id, "revision": 1}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(collision.status_code, 400)
        invalid_pair = [dict(floor) for floor in floors]
        invalid_pair[0]["looseChairs"] = invalid_pair[0]["looseChairs"][:1]
        rejected_pair = self.client.patch(
            reverse("floor-plan"),
            data=json.dumps({"floors": invalid_pair, "revision": 1}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(rejected_pair.status_code, 400)
        stale = self.client.patch(
            reverse("floor-plan"),
            data=json.dumps({"floors": floors, "revision": 0}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(stale.status_code, 409)

        role = Group.objects.create(name="Solo lectura de pisos")
        role.permissions.add(Permission.objects.get(content_type__app_label="restaurants", codename="view_floorplan"))
        viewer = get_user_model().objects.create_user(
            username="visor",
            password="viewer-long-password",
            is_staff=True,
        )
        viewer.groups.add(role)
        self.client.logout()
        self.assertTrue(self.client.login(username="visor", password="viewer-long-password"))
        self.csrf_token = self.client.get(reverse("dashboard-status")).json()["csrfToken"]
        self.assertEqual(self.client.get(reverse("floor-plan")).status_code, 200)
        denied = self.client.patch(
            reverse("floor-plan"),
            data=json.dumps({"floors": floors, "revision": 1}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(denied.status_code, 403)

    def test_menu_catalog_supports_seeded_products_crud_and_image_uploads(self):
        self.configure_dashboard()
        catalog = self.client.get("/api/menu/?dashboard=1").json()
        self.assertEqual(len(catalog["categories"]), 4)
        self.assertGreaterEqual(len(catalog["products"]), 8)

        category = self.request_json("/api/menu/categories/", {"name": "Especiales"})
        self.assertEqual(category.status_code, 201)
        upload = SimpleUploadedFile("platillo.png", b"\x89PNG\r\n\x1a\nmesa-image", content_type="image/png")
        created = self.client.post(
            "/api/menu/products/",
            {
                "name": "Sopa del día",
                "description": "Preparada esta mañana.",
                "categoryId": category.json()["category"]["id"],
                "price": "99.50",
                "emoji": "🍲",
                "image": upload,
            },
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(created.status_code, 201)
        product = created.json()["product"]
        self.assertTrue(product["imageUrl"].startswith("/media/menu/products/"))
        image_response = self.client.get(product["imageUrl"])
        self.assertEqual(image_response.status_code, 200)
        image_response.close()

        updated = self.client.patch(
            f"/api/menu/products/{product['id']}/",
            data='{"available":false,"price":105}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(updated.status_code, 200)
        self.assertFalse(updated.json()["product"]["available"])
        self.assertEqual(updated.json()["product"]["price"], 105)
        public_products = self.client.get("/api/menu/?dashboard=1").json()["products"]
        public_product = next(item for item in public_products if item["id"] == product["id"])
        self.assertFalse(public_product["available"])
        deleted = self.client.delete(
            f"/api/menu/products/{product['id']}/",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(deleted.status_code, 200)

    def test_menu_products_support_multiple_gallery_images(self):
        self.configure_dashboard()
        category = self.client.get("/api/menu/?dashboard=1").json()["categories"][0]
        uploads = [
            SimpleUploadedFile("first.png", b"\x89PNG\r\n\x1a\nfirst-image", content_type="image/png"),
            SimpleUploadedFile("second.jpg", b"\xff\xd8\xffsecond-image", content_type="image/jpeg"),
        ]
        created = self.client.post(
            "/api/menu/products/",
            {
                "name": "Postre de temporada",
                "description": "Con frutas frescas.",
                "categoryId": category["id"],
                "price": "120",
                "images": uploads,
            },
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )

        self.assertEqual(created.status_code, 201)
        product = created.json()["product"]
        self.assertEqual(len(product["imageUrls"]), 2)
        self.assertEqual(product["imageUrl"], product["imageUrls"][0])
        for image_url in product["imageUrls"]:
            response = self.client.get(image_url)
            self.assertEqual(response.status_code, 200)
            response.close()

        added = self.client.post(
            f"/api/menu/products/{product['id']}/",
            {
                "images": [
                    SimpleUploadedFile("third.webp", b"RIFF\x0c\x00\x00\x00WEBPthird", content_type="image/webp")
                ],
            },
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(added.status_code, 200)
        self.assertEqual(len(added.json()["product"]["imageUrls"]), 3)

        removed = self.client.post(
            f"/api/menu/products/{product['id']}/",
            {"removeImages": "true"},
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(removed.json()["product"]["imageUrls"], [])

    def test_orders_route_to_admin_and_record_partial_payments(self):
        self.configure_dashboard()
        self.open_guest_table()
        product = next(
            item
            for item in self.client.get("/api/menu/?dashboard=1").json()["products"]
            if item["fulfillment"] == "kitchen"
        )
        created = self.request_json(
            "/api/orders/",
            {
                "floorId": "salon-principal",
                "floorName": "Nombre no confiable",
                "tableId": 1,
                "tableName": "Mesa falsa",
                "seatIndex": 0,
                "customer": "Ana",
                "items": [{"productId": product["id"], "quantity": 2}],
            },
        )
        self.assertEqual(created.status_code, 201)
        order = created.json()["order"]
        self.assertEqual(order["tableName"], "Mesa 01")
        self.assertEqual(order["floorName"], "Salón principal")
        self.assertEqual(order["total"], product["price"] * 2)
        another_order = self.request_json(
            "/api/orders/",
            {
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "seatIndex": 1,
                "customer": "Luis",
                "items": [{"productId": product["id"], "quantity": 1}],
            },
        )
        self.assertEqual(another_order.status_code, 201)

        item = order["items"][0]
        self.assertEqual(item["status"], "pending")
        self.assertEqual(item["fulfillment"], "kitchen")
        updated = self.client.patch(
            f"/api/orders/items/{item['id']}/",
            data='{"status":"cooking"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["status"], "cooking")
        ready = self.client.patch(
            f"/api/orders/items/{item['id']}/",
            data='{"status":"ready"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(ready.status_code, 200)
        delivered = self.client.patch(
            f"/api/orders/items/{item['id']}/",
            data='{"status":"delivered"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(delivered.status_code, 200)
        self.assertEqual(delivered.json()["status"], "delivered")

        other_item_id = another_order.json()["order"]["items"][0]["id"]
        other_ready = self.client.patch(
            f"/api/orders/items/{other_item_id}/",
            data='{"status":"ready"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(other_ready.status_code, 200)
        other_delivered = self.client.patch(
            f"/api/orders/items/{other_item_id}/",
            data='{"status":"delivered"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(other_delivered.status_code, 200)

        amount = order["total"]
        self.assertEqual(len(self.client.get("/api/orders/payments/").json()["tables"]), 1)
        partial = self.request_json(
            "/api/orders/payments/",
            {"floorId": "salon-principal", "tableId": 1, "customer": "Ana", "amount": amount / 2, "method": "cash", "details": {"amountReceived": amount / 2}},
        )
        self.assertEqual(partial.status_code, 201)
        table_session = TableSession.objects.get(access__floor_id="salon-principal", access__table_id=1)
        table_session.refresh_from_db()
        self.assertEqual(table_session.status, TableSession.Status.OPEN)
        table_summary = self.client.get("/api/orders/payments/").json()["tables"][0]
        self.assertAlmostEqual(table_summary["balanceDue"], amount / 2 + product["price"])
        overpayment = self.request_json(
            "/api/orders/payments/",
            {
                "floorId": "salon-principal",
                "tableId": 1,
                "customer": "Ana",
                "amount": amount,
                "method": "card",
                "details": {"reference": "AUTH-OVER", "brand": "visa"},
            },
        )
        self.assertEqual(overpayment.status_code, 400)
        remainder = self.request_json(
            "/api/orders/payments/",
            {
                "floorId": "salon-principal",
                "tableId": 1,
                "customer": "",
                "amount": amount / 2 + product["price"],
                "method": "card",
                "details": {"reference": "AUTH-42", "brand": "visa", "lastFour": "4242"},
            },
        )
        self.assertEqual(remainder.status_code, 201)
        self.assertEqual(self.client.get("/api/orders/payments/").json()["tables"], [])
        table_session.refresh_from_db()
        self.assertEqual(table_session.status, TableSession.Status.CLOSED)
        current_session = TableSession.objects.filter(
            access__floor_id="salon-principal",
            access__table_id=1,
            status=TableSession.Status.OPEN,
        ).get()
        self.assertNotEqual(current_session.pk, table_session.pk)

    def test_scheduled_discounts_are_applied_at_order_time_and_saved_as_snapshots(self):
        self.configure_dashboard()
        product = self.client.get("/api/menu/?dashboard=1").json()["products"][0]
        today = timezone.localdate()
        discount = self.client.patch(
            f"/api/menu/products/{product['id']}/discount/",
            data=json.dumps({
                "kind": "percent",
                "value": 25,
                "reason": "Aniversario",
                "startsOn": (today - timedelta(days=7)).isoformat(),
                "endsOn": (today + timedelta(days=7)).isoformat(),
                "startsAt": "00:00",
                "endsAt": "23:59",
                "recurrence": "weekly",
                "weekdays": [today.weekday()],
                "active": True,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(discount.status_code, 200)
        discounted_product = discount.json()["product"]
        self.assertTrue(discounted_product["discount"]["currentlyActive"])
        self.assertEqual(discounted_product["discount"]["reason"], "Aniversario")
        self.assertEqual(discounted_product["price"], round(product["price"] * 0.75, 2))

        created = self.request_json(
            "/api/orders/",
            {
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": "Promoción",
                "items": [{"productId": product["id"], "quantity": 1}],
            },
        )
        self.assertEqual(created.status_code, 201)
        ordered_item = created.json()["order"]["items"][0]
        self.assertEqual(ordered_item["unitPrice"], discounted_product["price"])
        self.assertEqual(ordered_item["originalUnitPrice"], product["price"])

        changed_discount = self.client.patch(
            f"/api/menu/products/{product['id']}/discount/",
            data=json.dumps({
                "kind": "amount",
                "value": 500,
                "reason": "Navidad",
                "startsOn": (today - timedelta(days=7)).isoformat(),
                "endsOn": (today + timedelta(days=7)).isoformat(),
                "startsAt": "00:00",
                "endsAt": "23:59",
                "recurrence": "daily",
                "weekdays": [],
                "active": True,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(changed_discount.status_code, 200)
        self.assertEqual(changed_discount.json()["product"]["price"], 0)
        table_orders = self.client.get("/api/orders/").json()["orders"]
        saved_order = next(order for order in table_orders if order["id"] == created.json()["order"]["id"])
        self.assertEqual(saved_order["items"][0]["unitPrice"], discounted_product["price"])

    def test_guest_receipt_is_only_available_after_payment_approval(self):
        self.configure_dashboard()
        client_id = "eef54e1e-8375-40b5-a5d4-c9b4a1f071a1"
        guest_client, guest_csrf, qr_token = self.open_guest_table(client_id=client_id)
        product = MenuProduct.objects.first()
        order = self.create_guest_order(guest_client, guest_csrf, qr_token, "Ana", str(product.pk))
        self.assertEqual(order.status_code, 201)
        requested = guest_client.post(
            "/api/orders/guest/payment-requests/",
            data=json.dumps({
                "qrToken": qr_token,
                "customer": "Ana",
                "scope": "customer",
                "method": "cash",
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(requested.status_code, 201, requested.content)
        request_id = requested.json()["paymentRequest"]["id"]
        pending = self.client.get("/api/orders/payment-requests/?status=pending").json()["paymentRequests"]
        self.assertTrue(any(item["id"] == request_id for item in pending))
        status_path = f"/api/orders/guest/payment-requests/{request_id}/?qrToken={qr_token}"
        self.assertIsNone(guest_client.get(status_path).json()["receipt"])

        CashSession.objects.get(is_open=True).delete()
        blocked = self.request_json(
            f"/api/orders/payment-requests/{request_id}/",
            {"action": "approve", "details": {"amountReceived": str(product.price)}},
        )
        self.assertEqual(blocked.status_code, 400, blocked.content)
        self.assertEqual(PaymentRequest.objects.get(pk=request_id).status, PaymentRequest.Status.PENDING)
        CashSession.objects.create(opening_amount=0, opened_by=get_user_model().objects.get(is_superuser=True))
        missing_cash = self.request_json(
            f"/api/orders/payment-requests/{request_id}/",
            {"action": "approve"},
        )
        self.assertEqual(missing_cash.status_code, 400, missing_cash.content)
        received = product.price + Decimal("500.00")
        approved = self.request_json(
            f"/api/orders/payment-requests/{request_id}/",
            {"action": "approve", "details": {"amountReceived": str(received)}},
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        cash_details = {"amountReceived": str(received), "change": "500.00"}
        self.assertEqual(approved.json()["paymentRequest"]["cashDetails"], cash_details)
        listed = self.client.get("/api/orders/payment-requests/").json()["paymentRequests"]
        self.assertEqual(next(item for item in listed if item["id"] == request_id)["cashDetails"], cash_details)
        pending = self.client.get("/api/orders/payment-requests/?status=pending").json()["paymentRequests"]
        self.assertFalse(any(item["id"] == request_id for item in pending))
        receipt_status = guest_client.get(status_path)
        self.assertEqual(receipt_status.status_code, 200)
        receipt = receipt_status.json()["receipt"]
        self.assertTrue(receipt["isFinal"])
        self.assertEqual(receipt["snapshot"]["orders"][0]["customer"], "Ana")
        self.assertEqual(receipt["snapshot"]["payments"][0]["details"], cash_details)
        archive = self.client.get("/api/orders/receipts/").json()["receipts"]
        self.assertEqual(next(item for item in archive if item["number"] == receipt["number"])["snapshot"], receipt["snapshot"])
        closed = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal",
            "tableId": 1,
            "action": "close",
        })
        self.assertEqual(closed.status_code, 200, closed.content)
        closed_session = guest_client.get(
            f"/api/orders/guest/session/?qrToken={qr_token}&clientId={client_id}"
        )
        self.assertEqual(closed_session.status_code, 200)
        self.assertEqual(closed_session.json()["status"], "closed")
        self.assertTrue(closed_session.json()["finalReceipt"]["isFinal"])
        self.assertEqual(closed_session.json()["finalReceipt"]["number"], receipt["number"])
        self.assertEqual([item["number"] for item in closed_session.json()["receipts"]], [receipt["number"]])
        unassociated_client = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}")
        self.assertIsNone(unassociated_client.json()["finalReceipt"])
        unauthorized = guest_client.get(
            f"/api/orders/guest/payment-requests/{request_id}/?qrToken=invalid"
        )
        self.assertEqual(unauthorized.status_code, 404)

        profile = BusinessProfile.get_current()
        profile.require_guest_order_approval = False
        profile.save(update_fields=["require_guest_order_approval"])
        access = TableAccess.objects.get(token=qr_token)
        retry = {"qrToken": qr_token, "clientId": client_id, "customerName": "Ana"}
        disabled = guest_client.post(
            "/api/orders/guest/session/", data=json.dumps(retry), content_type="application/json", HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(disabled.status_code, 409)
        self.assertIn("no está habilitada", disabled.json()["error"])
        self.assertFalse(guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}&clientId={client_id}").json()["acceptingGuests"])
        reopened = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal", "tableId": 1, "action": "open",
        })
        self.assertEqual(reopened.status_code, 201, reopened.content)
        active = TableSession.objects.get(pk=reopened.json()["session"]["id"])
        active.guest_name = "Otro cliente"
        active.approval_status = "approved"
        active.save(update_fields=["guest_name", "approval_status"])
        occupied = guest_client.post(
            "/api/orders/guest/session/", data=json.dumps(retry), content_type="application/json", HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(occupied.status_code, 409)
        active.refresh_from_db()
        self.assertEqual(active.approval_status, TableSession.ApprovalStatus.APPROVED)
        self.assertEqual(guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}&clientId={client_id}").json()["status"], "closed")

        active.status = TableSession.Status.CLOSED
        active.save(update_fields=["status"])
        blank = TableSession.objects.create(access=access)
        reconnected = guest_client.post(
            "/api/orders/guest/session/", data=json.dumps(retry), content_type="application/json", HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(reconnected.status_code, 200, reconnected.content)
        self.assertEqual(reconnected.json()["session"]["id"], str(blank.pk))
        self.assertEqual(reconnected.json()["session"]["approvalStatus"], "pending")
        pending = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}&clientId={client_id}").json()
        self.assertEqual(pending["session"]["approvalStatus"], "pending")
        self.assertEqual(self.approve_guest_access(str(blank.pk)).status_code, 200)
        self.assertEqual(
            guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}&clientId={client_id}").json()["session"]["approvalStatus"],
            "approved",
        )
        blank.status = TableSession.Status.CLOSED
        blank.save(update_fields=["status"])
        fresh = guest_client.post(
            "/api/orders/guest/session/", data=json.dumps(retry), content_type="application/json", HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(fresh.status_code, 201, fresh.content)
        self.assertEqual(fresh.json()["session"]["approvalStatus"], "pending")

    def test_guest_receives_each_receipt_when_a_delivered_order_is_paid_in_parts(self):
        self.configure_dashboard()
        client_id = "eef54e1e-8375-40b5-a5d4-c9b4a1f071a1"
        guest_client, guest_csrf, qr_token = self.open_guest_table(client_id=client_id)
        product = MenuProduct.objects.first()
        created = self.create_guest_order(guest_client, guest_csrf, qr_token, "Ana", product.pk)
        self.assertEqual(created.status_code, 201, created.content)
        order = Order.objects.get(pk=created.json()["order"]["id"])
        order.client_id = client_id
        order.is_approved = True
        order.save(update_fields=["client_id", "is_approved"])
        order.items.update(status=OrderItem.Status.DELIVERED, approval_status=OrderItem.ApprovalStatus.APPROVED)
        half = (product.price / 2).quantize(Decimal("0.01"))
        for amount in (half, product.price - half):
            payment = self.request_json("/api/orders/payments/", {
                "floorId": "salon-principal",
                "tableId": 1,
                "customer": "Ana",
                "method": "cash",
                "amount": str(amount),
                "details": {"amountReceived": str(amount)},
            })
            self.assertEqual(payment.status_code, 201, payment.content)
        result = guest_client.get(f"/api/orders/guest/session/?qrToken={qr_token}&clientId={client_id}").json()
        self.assertEqual(result["status"], "closed")
        self.assertEqual(len(result["receipts"]), 2)
        self.assertEqual({receipt["isFinal"] for receipt in result["receipts"]}, {True, False})

    def test_mobile_payment_requests_cover_personal_and_table_balances_after_staff_confirmation(self):
        self.configure_dashboard()
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        product = next(
            item
            for item in self.client.get("/api/menu/").json()["products"]
            if item["fulfillment"] == "kitchen"
        )
        for customer in ("Ana", "Luis"):
            order = self.create_guest_order(guest_client, guest_csrf, qr_token, customer, product["id"])
            self.assertEqual(order.status_code, 201)
        for order in Order.objects.filter(customer__in=("Ana", "Luis")).prefetch_related("items"):
            for item in order.items.all():
                item.status = OrderItem.Status.DELIVERED
                item.delivered_at = timezone.now()
                item.save(update_fields=["status", "delivered_at"])

        def request_payment(payload):
            return guest_client.post(
                "/api/orders/guest/payment-requests/",
                data=json.dumps({"qrToken": qr_token, **payload}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=guest_csrf,
            )

        personal = request_payment({"customer": "Ana", "scope": "customer", "method": "cash"})
        self.assertEqual(personal.status_code, 201)
        personal_request = personal.json()["paymentRequest"]
        self.assertEqual(personal_request["amount"], product["price"])
        self.assertEqual(personal_request["status"], PaymentRequest.Status.PENDING)
        table_session = TableSession.objects.get(access__floor_id="salon-principal", access__table_id=1)
        self.assertEqual(table_session.status, TableSession.Status.OPEN)
        self.assertFalse(Payment.objects.filter(floor_id="salon-principal", table_id=1).exists())
        overlapping = request_payment({"customer": "Luis", "scope": "table", "method": "cash"})
        self.assertEqual(overlapping.status_code, 409)

        confirmed_personal = self.request_json(
            f"/api/orders/payment-requests/{personal_request['id']}/",
            {"action": "approve", "details": {"amountReceived": product["price"]}},
        )
        self.assertEqual(confirmed_personal.status_code, 200)
        self.assertEqual(confirmed_personal.json()["paymentRequest"]["status"], PaymentRequest.Status.APPROVED)
        table_session.refresh_from_db()
        self.assertEqual(table_session.status, TableSession.Status.OPEN)

        remaining_table = request_payment({"customer": "Ana", "scope": "table", "method": "card"})
        self.assertEqual(remaining_table.status_code, 201)
        table_request = remaining_table.json()["paymentRequest"]
        self.assertEqual(table_request["amount"], product["price"])
        confirmed_table = self.request_json(
            f"/api/orders/payment-requests/{table_request['id']}/",
            {
                "action": "approve",
                "details": {"reference": "AUTH-88", "brand": "visa"},
            },
        )
        self.assertEqual(confirmed_table.status_code, 200)
        self.assertEqual(confirmed_table.json()["paymentRequest"]["status"], PaymentRequest.Status.APPROVED)
        self.assertEqual(Payment.objects.filter(floor_id="salon-principal", table_id=1).count(), 2)
        table_session.refresh_from_db()
        self.assertEqual(table_session.status, TableSession.Status.CLOSED)
        self.assertNotEqual(
            TableSession.objects.filter(
                access__floor_id="salon-principal",
                access__table_id=1,
                status=TableSession.Status.OPEN,
            ).get().pk,
            table_session.pk,
        )

        table_orders = self.client.get("/api/orders/payments/?floorId=salon-principal&tableId=1").json()["orders"]
        self.assertEqual(table_orders, [])
        guest_status = guest_client.get(
            f"/api/orders/guest/payment-requests/{personal_request['id']}/?qrToken={qr_token}"
        )
        self.assertEqual(guest_status.json()["status"], PaymentRequest.Status.APPROVED)

    def test_card_request_details_follow_business_setting(self):
        self.configure_dashboard()
        guest, csrf, token = self.open_guest_table()
        product = self.client.get("/api/menu/").json()["products"][0]
        for required in (True, False):
            profile = BusinessProfile.get_current()
            profile.require_card_request_details = required
            profile.save(update_fields=["require_card_request_details"])
            created = self.create_guest_order(guest, csrf, token, "Ana", product["id"])
            self.assertEqual(created.status_code, 201, created.content)
            for item in Order.objects.get(pk=created.json()["order"]["id"]).items.all():
                item.status = OrderItem.Status.DELIVERED
                item.save(update_fields=["status"])
            requested = guest.post("/api/orders/guest/payment-requests/", data=json.dumps({
                "qrToken": token, "customer": "Ana", "scope": "customer", "method": "card",
            }), content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
            self.assertEqual(requested.status_code, 201, requested.content)
            request_id = requested.json()["paymentRequest"]["id"]
            listing = self.client.get("/api/orders/payment-requests/").json()
            self.assertEqual(listing["requireCardRequestDetails"], required)
            response = self.request_json(f"/api/orders/payment-requests/{request_id}/", {"action": "approve", "details": {}})
            if required:
                self.assertEqual(response.status_code, 400, response.content)
                response = self.request_json(f"/api/orders/payment-requests/{request_id}/", {"action": "approve", "details": {"reference": "AUTH", "brand": "visa"}})
            self.assertEqual(response.status_code, 200, response.content)
            if not required:
                self.assertEqual(Payment.objects.get(pk=PaymentRequest.objects.get(pk=request_id).payment_id).details, {})
            if required:
                guest.post("/api/orders/guest/session/", data=json.dumps({
                    "qrToken": token, "customerName": "Ana",
                }), content_type="application/json", HTTP_X_CSRFTOKEN=csrf)
                open_session = TableSession.objects.get(access__token=token, status=TableSession.Status.OPEN)
                if open_session.approval_status == TableSession.ApprovalStatus.PENDING:
                    self.approve_guest_access(str(open_session.pk))

    def test_table_payment_combines_open_seat_sessions_and_preserves_members_after_payment(self):
        self.configure_dashboard()
        table_client, table_csrf, table_token = self.open_guest_table()
        product = next(
            item
            for item in self.client.get("/api/menu/").json()["products"]
            if item["fulfillment"] == "kitchen"
        )
        table_order = self.create_guest_order(table_client, table_csrf, table_token, "Ana", product["id"])
        self.assertEqual(table_order.status_code, 201)

        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            seat_qr = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 1,
                "seatIndex": 1,
            })
        self.assertEqual(seat_qr.status_code, 200)
        seat_token = parse_qs(urlparse(seat_qr.json()["url"]).query)["qrToken"][0]
        seat_client = Client(enforce_csrf_checks=True)
        seat_csrf = seat_client.get(reverse("guest-csrf-token")).json()["csrfToken"]
        opened = seat_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": seat_token, "customerName": "Luis"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=seat_csrf,
        )
        self.assertIn(opened.status_code, {200, 201})
        self.assertEqual(self.approve_guest_access(opened.json()["session"]["id"]).status_code, 200)
        seat_order = self.create_guest_order(seat_client, seat_csrf, seat_token, "Luis", product["id"])
        self.assertEqual(seat_order.status_code, 201)

        for order_response in (table_order, seat_order):
            order_data = order_response.json()["order"]
            if not order_data["isApproved"]:
                approved = self.request_json(
                    f"/api/orders/{order_data['id']}/action/",
                    {"action": "approve"},
                )
                self.assertEqual(approved.status_code, 200, approved.content)
            for item in order_response.json()["order"]["items"]:
                ready = self.client.patch(
                    f"/api/orders/items/{item['id']}/",
                    data='{"status":"ready"}',
                    content_type="application/json",
                    HTTP_X_CSRFTOKEN=self.csrf_token,
                )
                self.assertEqual(ready.status_code, 200, ready.content)
                delivered = self.client.patch(
                    f"/api/orders/items/{item['id']}/",
                    data='{"status":"delivered"}',
                    content_type="application/json",
                    HTTP_X_CSRFTOKEN=self.csrf_token,
                )
                self.assertEqual(delivered.status_code, 200, delivered.content)

        request = table_client.post(
            "/api/orders/guest/payment-requests/",
            data=json.dumps({
                "qrToken": table_token,
                "customer": "Ana",
                "scope": "table",
                "method": "cash",
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=table_csrf,
        )
        self.assertEqual(request.status_code, 201, request.content)
        payment_request = request.json()["paymentRequest"]
        self.assertEqual(payment_request["amount"], product["price"] * 2)

        approved = self.request_json(
            f"/api/orders/payment-requests/{payment_request['id']}/",
            {"action": "approve", "details": {"amountReceived": product["price"] * 2}},
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        sessions = TableSession.objects.filter(access__floor_id="salon-principal", access__table_id=1)
        self.assertEqual(sessions.count(), 4)
        self.assertEqual(sessions.filter(status=TableSession.Status.CLOSED).count(), 2)
        self.assertEqual(sessions.filter(status=TableSession.Status.OPEN).count(), 2)

        current_account = table_client.get(
            f"/api/orders/guest/?floorId=salon-principal&tableId=1&qrToken={table_token}"
        )
        self.assertEqual(current_account.status_code, 200)
        self.assertEqual(current_account.json()["orders"], [])
        self.assertEqual(current_account.json()["members"], [])

    def test_sinpe_capture_is_private_and_payment_stays_pending_until_staff_review(self):
        self.configure_dashboard()
        private_dir = TemporaryDirectory()
        public_dir = TemporaryDirectory()
        self.addCleanup(private_dir.cleanup)
        self.addCleanup(public_dir.cleanup)
        product = next(
            item
            for item in self.client.get("/api/menu/").json()["products"]
            if item["fulfillment"] == "kitchen"
        )
        guest_client, guest_csrf, qr_token = self.open_guest_table()
        for customer in ("Ana", "Luis"):
            order = self.create_guest_order(guest_client, guest_csrf, qr_token, customer, product["id"])
            self.assertEqual(order.status_code, 201)

        def screenshot_upload():
            image_bytes = BytesIO()
            Image.new("RGB", (80, 60), "white").save(image_bytes, format="PNG")
            return SimpleUploadedFile("sinpe.png", image_bytes.getvalue(), content_type="image/png")

        def send_sinpe_request():
            return guest_client.post(
                "/api/orders/guest/payment-requests/",
                data={
                    "qrToken": qr_token,
                    "customer": "Ana",
                    "scope": "table",
                    "method": "sinpe",
                    "reference": "SINPE-271",
                    "payerPhone": "88881234",
                    "proof": screenshot_upload(),
                },
                HTTP_X_CSRFTOKEN=guest_csrf,
            )

        with override_settings(
            PRIVATE_UPLOAD_ROOT=Path(private_dir.name),
            MEDIA_ROOT=Path(public_dir.name),
        ):
            request_response = send_sinpe_request()
            self.assertEqual(request_response.status_code, 201)
            payment_request = request_response.json()["paymentRequest"]
            self.assertEqual(payment_request["amount"], product["price"] * 2)
            self.assertTrue(payment_request["proofAvailable"])
            self.assertEqual(payment_request["status"], PaymentRequest.Status.PENDING)
            self.assertFalse(Payment.objects.filter(floor_id="salon-principal", table_id=1).exists())

            private_file = Path(private_dir.name) / PaymentRequest.objects.get(pk=payment_request["id"]).proof_path
            self.assertTrue(private_file.is_file())
            self.assertFalse(private_file.resolve().is_relative_to(Path(public_dir.name).resolve()))
            self.assertEqual(
                guest_client.get(f"/api/orders/payment-requests/{payment_request['id']}/proof/").status_code,
                401,
            )
            waiter = get_user_model().objects.create_user("waiter-payments", password="long-test-password", is_staff=True)
            waiter.user_permissions.add(*Permission.objects.filter(
                content_type__app_label="restaurants",
                codename__in=("view_orders", "manage_orders"),
            ))
            waiter_client = Client()
            waiter_client.force_login(waiter)
            proof_response = waiter_client.get(f"/api/orders/payment-requests/{payment_request['id']}/proof/")
            self.assertEqual(proof_response.status_code, 200)
            self.assertEqual(proof_response["Content-Type"], "image/png")
            self.assertEqual(b"".join(proof_response.streaming_content)[:8], b"\x89PNG\r\n\x1a\n")
            proof_response.close()

            pending_list = waiter_client.get("/api/orders/payment-requests/").json()["paymentRequests"]
            listed = next(item for item in pending_list if item["id"] == payment_request["id"])
            self.assertNotIn("proof_path", listed)
            self.assertEqual(listed["details"]["reference"], "SINPE-271")

            rejected = waiter_client.post(
                f"/api/orders/payment-requests/{payment_request['id']}/",
                data=json.dumps({"action": "reject", "reason": "No coincide el comprobante."}),
                content_type="application/json",
            )
            self.assertEqual(rejected.status_code, 200)
            self.assertEqual(guest_client.get(
                f"/api/orders/guest/payment-requests/{payment_request['id']}/?qrToken={qr_token}"
            ).json()["status"], PaymentRequest.Status.REJECTED)
            self.assertFalse(Payment.objects.filter(floor_id="salon-principal", table_id=1).exists())

            verified_request = send_sinpe_request()
            self.assertEqual(verified_request.status_code, 201)
            verified_id = verified_request.json()["paymentRequest"]["id"]
            approved = self.request_json(
                f"/api/orders/payment-requests/{verified_id}/",
                {"action": "approve"},
            )
            self.assertEqual(approved.status_code, 200)
            self.assertEqual(approved.json()["paymentRequest"]["status"], PaymentRequest.Status.APPROVED)
            self.assertEqual(Payment.objects.filter(floor_id="salon-principal", table_id=1).count(), 1)

    def test_orders_cannot_be_routed_to_kitchen_and_unavailable_items_are_rejected(self):
        self.configure_dashboard()
        product = MenuProduct.objects.get(name="Limonada de la casa")
        product.fulfillment = MenuProduct.Fulfillment.WAITER
        product.save(update_fields=["fulfillment"])
        created = self.request_json(
            "/api/orders/",
            {
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": "Servicio",
                "items": [{"productId": str(product.pk), "quantity": 1}],
            },
        )
        self.assertEqual(created.status_code, 201)
        item = created.json()["order"]["items"][0]
        self.assertEqual(item["status"], "waiting")
        self.assertEqual(item["fulfillment"], "waiter")
        kitchen_update = self.client.patch(
            f"/api/orders/items/{item['id']}/",
            data='{"status":"cooking"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(kitchen_update.status_code, 400)
        delivered = self.client.patch(
            f"/api/orders/items/{item['id']}/",
            data='{"status":"delivered"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(delivered.status_code, 200)
        self.assertEqual(delivered.json()["status"], "delivered")

        product.available = False
        product.save(update_fields=["available"])
        visible = self.client.get("/api/menu/").json()["products"]
        self.assertNotIn(str(product.pk), {entry["id"] for entry in visible})
        unavailable_order = self.request_json(
            "/api/orders/",
            {
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": "Servicio",
                "items": [{"productId": str(product.pk), "quantity": 1}],
            },
        )
        self.assertEqual(unavailable_order.status_code, 400)

    def test_expenses_can_be_created_searched_updated_and_deleted(self):
        self.configure_dashboard()
        category_response = self.client.get("/api/expenses/categories/")
        self.assertEqual(category_response.status_code, 200)
        category_created = self.request_json("/api/expenses/categories/", {"name": "Costos temporales"})
        self.assertEqual(category_created.status_code, 201)
        category_id = category_created.json()["category"]["id"]
        category_edited = self.client.patch(
            f"/api/expenses/categories/{category_id}/",
            data='{"name":"Gastos temporales"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(category_edited.status_code, 200)
        category = category_edited.json()["category"]
        today = timezone.localdate().isoformat()
        created = self.request_json(
            "/api/expenses/",
            {
                "categoryId": category["id"],
                "description": "Compra de urgencia",
                "amount": "125.50",
                "date": today,
                "vendor": "Proveedor local",
                "paymentMethod": "transfer",
                "reference": "FAC-42",
                "notes": "Reposición para el turno",
            },
        )
        self.assertEqual(created.status_code, 201)
        expense = created.json()["expense"]
        listing = self.client.get(f"/api/expenses/?search=Proveedor&from={today}&to={today}")
        self.assertEqual(listing.status_code, 200)
        self.assertEqual(listing.json()["summary"]["total"], 125.5)
        self.assertEqual(len(listing.json()["expenses"]), 1)
        protected_category = self.client.delete(
            f"/api/expenses/categories/{category_id}/",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(protected_category.status_code, 409)
        updated = self.client.patch(
            f"/api/expenses/{expense['id']}/",
            data='{"amount":"150.00","reason":"Corregir monto digitado"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json()["expense"]["amount"], 150)
        deleted = self.client.delete(
            f"/api/expenses/{expense['id']}/",
            data='{"reason":"Registro duplicado"}',
            content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get("/api/expenses/").json()["expenses"], [])
        audit = self.client.get(f"/api/financial-audit/?entityType=expense&entityId={expense['id']}")
        self.assertEqual(audit.status_code, 200)
        self.assertEqual([event["action"] for event in audit.json()["events"]], ["voided", "updated", "created"])
        category_deleted = self.client.delete(
            f"/api/expenses/categories/{category_id}/",
            HTTP_X_CSRFTOKEN=self.csrf_token,
        )
        self.assertEqual(category_deleted.status_code, 409)

    def test_guest_orders_are_limited_to_real_tables_and_seats(self):
        self.configure_dashboard()
        catalog = self.client.get("/api/menu/").json()
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "",
            "MESA_LAN_ENABLED": "false",
            "MESA_LAN_ADDRESS": "",
        }):
            network_required = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 1,
            })
        self.assertEqual(network_required.status_code, 400)
        self.assertIn("Wi‑Fi privada", network_required.json()["error"])
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            qr_response = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 1,
            })
        self.assertEqual(qr_response.status_code, 200)
        token = parse_qs(urlparse(qr_response.json()["url"]).query)["qrToken"][0]
        guest_client = Client(enforce_csrf_checks=True)
        guest_status = guest_client.get(reverse("dashboard-status")).json()
        self.assertTrue(guest_status["csrfToken"])
        payload = {
            "floorId": "salon-principal",
            "floorName": "Salón principal",
            "tableId": 999,
            "tableName": "Inventada",
            "seatIndex": 0,
            "customer": "Invitado",
            "items": [{"productId": catalog["products"][0]["id"], "quantity": 1}],
            "qrToken": token,
        }
        missing_table = guest_client.post(
            "/api/orders/guest/",
            data=json.dumps(payload),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_status["csrfToken"],
        )
        self.assertEqual(missing_table.status_code, 403)
        opened_session = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": token, "customerName": "Invitado"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_status["csrfToken"],
        )
        self.assertEqual(opened_session.status_code, 201)
        self.assertEqual(self.approve_guest_access(opened_session.json()["session"]["id"]).status_code, 200)
        payload["tableId"] = 1
        payload["seatIndex"] = 9
        invalid_seat = guest_client.post(
            "/api/orders/guest/",
            data=json.dumps(payload),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_status["csrfToken"],
        )
        self.assertEqual(invalid_seat.status_code, 400)
        self.assertEqual(guest_client.get("/api/orders/guest/?floorId=salon-principal&tableId=999").status_code, 404)

    def test_guest_table_session_stays_closed_until_staff_reopens_it(self):
        self.configure_dashboard()
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            qr = self.request_json("/api/orders/qr/", {"floorId": "salon-principal", "tableId": 1})
            second_qr = self.request_json("/api/orders/qr/", {"floorId": "salon-principal", "tableId": 2})
        token = parse_qs(urlparse(qr.json()["url"]).query)["qrToken"][0]
        second_token = parse_qs(urlparse(second_qr.json()["url"]).query)["qrToken"][0]
        guest_client = Client(enforce_csrf_checks=True)
        guest_csrf = guest_client.get(reverse("dashboard-status")).json()["csrfToken"]

        before_open = guest_client.get(f"/api/orders/guest/session/?qrToken={token}")
        self.assertEqual(before_open.json()["status"], "not_started")
        opened_by_guest = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": token, "customerName": "Invitado"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(opened_by_guest.status_code, 201)
        first_session_id = opened_by_guest.json()["session"]["id"]
        self.assertEqual(opened_by_guest.json()["session"]["floorId"], "salon-principal")
        self.assertEqual(opened_by_guest.json()["session"]["floorName"], "Salón principal")
        self.assertEqual(opened_by_guest.json()["session"]["tableId"], 1)
        self.assertEqual(opened_by_guest.json()["session"]["tableName"], "Mesa 01")
        self.assertEqual(self.approve_guest_access(opened_by_guest.json()["session"]["id"]).status_code, 200)
        opened_at_second_table = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": second_token, "customerName": "Luis"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(opened_at_second_table.status_code, 201)
        self.assertEqual(opened_at_second_table.json()["session"]["tableId"], 2)
        self.assertEqual(opened_at_second_table.json()["session"]["tableName"], "Mesa 02")
        self.assertEqual(self.approve_guest_access(opened_at_second_table.json()["session"]["id"]).status_code, 200)

        catalog = guest_client.get("/api/menu/").json()
        guest_order = guest_client.post(
            "/api/orders/guest/",
            data=json.dumps({
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": "Invitado",
                "items": [{"productId": catalog["products"][0]["id"], "quantity": 1}],
                "qrToken": token,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(guest_order.status_code, 201)

        closed = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal",
            "tableId": 1,
            "action": "close",
        })
        self.assertEqual(closed.status_code, 200)
        self.assertEqual(closed.json()["session"]["status"], TableSession.Status.CLOSED)
        self.assertEqual(guest_client.get(f"/api/orders/guest/session/?qrToken={token}").json()["status"], "closed")
        self.assertFalse(guest_client.get(f"/api/orders/guest/session/?qrToken={token}").json()["acceptingGuests"])
        retry = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": token, "customerName": "Invitado"}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(retry.status_code, 409)
        self.assertIn("no está habilitada", retry.json()["error"])
        closed_order = guest_client.post(
            "/api/orders/guest/",
            data=json.dumps({
                "floorId": "salon-principal",
                "floorName": "Salón principal",
                "tableId": 1,
                "tableName": "Mesa 01",
                "customer": "Invitado",
                "items": [{"productId": catalog["products"][0]["id"], "quantity": 1}],
                "qrToken": token,
            }),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=guest_csrf,
        )
        self.assertEqual(closed_order.status_code, 410)

        reopened = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal",
            "tableId": 1,
            "action": "open",
        })
        self.assertEqual(reopened.status_code, 201)
        self.assertNotEqual(reopened.json()["session"]["id"], first_session_id)
        self.assertEqual(guest_client.get(f"/api/orders/guest/session/?qrToken={token}").json()["status"], "open")
        self.assertTrue(guest_client.get(f"/api/orders/guest/session/?qrToken={token}").json()["acceptingGuests"])

    def test_guest_client_cannot_open_another_table_until_current_session_closes(self):
        self.configure_dashboard()
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            first_qr = self.request_json("/api/orders/qr/", {"floorId": "salon-principal", "tableId": 1})
            second_qr = self.request_json("/api/orders/qr/", {"floorId": "salon-principal", "tableId": 2})
        first_token = parse_qs(urlparse(first_qr.json()["url"]).query)["qrToken"][0]
        second_token = parse_qs(urlparse(second_qr.json()["url"]).query)["qrToken"][0]
        client_id = "ca6b72d8-25ad-4b1d-bc6d-442f14f02592"
        guest_client = Client(enforce_csrf_checks=True)
        csrf_token = guest_client.get(reverse("guest-csrf-token")).json()["csrfToken"]

        opened = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": first_token, "customerName": "Ana", "clientId": client_id}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        self.assertEqual(opened.status_code, 201, opened.content)
        another_guest = guest_client.get(
            f"/api/orders/guest/session/?qrToken={first_token}&clientId=1c958763-ddac-45a2-a9d5-3d920c89b5d2"
        )
        self.assertEqual(another_guest.status_code, 200)
        self.assertEqual(another_guest.json()["status"], "open")
        blocked_get = guest_client.get(
            f"/api/orders/guest/session/?qrToken={second_token}&clientId={client_id}"
        )
        self.assertEqual(blocked_get.status_code, 409)
        self.assertIn("Mesa 01", blocked_get.json()["error"])
        blocked_post = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": second_token, "customerName": "Ana", "clientId": client_id}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        self.assertEqual(blocked_post.status_code, 409)

        closed = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal",
            "tableId": 1,
            "action": "close",
        })
        self.assertEqual(closed.status_code, 200, closed.content)
        closed_status = guest_client.get(
            f"/api/orders/guest/session/?qrToken={first_token}&clientId={client_id}"
        )
        self.assertEqual(closed_status.json()["status"], "closed")

        reopened_elsewhere = guest_client.post(
            "/api/orders/guest/session/",
            data=json.dumps({"qrToken": second_token, "customerName": "Ana", "clientId": client_id}),
            content_type="application/json",
            HTTP_X_CSRFTOKEN=csrf_token,
        )
        self.assertEqual(reopened_elsewhere.status_code, 201, reopened_elsewhere.content)
        self.assertEqual(reopened_elsewhere.json()["session"]["tableId"], 2)

    def test_staff_can_block_one_seat_or_the_whole_table_and_reenable_them(self):
        self.configure_dashboard()
        seat = TableAccess.objects.create(floor_id="salon-principal", table_id=1, seat_index=0, token="a" * 40)
        other = TableAccess.objects.create(floor_id="salon-principal", table_id=1, seat_index=1, token="b" * 40)
        guest = Client(enforce_csrf_checks=True)
        csrf = guest.get(reverse("guest-csrf-token")).json()["csrfToken"]

        def request_access(access, client_id):
            return guest.post(
                "/api/orders/guest/session/",
                data=json.dumps({"qrToken": access.token, "customerName": "Ana", "clientId": client_id}),
                content_type="application/json", HTTP_X_CSRFTOKEN=csrf,
            )

        first_id = "ca6b72d8-25ad-4b1d-bc6d-442f14f02592"
        second_id = "1c958763-ddac-45a2-a9d5-3d920c89b5d2"
        self.assertEqual(request_access(seat, first_id).status_code, 201)
        self.assertEqual(request_access(other, second_id).status_code, 201)
        close_seat = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal", "tableId": 1, "seatIndex": 0, "action": "close",
        })
        self.assertEqual(close_seat.status_code, 200, close_seat.content)
        self.assertEqual(request_access(seat, first_id).status_code, 409)
        self.assertTrue(guest.get(f"/api/orders/guest/session/?qrToken={other.token}&clientId={second_id}").json()["acceptingGuests"])
        self.assertIn(
            {"floorId": "salon-principal", "tableId": 1, "seatIndex": 0},
            self.client.get("/api/orders/sessions/?floorId=salon-principal").json()["blockedAccess"],
        )
        table_access = TableAccess.objects.get(floor_id="salon-principal", table_id=1, seat_index__isnull=True)
        third_id = "4cab8d97-9279-4c17-bc06-001221762727"
        table_request = request_access(table_access, third_id)
        self.assertEqual(table_request.status_code, 201, table_request.content)
        self.assertEqual(self.approve_guest_access(table_request.json()["session"]["id"]).status_code, 200)
        blocked_order = guest.post(
            "/api/orders/guest/",
            data=json.dumps({
                "floorId": "salon-principal", "tableId": 1, "seatIndex": 0,
                "customer": "Ana", "items": [{"productId": "1", "quantity": 1}], "qrToken": table_access.token,
            }),
            content_type="application/json", HTTP_X_CSRFTOKEN=csrf,
        )
        self.assertEqual(blocked_order.status_code, 409, blocked_order.content)
        blocked_call = guest.post(
            "/api/orders/guest/waiter-call/",
            data=json.dumps({"qrToken": table_access.token, "callerName": "Ana", "seatIndex": 0}),
            content_type="application/json", HTTP_X_CSRFTOKEN=csrf,
        )
        self.assertEqual(blocked_call.status_code, 409, blocked_call.content)

        close_table = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal", "tableId": 1, "action": "close",
        })
        self.assertEqual(close_table.status_code, 200, close_table.content)
        self.assertEqual(request_access(other, second_id).status_code, 409)
        reopen_seat = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal", "tableId": 1, "seatIndex": 0, "action": "open",
        })
        self.assertEqual(reopen_seat.status_code, 400)
        reopen_table = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal", "tableId": 1, "action": "open",
        })
        self.assertEqual(reopen_table.status_code, 201, reopen_table.content)
        self.assertEqual(request_access(seat, first_id).status_code, 409)
        reopen_seat = self.request_json("/api/orders/sessions/", {
            "floorId": "salon-principal", "tableId": 1, "seatIndex": 0, "action": "open",
        })
        self.assertEqual(reopen_seat.status_code, 201, reopen_seat.content)
        self.assertEqual(request_access(seat, first_id).status_code, 200)

    def test_bar_chair_qr_toggle_and_counter_sales_are_persisted_atomically(self):
        self.configure_dashboard()
        configuration = FloorPlanConfiguration.get_current()
        floors = configuration.floors
        floors[0]["bar"]["chairs"] = [{
            "id": 7,
            "x": 50,
            "y": 50,
            "angle": 0,
            "qrEnabled": False,
        }]
        FloorPlanConfiguration.objects.filter(pk=configuration.pk).update(floors=floors)

        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            disabled_qr = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 7,
            })
        self.assertEqual(disabled_qr.status_code, 400)

        catalog = self.client.get("/api/menu/").json()["products"]
        product = catalog[0]
        invalid_cash = self.request_json("/api/orders/counter/", {
            "customer": "Mostrador",
            "items": [{"productId": product["id"], "quantity": 1}],
            "method": "cash",
            "details": {"amountReceived": "0"},
        })
        self.assertEqual(invalid_cash.status_code, 400)
        self.assertFalse(Order.objects.filter(order_type=Order.Type.COUNTER).exists())
        self.assertFalse(Payment.objects.filter(floor_id="mostrador").exists())

        cash_sale = self.request_json("/api/orders/counter/", {
            "customer": "Mostrador",
            "items": [{"productId": product["id"], "quantity": 1}],
            "method": "cash",
            "details": {"amountReceived": str(product["price"] + 5)},
        })
        self.assertEqual(cash_sale.status_code, 201)
        self.assertEqual(cash_sale.json()["payment"]["details"]["change"], "5.00")

        card_sale = self.request_json("/api/orders/counter/", {
            "customer": "Mostrador",
            "items": [{"productId": product["id"], "quantity": 1}],
            "method": "card",
            "details": {
                "reference": "AUTH-42",
                "brand": "visa",
                "lastFour": "4242",
                "cardNumber": "4111111111111111",
            },
        })
        self.assertEqual(card_sale.status_code, 201)
        self.assertNotIn("cardNumber", card_sale.json()["payment"]["details"])

        sinpe_sale = self.request_json("/api/orders/counter/", {
            "customer": "Mostrador",
            "items": [{"productId": product["id"], "quantity": 1}],
            "method": "sinpe",
            "details": {"reference": "SINPE-42", "payerPhone": "88881234"},
        })
        self.assertEqual(sinpe_sale.status_code, 201)
        self.assertEqual(Order.objects.filter(order_type=Order.Type.COUNTER).count(), 3)
        self.assertEqual(self.client.get("/api/orders/payments/").json()["tables"], [])
        recent_sales = self.client.get("/api/orders/counter/").json()["recentSales"]
        self.assertEqual(len(recent_sales), 3)

        floors = FloorPlanConfiguration.get_current().floors
        floors[0]["bar"]["chairs"][0]["qrEnabled"] = True
        configuration = FloorPlanConfiguration.get_current()
        FloorPlanConfiguration.objects.filter(pk=configuration.pk).update(floors=floors)
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            active_qr = self.request_json("/api/orders/qr/", {
                "floorId": "salon-principal",
                "tableId": 7,
            })
        self.assertEqual(active_qr.status_code, 200)
        self.assertTrue(TableAccess.objects.filter(floor_id="salon-principal", table_id=7, enabled=True).exists())

    def test_qr_network_status_reports_automatic_private_wifi_address(self):
        self.configure_dashboard()
        with patch.dict(os.environ, {
            "MESA_PUBLIC_URL": "http://192.168.1.50:8443",
            "MESA_LAN_ENABLED": "true",
            "MESA_LAN_ADDRESS": "192.168.1.50",
            "MESA_HTTPS": "false",
        }):
            response = self.client.get("/api/orders/qr/status/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "enabled": True,
            "address": "http://192.168.1.50:8443",
            "security": "http",
            "message": "",
        })

    def test_private_wifi_http_exposes_guest_menu_but_not_dashboard(self):
        self.configure_dashboard()
        guest_client = Client(enforce_csrf_checks=True)
        remote_address = "192.168.1.60"
        TableAccess.objects.create(
            floor_id="salon-principal",
            table_id=1,
            token="a" * 43,
        )

        with override_settings(LAN_GUEST_ONLY=True):
            self.assertEqual(guest_client.get("/menu", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(guest_client.get("/api/auth/status/", REMOTE_ADDR=remote_address).status_code, 200)
            guest_csrf = guest_client.get("/api/guest/csrf/", REMOTE_ADDR=remote_address)
            self.assertEqual(guest_csrf.status_code, 200)
            self.assertEqual(set(guest_csrf.json()), {"csrfToken"})
            self.assertEqual(guest_client.get("/api/menu/", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(guest_client.get("/", REMOTE_ADDR=remote_address).status_code, 403)
            self.assertEqual(guest_client.get("/api/business/", REMOTE_ADDR=remote_address).status_code, 403)
            csrf_token = guest_csrf.json()["csrfToken"]
            session = guest_client.post(
                "/api/orders/guest/session/",
                data=json.dumps({"qrToken": "a" * 43, "customerName": "Invitado"}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=csrf_token,
                REMOTE_ADDR=remote_address,
            )
            self.assertEqual(session.status_code, 201)

    def test_waiter_lan_route_only_exposes_order_workflows(self):
        self.configure_dashboard()
        role = Group.objects.create(name="Mesera LAN")
        role.permissions.add(*Permission.objects.filter(
            content_type__app_label="restaurants",
            codename__in=("view_orders", "manage_orders"),
        ))
        waiter = get_user_model().objects.create_user(
            username="mesera",
            password="waiter-long-password",
            is_staff=True,
        )
        waiter.groups.add(role)
        remote_address = "192.168.1.60"
        waiter_client = Client(enforce_csrf_checks=True)
        with patch.dict(os.environ, {"MESA_PUBLIC_URL": "http://192.168.1.50:8443", "MESA_LAN_ENABLED": "true"}):
            status_response = waiter_client.get("/api/auth/status/", REMOTE_ADDR=remote_address)
            status = status_response.json()
            login = waiter_client.post(
                "/api/auth/login/",
                data=json.dumps({"username": "mesera", "password": "waiter-long-password"}),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=status["csrfToken"],
                REMOTE_ADDR=remote_address,
            )
        self.assertEqual(login.status_code, 200)
        csrf = waiter_client.get("/api/auth/status/", REMOTE_ADDR=remote_address).json()["csrfToken"]

        frontend_dir = TemporaryDirectory()
        self.addCleanup(frontend_dir.cleanup)
        Path(frontend_dir.name, "index.html").write_text("<!doctype html><title>Mesa</title>", encoding="utf-8")
        Path(frontend_dir.name, "sw.js").write_text("// service worker", encoding="utf-8")
        Path(frontend_dir.name, "manifest.webmanifest").write_text("{}", encoding="utf-8")
        with override_settings(LAN_GUEST_ONLY=True, FRONTEND_DIST_DIR=Path(frontend_dir.name)):
            self.assertEqual(waiter_client.get("/waiter/", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(waiter_client.get("/sw.js", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(waiter_client.get("/manifest.webmanifest", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(waiter_client.post("/sw.js", REMOTE_ADDR=remote_address).status_code, 403)
            self.assertEqual(waiter_client.get("/api/orders/", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(waiter_client.get("/api/floorplan/tables/", REMOTE_ADDR=remote_address).status_code, 200)
            self.assertEqual(waiter_client.get("/api/menu/?dashboard=1", REMOTE_ADDR=remote_address).status_code, 200)
            product_id = waiter_client.get("/api/menu/?dashboard=1", REMOTE_ADDR=remote_address).json()["products"][0]["id"]
            order = waiter_client.post(
                "/api/orders/",
                data=json.dumps({
                    "floorId": "salon-principal",
                    "floorName": "Salón principal",
                    "tableId": 1,
                    "tableName": "Mesa 01",
                    "seatIndex": 0,
                    "customer": "Cliente móvil",
                    "items": [{"productId": product_id, "quantity": 1}],
                }),
                content_type="application/json",
                HTTP_X_CSRFTOKEN=csrf,
                REMOTE_ADDR=remote_address,
            )
            self.assertEqual(order.status_code, 201)
            self.assertEqual(waiter_client.get("/", REMOTE_ADDR=remote_address).status_code, 403)
            self.assertEqual(waiter_client.get("/api/business/", REMOTE_ADDR=remote_address).status_code, 403)
            self.assertEqual(waiter_client.get("/api/orders/payments/", REMOTE_ADDR=remote_address).status_code, 403)
            self.assertEqual(waiter_client.get("/api/orders/qr/status/", REMOTE_ADDR=remote_address).status_code, 403)
            self.assertEqual(waiter_client.post("/api/orders/sessions/", REMOTE_ADDR=remote_address).status_code, 403)
