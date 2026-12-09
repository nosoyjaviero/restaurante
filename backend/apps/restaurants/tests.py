import io
import json
import tempfile

from PIL import Image
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings

from .models import BusinessProfile


User = get_user_model()


class BusinessBrandingTests(TestCase):
    def setUp(self):
        user = User.objects.create_user("owner", password="long-test-password", is_staff=True)
        permission = Permission.objects.get(
            content_type__app_label="restaurants",
            codename="manage_business",
        )
        user.user_permissions.add(permission)
        self.client.force_login(user)

    def test_logo_upload_is_normalized_and_print_settings_are_saved(self):
        image_buffer = io.BytesIO()
        Image.new("RGB", (4, 4), (70, 100, 60)).save(image_buffer, format="PNG")
        upload = SimpleUploadedFile("restaurant-logo.png", image_buffer.getvalue(), content_type="image/png")

        with tempfile.TemporaryDirectory() as media_root, override_settings(MEDIA_ROOT=media_root):
            logo_response = self.client.post("/api/business/logo/", {"logo": upload})
            self.assertEqual(logo_response.status_code, 201, logo_response.content)
            profile = BusinessProfile.get_current()
            self.assertTrue(profile.logo.name.endswith(".webp"))
            with Image.open(profile.logo.path) as stored_logo:
                self.assertEqual(stored_logo.format, "WEBP")

            branding = self.client.get("/api/business/branding/").json()
            self.assertEqual(branding["logoUrl"], profile.logo.url)

            settings_response = self.client.patch(
                "/api/business/",
                data=json.dumps({
                    "receiptPaperWidth": "58",
                    "receiptFooter": "Gracias",
                    "cedulaJuridica": "3-101-123456",
                }),
                content_type="application/json",
            )
            self.assertEqual(settings_response.status_code, 200, settings_response.content)
            profile.refresh_from_db()
            self.assertEqual(profile.receipt_paper_width, "58")
            self.assertEqual(profile.receipt_footer, "Gracias")
            self.assertEqual(profile.cedula_juridica, "3101123456")
            self.assertEqual(settings_response.json()["cedulaJuridica"], "3101123456")

    def test_juridical_id_must_contain_ten_digits(self):
        response = self.client.patch(
            "/api/business/",
            data=json.dumps({"cedulaJuridica": "3-101-12345"}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(BusinessProfile.get_current().cedula_juridica, "")

    def test_non_image_logo_is_rejected(self):
        upload = SimpleUploadedFile("logo.png", b"not an image", content_type="image/png")

        response = self.client.post("/api/business/logo/", {"logo": upload})

        self.assertEqual(response.status_code, 400)
        self.assertFalse(BusinessProfile.get_current().logo)
