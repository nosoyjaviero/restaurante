import json
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from apps.menu.models import DailyProductStock, MenuCategory, MenuProduct

from .models import DeliveryDriver, DeliveryOffer, DeliveryOrder, DeliverySettings
from .views import _distance_km

User = get_user_model()


class DeliveryOrderTests(TestCase):
    def setUp(self):
        cache.clear()
        self.settings = DeliverySettings.get_current()
        self.settings.enabled = True
        self.settings.restaurant_latitude = Decimal("8.6390")
        self.settings.restaurant_longitude = Decimal("-83.1660")
        self.settings.base_fee = Decimal("500.00")
        self.settings.fee_per_km = Decimal("250.00")
        self.settings.minimum_fee = Decimal("0.00")
        self.settings.max_distance_km = Decimal("25.00")
        self.settings.save()
        self.category = MenuCategory.objects.create(name="Delivery")
        self.product = MenuProduct.objects.create(
            category=self.category,
            name="Casado",
            price=Decimal("3500.00"),
            daily_limit=2,
        )
        self.payload = {
            "customerName": "Ana",
            "customerPhone": "8888-8888",
            "address": "Barrio Centro, Golfito",
            "landmark": "Frente al parque",
            "latitude": 8.641,
            "longitude": -83.165,
            "paymentMethod": "cash",
            "items": [{"productId": str(self.product.pk), "quantity": 1}],
        }

    @override_settings(OPENROUTESERVICE_API_KEY="test-routing-key")
    @patch("apps.delivery.views._route_distance_km", return_value=Decimal("4.00"))
    def test_delivery_order_reserves_daily_stock_and_calculates_fee(self, _route):
        response = self.client.post(
            "/api/delivery/orders/",
            data=json.dumps(self.payload),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201)
        order = DeliveryOrder.objects.get()
        stock = DailyProductStock.objects.get(product=self.product, business_date=timezone.localdate())
        self.assertEqual(order.delivery_fee, Decimal("1500.00"))
        self.assertEqual(order.total, Decimal("5000.00"))
        self.assertEqual(stock.reserved_quantity, 1)
        self.assertEqual(order.status, DeliveryOrder.Status.RECEIVED)
        self.assertEqual(len(response.json()["trackingToken"]), 36)

    @override_settings(OPENROUTESERVICE_API_KEY="test-routing-key")
    @patch("apps.delivery.views._route_distance_km", return_value=Decimal("4.00"))
    def test_order_is_rejected_when_daily_product_limit_is_exceeded(self, _route):
        self.client.post(
            "/api/delivery/orders/",
            data=json.dumps(self.payload | {"items": [{"productId": str(self.product.pk), "quantity": 2}]}),
            content_type="application/json",
        )
        response = self.client.post(
            "/api/delivery/orders/",
            data=json.dumps(self.payload),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(DeliveryOrder.objects.count(), 1)
        stock = DailyProductStock.objects.get(product=self.product, business_date=timezone.localdate())
        self.assertEqual(stock.reserved_quantity, 2)

    def test_checkout_is_disabled_until_routing_is_configured(self):
        response = self.client.post(
            "/api/delivery/orders/",
            data=json.dumps(self.payload),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 503)
        self.assertEqual(DeliveryOrder.objects.count(), 0)

    @override_settings(OPENROUTESERVICE_API_KEY="test-routing-key")
    @patch("apps.delivery.views._route_distance_km", return_value=Decimal("4.00"))
    def test_delivery_quote_returns_road_distance_and_fee(self, _route):
        response = self.client.post(
            "/api/delivery/quote/",
            data=json.dumps({"latitude": 8.641, "longitude": -83.165}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"distanceKm": 4.0, "deliveryFee": 1500.0})

    def test_driver_registration_requires_long_password_and_stays_pending(self):
        response = self.client.post(
            "/api/delivery/drivers/register/",
            data=json.dumps({
                "name": "Luis Motorista",
                "email": "luis@example.com",
                "phone": "8888-9999",
                "vehicle": "motorcycle",
                "plate": "ABC123",
                "password": "short",
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(User.objects.filter(username="luis@example.com").exists())

        response = self.client.post(
            "/api/delivery/drivers/register/",
            data=json.dumps({
                "name": "Luis Motorista",
                "email": "luis@example.com",
                "phone": "8888-9999",
                "vehicle": "motorcycle",
                "plate": "ABC123",
                "password": "a-long-driver-password",
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201)
        driver = DeliveryDriver.objects.get(user__username="luis@example.com")
        self.assertEqual(driver.status, DeliveryDriver.Status.PENDING)
        self.assertFalse(driver.available)
        self.assertFalse(driver.user.is_staff)


class DeliveryDispatchTests(TestCase):
    @override_settings(OPENROUTESERVICE_API_KEY="test-routing-key")
    def test_ready_order_offers_to_nearest_three_and_first_accept_wins(self):
        manager = User.objects.create_superuser(
            "delivery-owner",
            "owner@example.com",
            "long-test-password",
        )
        admin_client = self.client
        admin_client.force_login(manager)
        settings_obj = DeliverySettings.get_current()
        settings_obj.enabled = True
        settings_obj.restaurant_latitude = Decimal("8.6390")
        settings_obj.restaurant_longitude = Decimal("-83.1660")
        settings_obj.max_distance_km = Decimal("25.00")
        settings_obj.offer_radius_km = Decimal("5.00")
        settings_obj.offer_radius_step_km = Decimal("5.00")
        settings_obj.offer_batch_size = 3
        settings_obj.save()
        order = DeliveryOrder.objects.create(
            reference="DEL-TEST-1",
            customer_name="Ana",
            customer_phone="8888-8888",
            address="Barrio Centro",
            latitude=Decimal("8.6410"),
            longitude=Decimal("-83.1650"),
            distance_km=Decimal("1.00"),
            items=[],
            subtotal=Decimal("1000.00"),
            delivery_fee=Decimal("500.00"),
            total=Decimal("1500.00"),
            payment_method=DeliveryOrder.PaymentMethod.CASH,
            status=DeliveryOrder.Status.PREPARING,
        )
        drivers = []
        for index, longitude in enumerate(("-83.1650", "-83.1600", "-83.1550", "-83.1500")):
            user = User.objects.create_user(
                f"driver-{index}@example.com",
                password="long-driver-password",
            )
            drivers.append(DeliveryDriver.objects.create(
                user=user,
                full_name=f"Driver {index}",
                phone="8888-7777",
                vehicle=DeliveryDriver.Vehicle.MOTORCYCLE,
                status=DeliveryDriver.Status.APPROVED,
                available=True,
                latitude=Decimal("8.6390"),
                longitude=Decimal(longitude),
                location_updated_at=timezone.now(),
            ))

        response = admin_client.patch(
            "/api/delivery/admin/",
            data=json.dumps({"action": "order_status", "orderId": str(order.pk), "status": "ready"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        offers = list(DeliveryOffer.objects.filter(order=order).order_by("distance_km"))
        self.assertEqual(len(offers), 3)
        self.assertNotIn(drivers[3], [offer.driver for offer in offers])

        driver_client = self.client
        driver_client.force_login(offers[0].driver.user)
        response = driver_client.post(
            f"/api/delivery/drivers/offers/{offers[0].pk}/",
            data=json.dumps({"action": "accept"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200)
        order.refresh_from_db()
        self.assertEqual(order.status, DeliveryOrder.Status.ASSIGNED)
        self.assertEqual(order.driver_id, offers[0].driver_id)
        self.assertIsNotNone(order.pickup_deadline)
        self.assertEqual(
            DeliveryOffer.objects.filter(
                order=order,
                status=DeliveryOffer.Status.WITHDRAWN,
            ).count(),
            2,
        )

    def test_distance_helper_returns_zero_for_same_coordinates(self):
        self.assertEqual(_distance_km(8.6, -83.1, 8.6, -83.1), 0.0)

    @override_settings(OPENROUTESERVICE_API_KEY="test-routing-key")
    def test_dispatch_expands_radius_when_initial_group_has_no_drivers(self):
        manager = User.objects.create_superuser(
            "delivery-owner",
            "owner@example.com",
            "long-test-password",
        )
        self.client.force_login(manager)
        settings_obj = DeliverySettings.get_current()
        settings_obj.enabled = True
        settings_obj.restaurant_latitude = Decimal("8.6390")
        settings_obj.restaurant_longitude = Decimal("-83.1660")
        settings_obj.max_distance_km = Decimal("5.00")
        settings_obj.offer_radius_km = Decimal("1.00")
        settings_obj.offer_radius_step_km = Decimal("1.00")
        settings_obj.offer_batch_size = 3
        settings_obj.save()
        order = DeliveryOrder.objects.create(
            reference="DEL-TEST-2",
            customer_name="Ana",
            customer_phone="8888-8888",
            address="Barrio Centro",
            latitude=Decimal("8.6410"),
            longitude=Decimal("-83.1650"),
            distance_km=Decimal("1.00"),
            items=[],
            subtotal=Decimal("1000.00"),
            delivery_fee=Decimal("500.00"),
            total=Decimal("1500.00"),
            payment_method=DeliveryOrder.PaymentMethod.CASH,
            status=DeliveryOrder.Status.READY,
            dispatch_batch=1,
        )
        user = User.objects.create_user("far-driver@example.com", password="long-driver-password")
        driver = DeliveryDriver.objects.create(
            user=user,
            full_name="Far Driver",
            phone="8888-7777",
            vehicle=DeliveryDriver.Vehicle.MOTORCYCLE,
            status=DeliveryDriver.Status.APPROVED,
            available=True,
            latitude=Decimal("8.6390"),
            longitude=Decimal("-83.1500"),
            location_updated_at=timezone.now(),
        )

        response = self.client.get("/api/delivery/admin/")

        self.assertEqual(response.status_code, 200)
        offer = DeliveryOffer.objects.get(order=order, driver=driver)
        self.assertEqual(offer.batch_number, 2)
