import json
import tempfile
from datetime import timedelta
from decimal import Decimal
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone

from .models import DailyProductStock, DemoSale, Ingredient, InventoryMovement, MenuCategory, MenuProduct


User = get_user_model()


class InventoryApiTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("inventory-manager", password="long-test-password", is_staff=True)
        permissions = Permission.objects.filter(
            content_type__app_label="restaurants",
            codename__in=["view_inventory", "manage_inventory", "view_menu", "manage_menu"],
        )
        self.user.user_permissions.add(*permissions)
        self.client.force_login(self.user)

    def test_inventory_list_endpoint_returns_json(self):
        response = self.client.get("/api/menu/inventory/")

        self.assertEqual(response.status_code, 200, response.content)
        self.assertTrue(response.headers["Content-Type"].startswith("application/json"))
        self.assertEqual(response.json(), {"ingredients": [], "movements": []})

    def test_purchase_updates_stock_average_cost_and_product_recipe_yield(self):
        ingredient_response = self.client.post(
            "/api/menu/inventory/",
            data=json.dumps({
                "name": "Queso",
                "baseUnit": "g",
                "lowStockThreshold": 100,
            }),
            content_type="application/json",
        )
        self.assertEqual(ingredient_response.status_code, 201, ingredient_response.content)
        ingredient_id = ingredient_response.json()["ingredient"]["id"]

        purchase_response = self.client.post(
            f"/api/menu/inventory/{ingredient_id}/purchases/",
            data=json.dumps({"quantity": 2, "unit": "kg", "totalCost": 1000, "note": "Proveedor"}),
            content_type="application/json",
        )
        self.assertEqual(purchase_response.status_code, 201, purchase_response.content)
        self.assertEqual(purchase_response.json()["ingredient"]["stock"], 2000)
        self.assertEqual(purchase_response.json()["ingredient"]["averageUnitCost"], 0.5)

        category = MenuCategory.objects.create(name="Platillos")
        product_response = self.client.post(
            "/api/menu/products/",
            data=json.dumps({
                "name": "Quesadilla",
                "description": "",
                "categoryId": str(category.pk),
                "price": 1200,
                "emoji": "🧀",
                "fulfillment": "kitchen",
                "recipe": [{"ingredientId": ingredient_id, "quantity": 100}],
            }),
            content_type="application/json",
        )
        self.assertEqual(product_response.status_code, 201, product_response.content)
        product = product_response.json()["product"]
        self.assertEqual(product["ingredientCost"], 50)
        self.assertEqual(product["availableServings"], 20)
        self.assertEqual(product["recipe"][0]["unit"], Ingredient.BaseUnit.GRAM)

        second_purchase = self.client.post(
            f"/api/menu/inventory/{ingredient_id}/purchases/",
            data=json.dumps({"quantity": 500, "unit": "g", "totalCost": 400, "note": ""}),
            content_type="application/json",
        )
        self.assertEqual(second_purchase.status_code, 201, second_purchase.content)
        ingredient = Ingredient.objects.get(pk=ingredient_id)
        self.assertEqual(ingredient.average_unit_cost, Decimal("0.560000"))
        self.assertEqual(
            InventoryMovement.objects.filter(ingredient=ingredient, kind=InventoryMovement.Kind.PURCHASE).count(),
            2,
        )
        catalog_product = next(
            item for item in self.client.get("/api/menu/?dashboard=1").json()["products"]
            if item["id"] == product["id"]
        )
        self.assertEqual(catalog_product["availableServings"], 25)

    def test_invalid_unit_does_not_change_stock(self):
        ingredient = Ingredient.objects.create(name="Leche", base_unit=Ingredient.BaseUnit.MILLILITER)
        response = self.client.post(
            f"/api/menu/inventory/{ingredient.pk}/purchases/",
            data=json.dumps({"quantity": 1, "unit": "kg", "totalCost": 1000}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(InventoryMovement.objects.filter(ingredient=ingredient).exists())

    def test_unavailable_products_are_hidden_from_guest_menu_but_remain_in_dashboard(self):
        category = MenuCategory.objects.create(name="Disponibilidad pública")
        available = MenuProduct.objects.create(category=category, name="Agua", price=Decimal("500"))
        unavailable = MenuProduct.objects.create(
            category=category,
            name="Té agotado",
            price=Decimal("800"),
            available=False,
        )

        guest_products = self.client.get("/api/menu/").json()["products"]
        dashboard_products = self.client.get("/api/menu/?dashboard=1").json()["products"]

        guest_product_ids = {product["id"] for product in guest_products}
        self.assertIn(str(available.pk), guest_product_ids)
        self.assertNotIn(str(unavailable.pk), guest_product_ids)
        dashboard_product_ids = {product["id"] for product in dashboard_products}
        self.assertIn(str(available.pk), dashboard_product_ids)
        self.assertIn(str(unavailable.pk), dashboard_product_ids)

    def test_product_description_is_saved_and_returned_in_guest_menu(self):
        category = MenuCategory.objects.create(name="Descripción pública")
        response = self.client.post(
            "/api/menu/products/",
            data=json.dumps({
                "name": "Café de la casa",
                "description": "Café de altura con leche espumada.",
                "categoryId": str(category.pk),
                "price": 1200,
                "emoji": "☕",
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201, response.content)
        public_product = next(
            item for item in self.client.get("/api/menu/").json()["products"]
            if item["id"] == response.json()["product"]["id"]
        )
        self.assertEqual(public_product["description"], "Café de altura con leche espumada.")

    def test_daily_limit_is_saved_validated_and_exhausted_products_are_unavailable_to_guests(self):
        category = MenuCategory.objects.create(name="Productos con cupo")
        response = self.client.post(
            "/api/menu/products/",
            data=json.dumps({
                "name": "Empanada",
                "categoryId": str(category.pk),
                "price": 1000,
                "dailyLimit": 2,
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        product_id = response.json()["product"]["id"]
        product = MenuProduct.objects.get(pk=product_id)
        self.assertEqual(response.json()["product"]["dailyLimit"], 2)

        DailyProductStock.objects.create(
            product=product,
            business_date=timezone.localdate(),
            reserved_quantity=1,
        )
        public_product = next(
            item for item in self.client.get("/api/menu/").json()["products"]
            if item["id"] == product_id
        )
        self.assertEqual(public_product["dailyCommitted"], 1)
        self.assertEqual(public_product["dailyRemaining"], 1)

        DailyProductStock.objects.filter(product=product).update(reserved_quantity=2)
        exhausted = next(
            item for item in self.client.get("/api/menu/").json()["products"]
            if item["id"] == product_id
        )
        self.assertFalse(exhausted["available"])
        self.assertEqual(exhausted["dailyRemaining"], 0)
        dashboard_product = next(
            item for item in self.client.get("/api/menu/?dashboard=1").json()["products"]
            if item["id"] == product_id
        )
        self.assertEqual(dashboard_product["dailyRemaining"], 0)

        invalid = self.client.patch(
            f"/api/menu/products/{product_id}/",
            data=json.dumps({"dailyLimit": 0}),
            content_type="application/json",
        )
        self.assertEqual(invalid.status_code, 400)

    def test_previous_day_stock_does_not_reduce_today_limit(self):
        product = MenuProduct.objects.create(
            category=MenuCategory.objects.create(name="Cupo por fecha"),
            name="Tamales",
            price=Decimal("1500.00"),
            daily_limit=2,
        )
        DailyProductStock.objects.create(
            product=product,
            business_date=timezone.localdate() - timedelta(days=1),
            reserved_quantity=2,
        )

        public_product = next(
            item for item in self.client.get("/api/menu/").json()["products"]
            if item["id"] == str(product.pk)
        )
        self.assertEqual(public_product["dailyCommitted"], 0)
        self.assertEqual(public_product["dailyRemaining"], 2)


class CostaRicanDemoSeedTests(TestCase):
    def test_seed_is_opt_in_idempotent_and_preserves_existing_products(self):
        category = MenuCategory.objects.create(name="Desayunos")
        existing_product = MenuProduct.objects.create(
            category=category,
            name="Gallo pinto con natilla",
            description="Descripción del negocio",
            price=Decimal("999.00"),
        )
        initial_product_count = MenuProduct.objects.count()
        initial_category_count = MenuCategory.objects.count()

        preview = StringIO()
        call_command("seed_cr_demo", stdout=preview)

        self.assertIn("no se modificó", preview.getvalue())
        self.assertEqual(MenuProduct.objects.count(), initial_product_count)
        self.assertEqual(User.objects.count(), 0)

        with tempfile.TemporaryDirectory() as media_root, override_settings(MEDIA_ROOT=media_root):
            output = StringIO()
            call_command("seed_cr_demo", "--apply", stdout=output)

            self.assertEqual(MenuProduct.objects.count(), initial_product_count + 15)
            self.assertEqual(MenuCategory.objects.count(), initial_category_count + 2)
            existing_product.refresh_from_db()
            self.assertEqual(existing_product.price, Decimal("999.00"))
            self.assertEqual(existing_product.description, "Descripción del negocio")
            self.assertFalse(existing_product.image)
            self.assertTrue(
                MenuProduct.objects.exclude(pk=existing_product.pk)
                .exclude(image="")
                .filter(name="Chifrijo tico")
                .exists()
            )

            credentials = {}
            for line in output.getvalue().splitlines():
                if line.strip().startswith("demo_"):
                    username, password = line.strip().split(": ", 1)
                    credentials[username.split(" ", 1)[0]] = password
            self.assertEqual(set(credentials), {"demo_mesera", "demo_cocina", "demo_caja"})
            for username, password in credentials.items():
                user = User.objects.get(username=username)
                self.assertTrue(user.is_active)
                self.assertTrue(user.is_staff)
                self.assertTrue(user.check_password(password))

            waiter = Group.objects.get(name="Demo Mesero")
            self.assertTrue(waiter.permissions.filter(codename="manage_orders").exists())
            self.assertTrue(waiter.permissions.filter(codename="view_floorplan").exists())

            repeat_output = StringIO()
            call_command("seed_cr_demo", "--apply", stdout=repeat_output)
            self.assertEqual(MenuProduct.objects.count(), initial_product_count + 15)
            self.assertEqual(User.objects.count(), 3)
            self.assertIn("Las cuentas demo ya existían", repeat_output.getvalue())

    def test_seed_can_add_isolated_historical_sales_without_staff_or_operational_records(self):
        from apps.orders.models import Order, Payment

        with tempfile.TemporaryDirectory() as media_root, override_settings(MEDIA_ROOT=media_root):
            output = StringIO()
            call_command(
                "seed_cr_demo",
                "--apply",
                "--products-only",
                "--include-sales",
                stdout=output,
            )
            initial_sales = list(DemoSale.objects.order_by("created_at"))
            self.assertEqual(len(initial_sales), 144)
            self.assertEqual(User.objects.count(), 0)
            self.assertEqual(Order.objects.count(), 0)
            self.assertEqual(Payment.objects.count(), 0)
            self.assertEqual(InventoryMovement.objects.count(), 0)
            self.assertLessEqual(initial_sales[0].created_at.date(), timezone.localdate() - timedelta(days=350))
            self.assertGreaterEqual(initial_sales[-1].created_at.date(), timezone.localdate() - timedelta(days=20))
            self.assertIn("no crean pedidos, pagos ni movimientos", output.getvalue())

            call_command(
                "seed_cr_demo",
                "--apply",
                "--products-only",
                "--include-sales",
                stdout=StringIO(),
            )
            self.assertEqual(DemoSale.objects.count(), 144)
