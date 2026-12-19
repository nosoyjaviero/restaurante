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

from .models import DailyProductStock, DemoSale, Ingredient, InventoryBatch, InventoryMovement, MenuCategory, MenuProduct, ProductDiscount, ProductIngredient, Supplier


User = get_user_model()


class ExpiryPromotionTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("expiry-manager", password="long-test-password")
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="restaurants", codename__in=["view_inventory", "view_menu", "manage_menu"],
        ))
        self.client.force_login(self.user)
        self.ingredient = Ingredient.objects.create(name="Queso", base_unit="g")
        self.product = MenuProduct.objects.create(category=MenuCategory.objects.create(name="Menú"), name="Tostada", price=Decimal("1000"))
        ProductIngredient.objects.create(product=self.product, ingredient=self.ingredient, quantity_per_item=10)
        self.batch = InventoryBatch.objects.create(
            ingredient=self.ingredient, initial_quantity=100, remaining_quantity=100,
            expires_on=timezone.localdate() + timedelta(days=2),
        )
        self.url = f"/api/menu/products/{self.product.pk}/expiry-promotion/"
        self.payload = {
            "batchId": self.batch.pk, "percentage": 25,
            "endsOn": (timezone.localdate() + timedelta(days=3)).isoformat(), "endsAt": "23:59",
        }

    def post_promotion(self, **changes):
        return self.client.post(self.url, data=json.dumps({**self.payload, **changes}), content_type="application/json")

    def test_create_immediate_promotion_and_show_price_in_both_catalogs(self):
        response = self.post_promotion()
        self.assertEqual(response.status_code, 201, response.content)
        product = response.json()["product"]
        self.assertEqual(product["price"], 750)
        self.assertEqual(product["discount"]["value"], 25)
        self.assertTrue(product["discount"]["currentlyActive"])
        self.assertEqual(product["discount"]["endsOn"], self.payload["endsOn"])
        self.assertEqual(product["recipe"][0]["ingredientId"], str(self.ingredient.pk))
        for url in ("/api/menu/", "/api/menu/?dashboard=1"):
            item = next(item for item in self.client.get(url).json()["products"] if item["id"] == str(self.product.pk))
            self.assertEqual(item["price"], 750)
            self.assertTrue(item["discount"]["currentlyActive"])

    def test_existing_even_paused_promotion_is_never_replaced(self):
        self.assertEqual(self.post_promotion().status_code, 201)
        ProductDiscount.objects.filter(product=self.product).update(active=False)
        response = self.post_promotion(percentage=50)
        self.assertEqual(response.status_code, 409)
        discount = ProductDiscount.objects.get(product=self.product)
        self.assertEqual(discount.value, Decimal("25"))
        self.assertFalse(discount.active)

    def test_invalid_or_unrelated_batches_cannot_create_promotion(self):
        for days, quantity in ((-1, 100), (8, 100), (2, 0)):
            self.batch.expires_on = timezone.localdate() + timedelta(days=days)
            self.batch.remaining_quantity = quantity
            self.batch.save()
            with self.subTest(days=days, quantity=quantity):
                self.assertEqual(self.post_promotion().status_code, 400)
        self.batch.remaining_quantity = 100
        self.batch.expires_on = timezone.localdate() + timedelta(days=7)
        self.batch.save()
        ProductIngredient.objects.filter(product=self.product).delete()
        self.assertEqual(self.post_promotion().status_code, 400)
        self.assertEqual(self.post_promotion(batchId=99999999).status_code, 404)
        self.assertFalse(ProductDiscount.objects.exists())

    def test_today_and_seven_days_are_eligible(self):
        for days in (0, 7):
            self.batch.expires_on = timezone.localdate() + timedelta(days=days)
            self.batch.save()
            with self.subTest(days=days):
                response = self.post_promotion()
                self.assertEqual(response.status_code, 201, response.content)
                ProductDiscount.objects.all().delete()

    def test_invalid_end_and_percentage_do_not_create_promotion(self):
        for changes in (
            {"percentage": 0}, {"percentage": 101}, {"percentage": "NaN"},
            {"endsOn": (timezone.localdate() - timedelta(days=1)).isoformat()},
            {"endsOn": timezone.localdate().isoformat(), "endsAt": "00:00"},
            {"endsOn": "incorrecto"}, {"endsAt": "incorrecto"},
        ):
            with self.subTest(changes=changes):
                self.assertEqual(self.post_promotion(**changes).status_code, 400)
        self.assertFalse(ProductDiscount.objects.exists())

    def test_unavailable_product_cannot_be_promoted(self):
        self.product.available = False
        self.product.save()
        self.assertEqual(self.post_promotion().status_code, 400)
        self.assertFalse(ProductDiscount.objects.exists())

    def test_requires_menu_management_and_inventory_read_permission(self):
        for permissions in (["view_inventory"], ["manage_menu"]):
            self.user.user_permissions.set(Permission.objects.filter(
                content_type__app_label="restaurants", codename__in=permissions,
            ))
            self.client.force_login(User.objects.get(pk=self.user.pk))
            self.assertEqual(self.post_promotion().status_code, 403)
        self.client.logout()
        self.assertEqual(self.post_promotion().status_code, 401)
        self.assertFalse(ProductDiscount.objects.exists())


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
        self.assertEqual(response.json(), {"ingredients": [], "movements": [], "supportsCompleteCreation": True})

    def test_create_ingredient_with_suppliers_and_initial_purchase(self):
        self.user.user_permissions.add(Permission.objects.get(content_type__app_label="restaurants", codename="view_purchasing"))
        self.client.force_login(User.objects.get(pk=self.user.pk))
        supplier = Supplier.objects.create(name="Mercado")
        expires_on = (timezone.localdate() + timedelta(days=5)).isoformat()
        response = self.client.post("/api/menu/inventory/", data=json.dumps({
            "name": "Queso", "baseUnit": "g", "lowStockThreshold": 100,
            "supplierIds": [str(supplier.pk)],
            "initialPurchase": {"quantity": 2, "unit": "kg", "totalCost": 1000, "expiresOn": expires_on, "note": "Entrega"},
        }), content_type="application/json")
        self.assertEqual(response.status_code, 201, response.content)
        ingredient = response.json()["ingredient"]
        self.assertEqual(ingredient["stock"], 2000)
        self.assertEqual(ingredient["averageUnitCost"], 0.5)
        self.assertEqual(ingredient["supplierIds"], [str(supplier.pk)])
        self.assertEqual(ingredient["batches"][0]["expiresOn"], expires_on)
        self.assertEqual(InventoryMovement.objects.get().note, "Entrega")
        self.assertEqual(InventoryBatch.objects.get().remaining_quantity, Decimal("2000"))

    def test_complete_creation_rolls_back_invalid_inputs_and_checks_supplier_permission(self):
        supplier = Supplier.objects.create(name="Mercado")
        base = {"name": "Leche", "baseUnit": "ml", "lowStockThreshold": 0}
        denied = self.client.post("/api/menu/inventory/", data=json.dumps({
            **base, "supplierIds": [str(supplier.pk)],
        }), content_type="application/json")
        self.assertEqual(denied.status_code, 403)
        self.user.user_permissions.add(Permission.objects.get(content_type__app_label="restaurants", codename="view_purchasing"))
        self.client.force_login(User.objects.get(pk=self.user.pk))
        for changes in (
            {"name": ""},
            {"supplierIds": ["999999"]},
            {"supplierIds": [str(supplier.pk), str(supplier.pk)]},
            {"initialPurchase": {"quantity": 2, "unit": "kg", "totalCost": 100}},
            {"initialPurchase": {"quantity": 2, "unit": "l", "totalCost": 100, "expiresOn": "incorrecto"}},
            {"initialPurchase": {"quantity": 0, "unit": "l", "totalCost": 100}},
        ):
            with self.subTest(changes=changes):
                response = self.client.post("/api/menu/inventory/", data=json.dumps({**base, **changes}), content_type="application/json")
                self.assertEqual(response.status_code, 400, response.content)
                self.assertFalse(Ingredient.objects.exists())
                self.assertFalse(InventoryMovement.objects.exists())
                self.assertFalse(InventoryBatch.objects.exists())

    def test_supplier_crud_and_multiple_ingredient_links(self):
        self.user.user_permissions.add(*Permission.objects.filter(
            content_type__app_label="restaurants", codename__in=["view_purchasing", "manage_purchasing"],
        ))
        supplier_ids = []
        for name in ("Central", "Mercado"):
            response = self.client.post("/api/menu/suppliers/", data=json.dumps({
                "name": name, "phone": "2222", "email": "ventas@example.com", "notes": "Entrega semanal",
            }), content_type="application/json")
            self.assertEqual(response.status_code, 201, response.content)
            supplier_ids.append(response.json()["supplier"]["id"])
        ingredient = Ingredient.objects.create(name="Tomate", base_unit=Ingredient.BaseUnit.GRAM)
        response = self.client.patch(f"/api/menu/inventory/{ingredient.pk}/", data=json.dumps({
            "supplierIds": supplier_ids,
        }), content_type="application/json")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertCountEqual(response.json()["ingredient"]["supplierIds"], supplier_ids)
        self.assertCountEqual(self.client.get("/api/menu/inventory/").json()["ingredients"][0]["supplierIds"], supplier_ids)

        updated = self.client.patch(f"/api/menu/suppliers/{supplier_ids[0]}/", data=json.dumps({
            "phone": "8888",
        }), content_type="application/json")
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(Supplier.objects.get(pk=supplier_ids[0]).phone, "8888")
        response = self.client.patch(f"/api/menu/inventory/{ingredient.pk}/", data=json.dumps({
            "supplierIds": [supplier_ids[1]],
        }), content_type="application/json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(list(ingredient.suppliers.values_list("pk", flat=True)), [int(supplier_ids[1])])

    def test_supplier_links_validate_and_respect_permissions(self):
        ingredient = Ingredient.objects.create(name="Cebolla", base_unit=Ingredient.BaseUnit.GRAM)
        supplier = Supplier.objects.create(name="Proveedor")
        ingredient.suppliers.add(supplier)
        url = f"/api/menu/inventory/{ingredient.pk}/"
        denied = self.client.patch(url, data=json.dumps({"supplierIds": []}), content_type="application/json")
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(self.client.get("/api/menu/suppliers/").status_code, 403)
        self.user.user_permissions.add(Permission.objects.get(content_type__app_label="restaurants", codename="view_purchasing"))
        self.user = User.objects.get(pk=self.user.pk)
        self.client.force_login(self.user)
        invalid = self.client.patch(url, data=json.dumps({"name": "No guardar", "supplierIds": ["999999"]}), content_type="application/json")
        self.assertEqual(invalid.status_code, 400)
        ingredient.refresh_from_db()
        self.assertEqual(ingredient.name, "Cebolla")
        self.assertEqual(list(ingredient.suppliers.values_list("pk", flat=True)), [supplier.pk])
        self.assertEqual(self.client.post("/api/menu/suppliers/", data=json.dumps({"name": "No permitido"}), content_type="application/json").status_code, 403)
        self.assertEqual(self.client.get("/api/menu/suppliers/").status_code, 200)

    def test_supplier_rejects_invalid_contact_data_and_duplicate_name(self):
        self.user.user_permissions.add(Permission.objects.get(content_type__app_label="restaurants", codename="manage_purchasing"))
        Supplier.objects.create(name="Mercado")
        for payload, expected in (({"name": "Otro", "email": "incorrecto"}, 400), ({"name": "Mercado"}, 409)):
            response = self.client.post("/api/menu/suppliers/", data=json.dumps(payload), content_type="application/json")
            self.assertEqual(response.status_code, expected, response.content)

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

    def test_purchase_lots_show_expiry_and_exclude_expired_stock(self):
        ingredient = Ingredient.objects.create(name="Leche", base_unit="ml", low_stock_threshold=Decimal("150"))
        today = timezone.localdate()
        for days in (-1, 3):
            response = self.client.post(
                f"/api/menu/inventory/{ingredient.pk}/purchases/",
                data=json.dumps({"quantity": 100, "unit": "ml", "totalCost": 50, "expiresOn": (today + timedelta(days=days)).isoformat()}),
                content_type="application/json",
            )
            self.assertEqual(response.status_code, 201, response.content)
        item = self.client.get("/api/menu/inventory/").json()["ingredients"][0]
        self.assertEqual((item["stock"], item["usableStock"], item["isLowStock"]), (200, 100, True))
        self.assertEqual(sorted(batch["daysUntilExpiry"] for batch in item["batches"]), [-1, 3])
        expired = InventoryBatch.objects.get(ingredient=ingredient, expires_on=today - timedelta(days=1))
        response = self.client.patch(
            f"/api/menu/inventory/batches/{expired.pk}/",
            data=json.dumps({"expiresOn": (today + timedelta(days=7)).isoformat()}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        item = self.client.get("/api/menu/inventory/").json()["ingredients"][0]
        self.assertEqual((item["usableStock"], item["isLowStock"]), (200, False))
        invalid = self.client.post(
            f"/api/menu/inventory/{ingredient.pk}/purchases/",
            data=json.dumps({"quantity": 1, "unit": "ml", "totalCost": 1, "expiresOn": "incorrecta"}),
            content_type="application/json",
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(InventoryBatch.objects.filter(ingredient=ingredient).count(), 2)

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

    def test_product_code_is_optional_unique_and_can_be_edited_or_cleared(self):
        category = MenuCategory.objects.create(name="Códigos")
        base = {"name": "Café", "categoryId": str(category.pk), "price": 1200}
        first = self.client.post("/api/menu/products/", data=json.dumps({**base, "code": " ab-12 "}), content_type="application/json")
        self.assertEqual(first.status_code, 201, first.content)
        first_id = first.json()["product"]["id"]
        self.assertEqual(first.json()["product"]["code"], "AB-12")
        self.assertEqual(MenuProduct.objects.get(pk=first_id).code, "AB-12")
        second = self.client.post("/api/menu/products/", data=json.dumps({**base, "name": "Té"}), content_type="application/json")
        third = self.client.post("/api/menu/products/", data=json.dumps({**base, "name": "Agua", "code": ""}), content_type="application/json")
        self.assertEqual((second.status_code, third.status_code), (201, 201))
        second_id = second.json()["product"]["id"]
        duplicate = self.client.patch(f"/api/menu/products/{second_id}/", data=json.dumps({"code": "ab-12"}), content_type="application/json")
        self.assertEqual(duplicate.status_code, 400)
        self.assertIn("código", duplicate.json()["error"])
        duplicate_create = self.client.post("/api/menu/products/", data=json.dumps({**base, "code": "Ab-12"}), content_type="application/json")
        self.assertEqual(duplicate_create.status_code, 400)
        unchanged = self.client.patch(f"/api/menu/products/{first_id}/", data=json.dumps({"code": "ab-12"}), content_type="application/json")
        self.assertEqual(unchanged.status_code, 200)
        for invalid in ("x" * 13, "ab\ncd", 12):
            response = self.client.patch(f"/api/menu/products/{second_id}/", data=json.dumps({"code": invalid}), content_type="application/json")
            self.assertEqual(response.status_code, 400)
        cleared = self.client.patch(f"/api/menu/products/{first_id}/", data=json.dumps({"code": ""}), content_type="application/json")
        self.assertEqual(cleared.status_code, 200)
        self.assertEqual(cleared.json()["product"]["code"], "")
        reused = self.client.post(f"/api/menu/products/{second_id}/", data={"code": " ab-12 "})
        self.assertEqual(reused.status_code, 200, reused.content)
        catalog = self.client.get("/api/menu/?dashboard=1").json()["products"]
        self.assertEqual(next(item for item in catalog if item["id"] == second_id)["code"], "AB-12")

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
