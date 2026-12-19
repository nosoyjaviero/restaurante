import json
import uuid
from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase, override_settings
from django.utils import timezone

from apps.common.models import FinancialAuditEvent
from apps.menu.models import DailyProductStock, DemoSale, Ingredient, InventoryBatch, InventoryMovement, MenuCategory, MenuProduct, ProductIngredient, ProductReview, ProductView
from apps.restaurants.models import BusinessProfile
from apps.floorplan.models import FloorPlanConfiguration
from apps.expenses.models import Expense, ExpenseCategory, MovementKind

from .views import _create_order, _item_action_qr, _order_amounts
from .models import CashSession, GuestTablePresence, Order, OrderItem, Payment, PaymentReceipt, TableAccess, TableSession


User = get_user_model()


def grant(user, *codenames):
    permissions = Permission.objects.filter(
        content_type__app_label="restaurants",
        codename__in=codenames,
    )
    user.user_permissions.add(*permissions)


class KitchenWorkspaceTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("cook", password="long-test-password", is_staff=True)
        grant(self.user, "view_kitchen", "manage_kitchen")
        self.client.force_login(self.user)
        self.order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=1,
            table_name="Mesa 1",
            customer="Ana",
        )
        self.kitchen_item = OrderItem.objects.create(
            order=self.order,
            name="Sopa",
            quantity=1,
            unit_price=Decimal("2500.00"),
            fulfillment=OrderItem.Fulfillment.KITCHEN,
        )
        self.waiter_item = OrderItem.objects.create(
            order=self.order,
            name="Café",
            quantity=1,
            unit_price=Decimal("1200.00"),
            fulfillment=OrderItem.Fulfillment.WAITER,
            status=OrderItem.Status.WAITING_WAITER,
        )

    def test_kitchen_user_only_receives_kitchen_items_and_no_prices(self):
        response = self.client.get("/api/orders/")

        self.assertEqual(response.status_code, 200)
        self.assertNotIn("floorOrderCounts", response.json())
        order = response.json()["orders"][0]
        self.assertEqual([item["name"] for item in order["items"]], ["Sopa"])
        self.assertEqual(order["items"][0]["unitPrice"], 0)
        self.assertEqual(order["total"], 0)

    def test_kitchen_user_can_advance_kitchen_items_but_not_waiter_items(self):
        self.assertFalse(self.client.get("/api/orders/").json()["orders"][0]["items"][0]["recentPreparationChange"])
        response = self.client.patch(
            f"/api/orders/items/{self.kitchen_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.COOKING}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        self.kitchen_item.refresh_from_db()
        self.assertEqual(self.kitchen_item.status, OrderItem.Status.COOKING)
        changed_at = self.kitchen_item.preparation_changed_at
        self.assertIsNotNone(changed_at)
        self.assertTrue(self.client.get("/api/orders/").json()["orders"][0]["items"][0]["recentPreparationChange"])
        repeated = self.client.patch(
            f"/api/orders/items/{self.kitchen_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.COOKING}),
            content_type="application/json",
        )
        self.assertEqual(repeated.status_code, 200)
        self.kitchen_item.refresh_from_db()
        self.assertEqual(self.kitchen_item.preparation_changed_at, changed_at)
        self.kitchen_item.preparation_changed_at = timezone.now() - timedelta(seconds=21)
        self.kitchen_item.save(update_fields=["preparation_changed_at"])
        self.assertFalse(self.client.get("/api/orders/").json()["orders"][0]["items"][0]["recentPreparationChange"])
        waiter_response = self.client.patch(
            f"/api/orders/items/{self.waiter_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.COOKING}),
            content_type="application/json",
        )
        self.assertEqual(waiter_response.status_code, 400)

    def test_kitchen_qr_tokens_remain_stable_across_order_refreshes(self):
        prepare_token = _item_action_qr(self.kitchen_item, OrderItem.Status.COOKING)
        ready_token = _item_action_qr(self.kitchen_item, OrderItem.Status.READY)
        self.kitchen_item.refresh_from_db()

        self.assertEqual(self.kitchen_item.prepare_qr_token, prepare_token)
        self.assertEqual(self.kitchen_item.ready_qr_token, ready_token)
        self.assertEqual(_item_action_qr(self.kitchen_item, OrderItem.Status.COOKING), prepare_token)
        self.assertEqual(_item_action_qr(self.kitchen_item, OrderItem.Status.READY), ready_token)

    def test_signed_qr_advances_only_the_expected_kitchen_status(self):
        started = self.client.post(
            "/api/orders/items/scan/",
            data=json.dumps({"token": _item_action_qr(self.kitchen_item, OrderItem.Status.COOKING)}),
            content_type="application/json",
        )
        self.assertEqual(started.status_code, 200, started.content)
        self.kitchen_item.refresh_from_db()
        self.assertEqual(self.kitchen_item.status, OrderItem.Status.COOKING)
        self.assertTrue(self.client.get("/api/orders/").json()["orders"][0]["items"][0]["recentPreparationChange"])

        replayed = self.client.post(
            "/api/orders/items/scan/",
            data=json.dumps({"token": _item_action_qr(self.kitchen_item, OrderItem.Status.COOKING)}),
            content_type="application/json",
        )
        self.assertEqual(replayed.status_code, 409)

        ready = self.client.post(
            "/api/orders/items/scan/",
            data=json.dumps({"token": _item_action_qr(self.kitchen_item, OrderItem.Status.READY)}),
            content_type="application/json",
        )
        self.assertEqual(ready.status_code, 200, ready.content)
        self.kitchen_item.refresh_from_db()
        self.assertEqual(self.kitchen_item.status, OrderItem.Status.READY)
        self.assertEqual(self.kitchen_item.ready_source, OrderItem.ReadySource.KITCHEN)
        self.assertEqual(self.kitchen_item.ready_by, self.user)
        self.assertIsNotNone(self.kitchen_item.ready_at)
        self.assertIsNotNone(self.kitchen_item.preparation_changed_at)

    def test_waiter_can_mark_a_kitchen_item_ready_without_scanning_and_is_recorded(self):
        waiter = User.objects.create_user("waiter", password="long-test-password", is_staff=True)
        grant(waiter, "deliver_orders", "view_orders")
        self.client.force_login(waiter)

        cannot_start = self.client.patch(
            f"/api/orders/items/{self.kitchen_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.COOKING}),
            content_type="application/json",
        )
        self.assertEqual(cannot_start.status_code, 403)

        ready = self.client.patch(
            f"/api/orders/items/{self.kitchen_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.READY}),
            content_type="application/json",
        )
        self.assertEqual(ready.status_code, 200, ready.content)
        self.kitchen_item.refresh_from_db()
        self.assertEqual(self.kitchen_item.status, OrderItem.Status.READY)
        self.assertEqual(self.kitchen_item.ready_source, OrderItem.ReadySource.WAITER)
        self.assertEqual(self.kitchen_item.ready_by, waiter)
        self.assertIsNotNone(self.kitchen_item.ready_at)

        orders = self.client.get("/api/orders/").json()["orders"]
        serialized_item = next(item for order in orders for item in order["items"] if item["id"] == str(self.kitchen_item.pk))
        self.assertEqual(serialized_item["readySource"], OrderItem.ReadySource.WAITER)
        self.assertEqual(serialized_item["readyBy"], waiter.get_username())
        self.assertIsNotNone(serialized_item["readyAt"])


    def test_unapproved_order_is_hidden_from_kitchen_until_waiter_approves(self):
        pending_order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=2,
            table_name="Mesa 2",
            customer="Luis",
            is_approved=False,
        )
        OrderItem.objects.create(
            order=pending_order,
            name="Arroz",
            quantity=1,
            unit_price=Decimal("1800.00"),
            fulfillment=OrderItem.Fulfillment.KITCHEN,
            approval_status=OrderItem.ApprovalStatus.PENDING,
        )
        response = self.client.get("/api/orders/")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn(str(pending_order.pk), [order["id"] for order in response.json()["orders"]])

        grant(self.user, "manage_orders")
        approved = self.client.post(
            f"/api/orders/{pending_order.pk}/action/",
            data=json.dumps({"action": "approve"}),
            content_type="application/json",
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        response = self.client.get("/api/orders/")
        self.assertIn(str(pending_order.pk), [order["id"] for order in response.json()["orders"]])

    def test_waiter_can_void_unpaid_orders_with_audit_but_not_orders_with_payments(self):
        grant(self.user, "manage_orders")
        response = self.client.post(
            f"/api/orders/{self.order.pk}/action/",
            data=json.dumps({"action": "void", "reason": "Pedido duplicado"}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.order.refresh_from_db()
        self.assertTrue(self.order.is_voided)
        audit = FinancialAuditEvent.objects.get(
            entity_type=FinancialAuditEvent.EntityType.ORDER,
            entity_id=str(self.order.pk),
        )
        self.assertEqual(audit.action, FinancialAuditEvent.Action.VOIDED)
        self.assertEqual(audit.reason, "Pedido duplicado")

        paid_order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=2,
            table_name="Mesa 2",
            customer="Luis",
        )
        Payment.objects.create(
            floor_id="main",
            table_id=2,
            amount=Decimal("100.00"),
            method=Payment.Method.CASH,
            allocations=[{"orderId": str(paid_order.pk), "amount": "100.00"}],
        )
        blocked = self.client.post(
            f"/api/orders/{paid_order.pk}/action/",
            data=json.dumps({"action": "void", "reason": "Error"}),
            content_type="application/json",
        )
        self.assertEqual(blocked.status_code, 409)
        paid_order.refresh_from_db()
        self.assertFalse(paid_order.is_voided)

    @override_settings(LAN_GUEST_ONLY=True)
    def test_authenticated_kitchen_route_and_order_updates_are_available_over_lan(self):
        remote_address = "192.168.1.42"

        page_response = self.client.get("/kitchen", REMOTE_ADDR=remote_address)
        orders_response = self.client.get("/api/orders/", REMOTE_ADDR=remote_address)
        status_response = self.client.patch(
            f"/api/orders/items/{self.kitchen_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.COOKING}),
            content_type="application/json",
            REMOTE_ADDR=remote_address,
        )

        self.assertEqual(page_response.status_code, 200)
        self.assertEqual(orders_response.status_code, 200)
        self.assertEqual(status_response.status_code, 200)


class FloorOrderCountsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("floor-manager", password="long-test-password", is_staff=True)
        grant(self.user, "view_orders")
        self.client.force_login(self.user)
        access = TableAccess.objects.create(
            floor_id="main",
            table_id=7,
            seat_index=0,
            token="active-seat-token",
        )
        self.session = TableSession.objects.create(access=access)

    def make_order(self, table_id, seat_index, *, session=None, is_voided=False, status=OrderItem.Status.PENDING):
        order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=table_id,
            table_name=f"Mesa {table_id}",
            seat_index=seat_index,
            customer="Cliente",
            session=session,
            is_voided=is_voided,
        )
        if not is_voided:
            OrderItem.objects.create(
                order=order,
                name="Café",
                quantity=1,
                unit_price=Decimal("1200.00"),
                status=status,
            )
        return order

    def test_orders_endpoint_returns_active_floor_counts_by_seat(self):
        self.make_order(7, 0, session=self.session, status=OrderItem.Status.COOKING)
        self.make_order(7, 0, session=self.session, is_voided=True)
        self.make_order(7, 1, session=self.session, status=OrderItem.Status.DELIVERED)
        self.make_order(8, 0, status=OrderItem.Status.PENDING)

        response = self.client.get("/api/orders/")

        self.assertEqual(response.status_code, 200)
        counts = {
            (entry["tableId"], entry["seatIndex"]): entry
            for entry in response.json()["floorOrderCounts"]
        }
        self.assertEqual(counts[(7, 0)]["pending"], 1)
        self.assertEqual(counts[(7, 0)]["voided"], 1)
        self.assertEqual(counts[(7, 0)]["delivered"], 0)
        self.assertEqual(counts[(7, 1)]["delivered"], 1)
        self.assertEqual(counts[(8, 0)]["pending"], 1)

    def test_orders_endpoint_returns_independent_chair_counts(self):
        self.make_order(10, None, status=OrderItem.Status.READY)

        response = self.client.get("/api/orders/")

        self.assertEqual(response.status_code, 200)
        independent_chair = next(
            entry for entry in response.json()["floorOrderCounts"]
            if entry["tableId"] == 10 and entry["seatIndex"] is None
        )
        self.assertEqual(independent_chair["pending"], 1)
        self.assertEqual(independent_chair["voided"], 0)
        self.assertEqual(independent_chair["delivered"], 0)

    def test_orders_endpoint_hides_paid_orders_from_closed_sessions(self):
        open_order = self.make_order(7, 0, session=self.session)
        closed_access = TableAccess.objects.create(
            floor_id="main",
            table_id=8,
            seat_index=0,
            token="closed-seat-token",
        )
        closed_session = TableSession.objects.create(
            access=closed_access,
            status=TableSession.Status.CLOSED,
            closed_at=timezone.now(),
            closed_by=self.user,
        )
        closed_order = self.make_order(8, 0, session=closed_session)
        Payment.objects.create(
            floor_id="main",
            table_id=8,
            amount=Decimal("1200.00"),
            method=Payment.Method.CASH,
            allocations=[{"orderId": str(closed_order.pk), "amount": "1200.00"}],
        )
        untracked_order = self.make_order(9, 0)

        response = self.client.get("/api/orders/")

        self.assertEqual(response.status_code, 200)
        order_ids = {order["id"] for order in response.json()["orders"]}
        self.assertIn(str(open_order.pk), order_ids)
        self.assertIn(str(untracked_order.pk), order_ids)
        self.assertNotIn(str(closed_order.pk), order_ids)
        self.assertTrue(Order.objects.filter(pk=closed_order.pk).exists())
        grant(self.user, "view_payments")
        accounts_response = self.client.get("/api/orders/payments/")
        self.assertEqual(accounts_response.status_code, 200)
        active_accounts = {
            (account["floorId"], account["tableId"])
            for account in accounts_response.json()["tables"]
        }
        self.assertNotIn(("main", 8), active_accounts)


class ProductAnalyticsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("analytics-manager", password="long-test-password", is_staff=True)
        grant(self.user, "view_dashboard", "manage_floorplan")
        self.client.force_login(self.user)
        self.category = MenuCategory.objects.create(name="Platos principales")
        self.product = MenuProduct.objects.create(
            category=self.category,
            name="Casado",
            price=Decimal("2500.00"),
        )
        configuration = FloorPlanConfiguration.get_current()
        configuration.floors[0]["looseChairs"] = [
            {"id": 20, "x": 40, "y": 45, "angle": 0, "pairId": "pair-1", "qrEnabled": True},
            {"id": 21, "x": 50, "y": 45, "angle": 0, "pairId": "pair-1", "qrEnabled": True},
        ]
        configuration.save(update_fields=["floors"])
        self.access = TableAccess.objects.create(
            floor_id="salon-principal",
            table_id=20,
            token="independent-chair-guest-session-token-123",
        )
        self.session = TableSession.objects.create(access=self.access)
        self.client_id = uuid.uuid4()
        GuestTablePresence.objects.create(client_id=self.client_id, session=self.session)

    def test_independent_chair_accepts_qr_and_counts_views_once_per_session(self):
        body = {
            "qrToken": self.access.token,
            "productId": self.product.pk,
            "clientId": str(self.client_id),
            "customerName": "María",
            "action": "start",
        }
        response = self.client.post(
            "/api/orders/guest/product-view/",
            data=json.dumps(body),
            content_type="application/json",
        )
        duplicate = self.client.post(
            "/api/orders/guest/product-view/",
            data=json.dumps(body),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201, response.content)
        self.assertTrue(response.json()["recorded"])
        self.assertEqual(duplicate.status_code, 200)
        self.assertFalse(duplicate.json()["recorded"])
        self.assertEqual(ProductView.objects.count(), 1)

    def test_product_view_stop_records_elapsed_seconds(self):
        body = {
            "qrToken": self.access.token,
            "productId": self.product.pk,
            "clientId": str(self.client_id),
            "customerName": "María",
        }
        started = self.client.post(
            "/api/orders/guest/product-view/",
            data=json.dumps({**body, "action": "start"}),
            content_type="application/json",
        )
        self.assertEqual(started.status_code, 201, started.content)
        ProductView.objects.filter(client_id=self.client_id).update(
            started_at=timezone.now() - timedelta(seconds=70),
        )
        response = self.client.post(
            "/api/orders/guest/product-view/",
            data=json.dumps({**body, "action": "stop"}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["durationSeconds"], 60)
        view = ProductView.objects.get(client_id=self.client_id)
        self.assertIsNone(view.started_at)

    def test_disabled_independent_chair_qr_cannot_record_product_views(self):
        configuration = FloorPlanConfiguration.get_current()
        configuration.floors[0]["looseChairs"][0]["qrEnabled"] = False
        configuration.save(update_fields=["floors"])

        response = self.client.post(
            "/api/orders/guest/product-view/",
            data=json.dumps({
                "qrToken": self.access.token,
                "productId": self.product.pk,
                "clientId": str(self.client_id),
                "customerName": "María",
                "action": "start",
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertIn("desactivado", response.json()["error"])
        self.assertEqual(ProductView.objects.count(), 0)

    def test_analytics_returns_paid_product_sales_views_and_daily_income(self):
        order = Order.objects.create(
            floor_id="salon-principal",
            floor_name="Salón principal",
            table_id=20,
            table_name="Silla independiente 1",
            customer="María",
            session=self.session,
            client_id=self.client_id,
        )
        OrderItem.objects.create(
            order=order,
            product=self.product,
            name=self.product.name,
            quantity=2,
            unit_price=Decimal("2500.00"),
        )
        Payment.objects.create(
            floor_id=order.floor_id,
            table_id=order.table_id,
            amount=Decimal("5000.00"),
            method=Payment.Method.CASH,
            allocations=[{"orderId": str(order.pk), "amount": "5000.00"}],
        )
        ProductView.objects.create(
            product=self.product,
            session_key="anonymous-session-fingerprint",
            session=self.session,
            client_id=self.client_id,
            customer_name="María",
            duration_seconds=125,
        )
        ProductView.objects.create(
            product=self.product,
            session_key="unconverted-session-fingerprint",
            session=self.session,
            client_id=uuid.uuid4(),
            customer_name="Luis",
            duration_seconds=30,
        )
        today = timezone.localdate().isoformat()

        response = self.client.get(
            f"/api/orders/analytics/?startDate={today}&endDate={today}",
        )

        self.assertEqual(response.status_code, 200, response.content)
        payload = response.json()
        product = payload["products"]["mostSold"][0]
        self.assertEqual(product["name"], self.product.name)
        self.assertEqual(product["quantitySold"], 2)
        self.assertEqual(product["views"], 2)
        self.assertEqual(payload["products"]["totalSold"], 2)
        self.assertEqual(payload["products"]["totalViewSeconds"], 155)
        self.assertEqual(payload["products"]["convertedViews"], 1)
        visitor_statuses = {visitor["customerName"]: visitor["purchased"] for visitor in payload["products"]["visitors"]}
        self.assertEqual(visitor_statuses, {"María": True, "Luis": False})
        self.assertEqual(payload["income"]["total"], "5000.00")
        self.assertEqual(payload["income"]["paymentCount"], 1)
        self.assertEqual(payload["income"]["series"], [{"date": today, "amount": "5000.00"}])

    def test_paid_products_can_be_reviewed_after_the_table_session_closes(self):
        order = Order.objects.create(
            floor_id="salon-principal",
            floor_name="Salón principal",
            table_id=20,
            table_name="Silla independiente 1",
            customer="María",
            session=self.session,
            client_id=self.client_id,
        )
        OrderItem.objects.create(
            order=order,
            product=self.product,
            name=self.product.name,
            quantity=1,
            unit_price=Decimal("2500.00"),
        )
        Payment.objects.create(
            floor_id=order.floor_id,
            table_id=order.table_id,
            amount=Decimal("2500.00"),
            method=Payment.Method.CASH,
            allocations=[{"orderId": str(order.pk), "amount": "2500.00"}],
        )
        self.session.status = TableSession.Status.CLOSED
        self.session.closed_at = timezone.now()
        self.session.save(update_fields=["status", "closed_at"])
        query = f"?qrToken={self.access.token}&clientId={self.client_id}"

        eligible = self.client.get(f"/api/orders/guest/product-reviews/{query}")
        submitted = self.client.post(
            "/api/orders/guest/product-reviews/",
            data=json.dumps({
                "qrToken": self.access.token,
                "clientId": str(self.client_id),
                "productId": self.product.pk,
                "customerName": "María",
                "rating": 5,
                "comment": "Excelente.",
            }),
            content_type="application/json",
        )

        self.assertEqual(eligible.status_code, 200, eligible.content)
        self.assertEqual(eligible.json()["products"][0]["productId"], str(self.product.pk))
        self.assertEqual(submitted.status_code, 201, submitted.content)
        self.assertEqual(ProductReview.objects.get().rating, 5)
        public_reviews = self.client.get(f"/api/menu/products/{self.product.pk}/reviews/")
        self.assertEqual(public_reviews.status_code, 200, public_reviews.content)
        self.assertEqual(public_reviews.json()["averageRating"], 5)
        self.assertEqual(public_reviews.json()["reviews"][0]["comment"], "Excelente.")
        self.assertEqual(public_reviews.json()["reviews"][0]["displayName"], "")
        self.assertEqual(self.client.get(f"/api/orders/guest/product-reviews/{query}").json()["products"][0]["comment"], "Excelente.")

        updated = self.client.post(
            "/api/orders/guest/product-reviews/",
            data=json.dumps({
                "qrToken": self.access.token,
                "clientId": str(self.client_id),
                "productId": self.product.pk,
                "customerName": "María",
                "rating": 4,
                "comment": "Muy bueno.",
                "displayName": "Mari",
            }),
            content_type="application/json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["review"]["displayName"], "Mari")
        public_review = self.client.get(f"/api/menu/products/{self.product.pk}/reviews/").json()["reviews"][0]
        self.assertEqual((public_review["displayName"], public_review["comment"]), ("Mari", "Muy bueno."))
        eligible_review = self.client.get(f"/api/orders/guest/product-reviews/{query}").json()["products"][0]
        self.assertEqual((eligible_review["displayName"], eligible_review["rating"]), ("Mari", 4))

        invalid = self.client.post(
            "/api/orders/guest/product-reviews/",
            data=json.dumps({
                "qrToken": self.access.token,
                "clientId": str(self.client_id),
                "productId": self.product.pk,
                "customerName": "María",
                "rating": 5,
                "comment": "Bien",
                "displayName": "x" * 81,
            }),
            content_type="application/json",
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertEqual(ProductReview.objects.get().display_name, "Mari")

    def test_unpaid_product_cannot_be_reviewed(self):
        response = self.client.post(
            "/api/orders/guest/product-reviews/",
            data=json.dumps({
                "qrToken": self.access.token,
                "clientId": str(self.client_id),
                "productId": self.product.pk,
                "customerName": "María",
                "rating": 4,
                "comment": "Todavía no pagado.",
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 403)
        self.assertFalse(ProductReview.objects.exists())

    def test_demo_sales_are_excluded_by_default_and_only_join_analytics_when_requested(self):
        DemoSale.objects.create(
            seed_key="analytics-demo-sale",
            transaction_key="analytics-demo-transaction",
            product=self.product,
            product_name=self.product.name,
            category_name=self.category.name,
            quantity=3,
            unit_price=Decimal("2500.00"),
            created_at=timezone.now(),
        )
        today = timezone.localdate().isoformat()
        default_response = self.client.get(
            f"/api/orders/analytics/?startDate={today}&endDate={today}",
        )
        demo_response = self.client.get(
            f"/api/orders/analytics/?startDate={today}&endDate={today}&includeDemo=1",
        )

        self.assertEqual(default_response.status_code, 200)
        self.assertEqual(default_response.json()["products"]["totalSold"], 0)
        self.assertEqual(default_response.json()["income"]["total"], "0.00")
        self.assertFalse(default_response.json()["demoIncluded"])
        self.assertEqual(demo_response.status_code, 200)
        self.assertEqual(demo_response.json()["products"]["totalSold"], 3)
        self.assertEqual(demo_response.json()["income"]["total"], "7500.00")
        self.assertEqual(demo_response.json()["income"]["paymentCount"], 1)
        self.assertTrue(demo_response.json()["demoIncluded"])

    def test_analytics_requires_dashboard_permission_and_rejects_long_ranges(self):
        self.client.logout()
        self.assertEqual(self.client.get("/api/orders/analytics/?startDate=2025-01-01&endDate=2025-01-01").status_code, 401)
        self.client.force_login(self.user)
        too_long = self.client.get("/api/orders/analytics/?startDate=2024-01-01&endDate=2025-01-02")
        self.assertEqual(too_long.status_code, 400)


class OrderItemReviewTests(TestCase):
    def setUp(self):
        self.manager = User.objects.create_user("order-manager", password="long-test-password", is_staff=True)
        grant(self.manager, "view_orders", "manage_orders")
        self.client.force_login(self.manager)
        self.order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=3,
            table_name="Mesa 3",
            customer="Ana",
            is_approved=False,
        )
        self.approved_item = OrderItem.objects.create(
            order=self.order,
            name="Sopa",
            quantity=1,
            unit_price=Decimal("1500.00"),
            approval_status=OrderItem.ApprovalStatus.PENDING,
        )
        self.pending_item = OrderItem.objects.create(
            order=self.order,
            name="Café",
            quantity=1,
            unit_price=Decimal("1200.00"),
            approval_status=OrderItem.ApprovalStatus.PENDING,
        )

    def test_staff_can_approve_and_reject_products_individually(self):
        approved = self.client.post(
            f"/api/orders/{self.order.pk}/action/",
            data=json.dumps({"action": "approve_item", "itemId": str(self.approved_item.pk)}),
            content_type="application/json",
        )
        self.assertEqual(approved.status_code, 200, approved.content)
        self.assertEqual(approved.json()["approvalStatus"], OrderItem.ApprovalStatus.APPROVED)
        self.order.refresh_from_db()
        self.assertFalse(self.order.is_approved)

        cook = User.objects.create_user("item-cook", password="long-test-password", is_staff=True)
        grant(cook, "view_kitchen", "manage_kitchen")
        self.client.force_login(cook)
        kitchen = self.client.get("/api/orders/")
        self.assertEqual(kitchen.status_code, 200)
        kitchen_items = kitchen.json()["orders"][0]["items"]
        self.assertEqual([item["name"] for item in kitchen_items], ["Sopa"])
        scanned = self.client.post(
            "/api/orders/items/scan/",
            data=json.dumps({"token": kitchen_items[0]["prepareQrToken"]}),
            content_type="application/json",
        )
        self.assertEqual(scanned.status_code, 200, scanned.content)
        self.approved_item.refresh_from_db()
        self.assertEqual(self.approved_item.status, OrderItem.Status.COOKING)

        self.client.force_login(self.manager)
        rejected = self.client.post(
            f"/api/orders/{self.order.pk}/action/",
            data=json.dumps({
                "action": "reject_item",
                "itemId": str(self.pending_item.pk),
                "reason": "Producto agotado",
            }),
            content_type="application/json",
        )
        self.assertEqual(rejected.status_code, 200, rejected.content)
        self.assertEqual(rejected.json()["approvalStatus"], OrderItem.ApprovalStatus.REJECTED)
        self.order.refresh_from_db()
        self.assertTrue(self.order.is_approved)
        self.assertEqual(_order_amounts(self.order)["total"], Decimal("1500.00"))

        order_json = next(
            item for item in self.client.get("/api/orders/").json()["orders"]
            if item["id"] == str(self.order.pk)
        )
        self.assertEqual(order_json["balanceDue"], 1500)
        self.assertEqual(
            next(item for item in order_json["items"] if item["id"] == str(self.pending_item.pk))["approvalReason"],
            "Producto agotado",
        )
        audit = FinancialAuditEvent.objects.get(
            entity_type=FinancialAuditEvent.EntityType.ORDER,
            entity_id=str(self.order.pk),
            reason="Producto agotado",
        )
        self.assertEqual(audit.action, FinancialAuditEvent.Action.UPDATED)
        self.assertEqual(audit.reason, "Producto agotado")


class SavedReceiptTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("cashier", password="long-test-password", is_staff=True)
        CashSession.objects.create(opening_amount=0, opened_by=self.user)
        grant(self.user, "view_payments", "manage_payments", "manage_orders")
        self.client.force_login(self.user)
        order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=1,
            table_name="Mesa 1",
            customer="Ana",
            tax_rate=Decimal("13.00"),
            service_charge_rate=Decimal("10.00"),
        )
        profile = BusinessProfile.get_current()
        profile.cedula_juridica = "3101123456"
        profile.address = "San José"
        profile.usd_exchange_rate = Decimal("510.2500")
        profile.exchange_rate_source = "manual"
        profile.exchange_rate_updated_at = timezone.now()
        profile.receipt_footer = "Gracias por su visita"
        profile.save(update_fields=[
            "cedula_juridica",
            "address",
            "usd_exchange_rate",
            "exchange_rate_source",
            "exchange_rate_updated_at",
            "receipt_footer",
        ])
        OrderItem.objects.create(
            order=order,
            name="Plato",
            quantity=1,
            unit_price=Decimal("1000.00"),
        )

    def test_settled_payment_creates_archived_receipt_snapshot(self):
        response = self.client.post(
            "/api/orders/payments/",
            data=json.dumps({
                "floorId": "main",
                "tableId": 1,
                "customer": "",
                "method": "cash",
                "amount": 1230,
                "details": {"amountReceived": 1500},
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201, response.content)
        receipt_data = response.json()["receipt"]
        receipt = PaymentReceipt.objects.get()
        self.assertTrue(receipt.is_final)
        self.assertEqual(receipt_data["number"], receipt.number)
        self.assertEqual(receipt.snapshot["documentTitle"], "Comprobante de venta")
        self.assertEqual(receipt.snapshot["summary"]["total"], "1230.00")
        self.assertEqual(receipt.snapshot["payments"][0]["details"], {"amountReceived": "1500.00", "change": "270.00"})
        self.assertEqual(receipt.snapshot["business"]["cedulaJuridica"], "3101123456")
        self.assertEqual(receipt.snapshot["location"], {"floorName": "Salón", "tableName": "Mesa 1"})
        self.assertEqual(receipt.snapshot["exchangeRate"]["usdToCrc"], "510.2500")
        self.assertEqual(receipt.snapshot["exchangeRate"]["source"], "manual")
        self.assertIsNotNone(receipt.snapshot["exchangeRate"]["updatedAt"])
        self.assertEqual(receipt.snapshot["issuedAt"], receipt.payment.created_at.isoformat())
        self.assertEqual(receipt.snapshot["footer"], "Gracias por su visita")

        archive_response = self.client.get("/api/orders/receipts/")
        self.assertEqual(archive_response.status_code, 200)
        self.assertEqual(archive_response.json()["receipts"][0]["id"], receipt.pk)
        self.assertEqual(archive_response.json()["receipts"][0]["snapshot"], receipt_data["snapshot"])

    def test_cash_payment_requires_a_valid_recorded_amount(self):
        payload = {"floorId": "main", "tableId": 1, "customer": "", "method": "cash", "amount": 1230}
        for details in ({}, {"amountReceived": "1229"}, {"amountReceived": "1230.001"}, {"amountReceived": True}):
            with self.subTest(details=details):
                response = self.client.post("/api/orders/payments/", data=json.dumps({**payload, "details": details}), content_type="application/json")
                self.assertEqual(response.status_code, 400, response.content)
        self.assertFalse(Payment.objects.exists())

    def test_counter_sale_also_saves_a_receipt(self):
        category = MenuCategory.objects.create(name="Bebidas prueba")
        product = MenuProduct.objects.create(
            category=category,
            name="Agua",
            price=Decimal("800.00"),
        )

        response = self.client.post(
            "/api/orders/counter/",
            data=json.dumps({
                "customer": "Cliente",
                "items": [{"productId": product.pk, "quantity": 1}],
                "method": "cash",
                "details": {"amountReceived": 800},
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201, response.content)
        self.assertTrue(response.json()["receipt"]["isFinal"])
        self.assertEqual(PaymentReceipt.objects.count(), 1)

    def test_counter_sinpe_and_card_need_no_details_but_table_payments_still_do(self):
        category = MenuCategory.objects.create(name="Bebidas POS")
        product = MenuProduct.objects.create(category=category, name="Agua POS", price=Decimal("800.00"))
        for method in ("sinpe", "card"):
            with self.subTest(method=method):
                response = self.client.post("/api/orders/counter/", data=json.dumps({
                    "items": [{"productId": product.pk, "quantity": 1}],
                    "method": method,
                    "details": {},
                }), content_type="application/json")
                self.assertEqual(response.status_code, 201, response.content)
                self.assertEqual(response.json()["payment"]["details"], {})
                self.assertEqual(Payment.objects.get(pk=response.json()["payment"]["id"]).details, {})
                table_response = self.client.post("/api/orders/payments/", data=json.dumps({
                    "floorId": "main", "tableId": 1, "customer": "", "method": method,
                    "amount": 1230, "details": {},
                }), content_type="application/json")
                self.assertEqual(table_response.status_code, 400, table_response.content)


class CashRegisterWorkflowTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_superuser("cash-owner", password="long-test-password")
        self.client.force_login(self.user)
        category = MenuCategory.objects.create(name="Caja")
        self.product = MenuProduct.objects.create(category=category, name="Plato", price=Decimal("1000.00"))

    def post_json(self, path, payload):
        return self.client.post(path, data=json.dumps(payload), content_type="application/json")

    def cash(self, **payload):
        return self.post_json("/api/orders/cash-register/", payload)

    def order(self, **extra):
        return self.post_json("/api/orders/counter/", {
            "customer": "Ana",
            "items": [{"productId": self.product.pk, "quantity": 1}],
            **extra,
        })

    def test_deferred_order_delivery_payment_and_cash_close(self):
        blocked = self.order(method="cash", details={"amountReceived": 1000})
        self.assertEqual(blocked.status_code, 400)
        self.assertEqual(Order.objects.count(), 0)
        created = self.order(deferred=True)
        self.assertEqual(created.status_code, 201, created.content)
        self.assertIsNone(created.json()["payment"])
        order_id = created.json()["order"]["id"]
        self.assertEqual(len(self.client.get("/api/orders/counter/").json()["pendingOrders"]), 1)

        self.assertEqual(self.cash(action="open", openingAmount="500").status_code, 200)
        self.assertEqual(self.cash(action="close", countedCash="500").status_code, 409)
        early = self.post_json(f"/api/orders/counter/{order_id}/pay/", {"method": "cash", "details": {"amountReceived": 1000}})
        self.assertEqual(early.status_code, 409)
        item = OrderItem.objects.get(order_id=order_id)
        item.status = OrderItem.Status.READY
        item.save(update_fields=["status"])
        delivered = self.client.patch(f"/api/orders/items/{item.pk}/", data=json.dumps({"status": "delivered"}), content_type="application/json")
        self.assertEqual(delivered.status_code, 200)
        paid = self.post_json(f"/api/orders/counter/{order_id}/pay/", {"method": "cash", "details": {"amountReceived": 1500}})
        self.assertEqual(paid.status_code, 201, paid.content)
        self.assertEqual(self.client.get("/api/orders/counter/").json()["pendingOrders"], [])
        self.assertEqual(self.post_json(f"/api/orders/counter/{order_id}/pay/", {"method": "card", "details": {}}).status_code, 409)
        self.assertEqual(self.cash(action="withdraw", amount="200", reason="Compra menor").status_code, 200)
        closed = self.cash(action="close", countedCash="1250")
        self.assertEqual(closed.status_code, 200, closed.content)
        self.assertEqual(closed.json()["session"]["expectedCash"], 1300)
        self.assertEqual(closed.json()["session"]["difference"], -50)
        self.assertEqual(len(self.client.get("/api/orders/cash-register/").json()["history"]), 1)
        self.assertTrue(Payment.objects.get().cash_session_id)

    def test_cash_open_validation_and_noncash_totals(self):
        self.assertEqual(self.cash(action="open", openingAmount="-1").status_code, 400)
        self.assertEqual(self.cash(action="open", openingAmount="100.001").status_code, 400)
        self.assertEqual(self.cash(action="open", openingAmount="100").status_code, 200)
        self.assertEqual(self.cash(action="open", openingAmount="100").status_code, 409)
        self.assertEqual(self.cash(action="withdraw", amount="101", reason="Prueba").status_code, 400)
        self.assertEqual(self.cash(action="withdraw", amount="1", reason=" ").status_code, 400)
        self.assertEqual(self.order(method="card", details={}).status_code, 201)
        state = self.client.get("/api/orders/cash-register/").json()["current"]
        self.assertEqual(state["totals"]["card"], 1000)
        self.assertEqual(state["expectedCash"], 100)
        self.assertEqual(self.cash(action="close", countedCash="100").status_code, 200)

    def test_closure_snapshots_daily_expenses_and_paid_product_cost(self):
        ingredient = Ingredient.objects.create(name="Arroz", base_unit="g", average_unit_cost=Decimal("2"))
        ProductIngredient.objects.create(product=self.product, ingredient=ingredient, quantity_per_item=10)
        InventoryMovement.objects.create(ingredient=ingredient, kind="purchase", quantity_change=100, total_cost=200)
        category, _ = ExpenseCategory.objects.get_or_create(name="Servicios", kind=MovementKind.EXPENSE)
        expense = Expense.objects.create(category=category, kind=MovementKind.EXPENSE, description="Luz", amount=150, date=timezone.localdate())
        Expense.objects.create(category=category, kind=MovementKind.EXPENSE, description="Ayer", amount=300, date=timezone.localdate() - timedelta(days=1))
        Expense.objects.create(category=category, kind=MovementKind.EXPENSE, description="Anulado", amount=50, is_voided=True)
        self.assertEqual(self.cash(action="open", openingAmount="100").status_code, 200)
        self.assertEqual(self.order(method="card", details={}).status_code, 201)
        self.assertEqual(self.order(method="sinpe", details={}).status_code, 201)
        closed = self.cash(action="close", countedCash="100")
        self.assertEqual(closed.status_code, 200, closed.content)
        result = closed.json()["session"]
        self.assertEqual((result["totals"]["card"], result["totals"]["sinpe"]), (1000, 1000))
        self.assertEqual((result["expensesTotal"], result["productCostTotal"], result["expectedCash"]), (150, 40, 100))
        expense.amount = 999
        expense.save()
        history = self.client.get("/api/orders/cash-register/").json()["history"][0]
        self.assertEqual((history["expensesTotal"], history["productCostTotal"]), (150, 40))

    def test_close_rejects_a_different_cash_session(self):
        first = self.cash(action="open", openingAmount="100").json()["session"]["id"]
        self.assertEqual(self.cash(action="close", sessionId=str(first), countedCash="100").status_code, 200)
        second = self.cash(action="open", openingAmount="200").json()["session"]["id"]
        rejected = self.cash(action="close", sessionId=str(first), countedCash="100")
        self.assertEqual(rejected.status_code, 409)
        self.assertEqual(self.client.get("/api/orders/cash-register/").json()["current"]["id"], second)

    def test_cash_operations_require_permissions(self):
        self.client.logout()
        self.assertEqual(self.client.get("/api/orders/cash-register/").status_code, 401)
        self.assertEqual(self.cash(action="open", openingAmount="0").status_code, 401)
        user = User.objects.create_user("viewer", password="long-test-password")
        grant(user, "view_payments")
        self.client.force_login(user)
        self.assertEqual(self.client.get("/api/orders/cash-register/").status_code, 200)
        self.assertEqual(self.cash(action="open", openingAmount="0").status_code, 403)

    def test_cash_viewer_cannot_see_expenses_or_product_cost_without_permissions(self):
        self.cash(action="open", openingAmount="0")
        user = User.objects.create_user("cash-viewer", password="long-test-password")
        grant(user, "view_payments")
        self.client.force_login(user)
        current = self.client.get("/api/orders/cash-register/").json()["current"]
        self.assertIsNone(current["expensesTotal"])
        self.assertIsNone(current["productCostTotal"])

    def test_old_cash_closure_without_snapshot_does_not_invent_totals(self):
        CashSession.objects.create(opening_amount=0, opened_by=self.user, is_open=False, closed_at=timezone.now())
        history = self.client.get("/api/orders/cash-register/").json()["history"][0]
        self.assertIsNone(history["expensesTotal"])
        self.assertIsNone(history["productCostTotal"])

    def test_table_payments_require_an_open_cash_session(self):
        order = Order.objects.create(floor_id="main", floor_name="Salón", table_id=1, table_name="Mesa 1", customer="Ana")
        OrderItem.objects.create(order=order, name="Plato", quantity=1, unit_price=Decimal("1000.00"))
        payload = {"floorId": "main", "tableId": 1, "customer": "", "method": "cash", "amount": 1000, "details": {"amountReceived": 1000}}
        denied = self.post_json("/api/orders/payments/", payload)
        self.assertEqual(denied.status_code, 400)
        self.assertEqual(Payment.objects.count(), 0)
        self.assertEqual(self.cash(action="open", openingAmount="0").status_code, 200)
        accepted = self.post_json("/api/orders/payments/", payload)
        self.assertEqual(accepted.status_code, 201, accepted.content)
        self.assertEqual(Payment.objects.get().cash_session_id, CashSession.objects.get(is_open=True).pk)


class PaidOrderInventoryTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("inventory-cashier", password="long-test-password", is_staff=True)
        CashSession.objects.create(opening_amount=0, opened_by=self.user)
        grant(self.user, "view_payments", "manage_payments", "manage_orders")
        self.client.force_login(self.user)
        self.ingredient = Ingredient.objects.create(
            name="Harina",
            base_unit=Ingredient.BaseUnit.GRAM,
            average_unit_cost=Decimal("0.200000"),
        )
        InventoryMovement.objects.create(
            ingredient=self.ingredient,
            kind=InventoryMovement.Kind.PURCHASE,
            quantity_change=Decimal("500.000"),
            total_cost=Decimal("100.00"),
        )
        self.order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=2,
            table_name="Mesa 2",
            customer="Leo",
        )
        OrderItem.objects.create(
            order=self.order,
            name="Pan",
            quantity=2,
            unit_price=Decimal("1000.00"),
            inventory_recipe_snapshot=[{
                "ingredientId": str(self.ingredient.pk),
                "name": self.ingredient.name,
                "quantity": "100.000",
                "unit": "g",
                "unitCost": "0.200000",
            }],
        )

    def make_payment(self, amount):
        return self.client.post(
            "/api/orders/payments/",
            data=json.dumps({
                "floorId": "main",
                "tableId": 2,
                "customer": "",
                "method": "cash",
                "amount": amount,
                "details": {"amountReceived": amount},
            }),
            content_type="application/json",
        )

    def test_inventory_is_consumed_once_when_order_is_fully_paid(self):
        first_payment = self.make_payment(1000)
        self.assertEqual(first_payment.status_code, 201, first_payment.content)
        self.assertEqual(
            sum(InventoryMovement.objects.filter(
                ingredient=self.ingredient,
            ).values_list("quantity_change", flat=True)),
            Decimal("500.000"),
        )

        final_payment = self.make_payment(1000)
        self.assertEqual(final_payment.status_code, 201, final_payment.content)
        sale_movements = InventoryMovement.objects.filter(
            ingredient=self.ingredient,
            kind=InventoryMovement.Kind.SALE,
        )
        self.assertEqual(sale_movements.count(), 1)
        self.assertEqual(sale_movements.get().quantity_change, Decimal("-200.000"))

    def test_payment_is_rejected_if_fully_paid_order_exceeds_available_stock(self):
        InventoryMovement.objects.create(
            ingredient=self.ingredient,
            kind=InventoryMovement.Kind.SALE,
            quantity_change=Decimal("-450.000"),
            total_cost=Decimal("90.00"),
            note="Existencia inicial baja",
        )
        response = self.make_payment(2000)
        self.assertEqual(response.status_code, 400)
        self.assertIn("Inventario insuficiente", response.json()["error"])
        self.assertEqual(Payment.objects.count(), 0)
        self.assertFalse(InventoryMovement.objects.filter(kind=InventoryMovement.Kind.SALE, order_item_id__isnull=False).exists())

    def test_paid_order_consumes_earliest_usable_batch_and_never_expired(self):
        today = timezone.localdate()
        expired = InventoryBatch.objects.create(ingredient=self.ingredient, initial_quantity=100, remaining_quantity=100, expires_on=today - timedelta(days=1))
        early = InventoryBatch.objects.create(ingredient=self.ingredient, initial_quantity=150, remaining_quantity=150, expires_on=today)
        later = InventoryBatch.objects.create(ingredient=self.ingredient, initial_quantity=250, remaining_quantity=250, expires_on=today + timedelta(days=5))
        response = self.make_payment(2000)
        self.assertEqual(response.status_code, 201, response.content)
        for batch in (expired, early, later):
            batch.refresh_from_db()
        self.assertEqual((expired.remaining_quantity, early.remaining_quantity, later.remaining_quantity), (100, 0, 200))

    def test_paid_order_consumes_dated_batches_before_undated_and_untracked_stock(self):
        undated = InventoryBatch.objects.create(ingredient=self.ingredient, initial_quantity=150, remaining_quantity=150)
        dated = InventoryBatch.objects.create(ingredient=self.ingredient, initial_quantity=100, remaining_quantity=100, expires_on=timezone.localdate())
        response = self.make_payment(2000)
        self.assertEqual(response.status_code, 201, response.content)
        dated.refresh_from_db()
        undated.refresh_from_db()
        self.assertEqual(dated.remaining_quantity, 0)
        self.assertEqual(undated.remaining_quantity, 50)

    def test_expired_batches_cannot_be_used_and_payment_rolls_back(self):
        InventoryBatch.objects.create(ingredient=self.ingredient, initial_quantity=400, remaining_quantity=400, expires_on=timezone.localdate() - timedelta(days=1))
        response = self.make_payment(2000)
        self.assertEqual(response.status_code, 400)
        self.assertIn("vencidos", response.json()["error"])
        self.assertEqual(Payment.objects.count(), 0)
        self.assertFalse(InventoryMovement.objects.filter(kind=InventoryMovement.Kind.SALE).exists())
        category = MenuCategory.objects.create(name="Panadería")
        product = MenuProduct.objects.create(category=category, name="Pan", price=1000)
        ProductIngredient.objects.create(product=product, ingredient=self.ingredient, quantity_per_item=200)
        response = self.client.post(
            "/api/orders/counter/", data=json.dumps({"customer": "Ana", "items": [{"productId": product.pk, "quantity": 1}], "deferred": True}),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("sin vencer", response.json()["error"])

    def test_counter_sale_snapshots_and_consumes_product_recipe(self):
        category = MenuCategory.objects.create(name="Panadería")
        product = MenuProduct.objects.create(category=category, name="Galleta", price=Decimal("1000.00"))
        ProductIngredient.objects.create(
            product=product,
            ingredient=self.ingredient,
            quantity_per_item=Decimal("25.000"),
        )
        response = self.client.post(
            "/api/orders/counter/",
            data=json.dumps({
                "customer": "Mía",
                "items": [{"productId": product.pk, "quantity": 2}],
                "method": "cash",
                "details": {"amountReceived": 2000},
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        order_item = OrderItem.objects.get(order_id=response.json()["order"]["id"])
        self.assertEqual(order_item.inventory_recipe_snapshot[0]["ingredientId"], str(self.ingredient.pk))
        sale = InventoryMovement.objects.get(
            ingredient=self.ingredient,
            kind=InventoryMovement.Kind.SALE,
            order_item_id=str(order_item.pk),
        )
        self.assertEqual(sale.quantity_change, Decimal("-50.000"))


class PaidTableSessionRolloverTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("session-cashier", password="long-test-password", is_staff=True)
        CashSession.objects.create(opening_amount=0, opened_by=self.user)
        grant(self.user, "view_payments", "manage_payments")
        self.client.force_login(self.user)
        table_access = TableAccess.objects.create(
            floor_id="main",
            table_id=5,
            seat_index=None,
            token="table-five-token",
        )
        seat_access = TableAccess.objects.create(
            floor_id="main",
            table_id=5,
            seat_index=0,
            token="table-five-seat-token",
        )
        self.old_sessions = [
            TableSession.objects.create(access=table_access),
            TableSession.objects.create(access=seat_access),
        ]
        self.first_order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=5,
            table_name="Mesa 5",
            seat_index=None,
            customer="Ana",
            session=self.old_sessions[0],
        )
        self.second_order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=5,
            table_name="Mesa 5",
            seat_index=0,
            customer="Luis",
            session=self.old_sessions[1],
        )
        for order, name, price in (
            (self.first_order, "Plato", "1000.00"),
            (self.second_order, "Bebida", "2000.00"),
        ):
            OrderItem.objects.create(
                order=order,
                name=name,
                quantity=1,
                unit_price=Decimal(price),
                status=OrderItem.Status.DELIVERED,
            )

    def pay(self, amount):
        return self.client.post(
            "/api/orders/payments/",
            data=json.dumps({
                "floorId": "main",
                "tableId": 5,
                "customer": "",
                "method": Payment.Method.CASH,
                "amount": amount,
                "details": {"amountReceived": amount},
            }),
            content_type="application/json",
        )

    def test_full_table_payment_closes_old_sessions_and_opens_new_ones(self):
        response = self.pay(3000)

        self.assertEqual(response.status_code, 201, response.content)
        self.assertTrue(response.json()["sessionReset"])
        for session in self.old_sessions:
            session.refresh_from_db()
        self.assertTrue(all(session.status == TableSession.Status.CLOSED for session in self.old_sessions))
        open_sessions = TableSession.objects.filter(
            access__floor_id="main",
            access__table_id=5,
            status=TableSession.Status.OPEN,
        )
        self.assertEqual(open_sessions.count(), 2)
        self.assertTrue(
            all(session.pk not in {old.pk for old in self.old_sessions} for session in open_sessions)
        )

    def test_paid_and_delivered_session_closes_while_other_session_stays_open(self):
        response = self.pay(1000)

        self.assertEqual(response.status_code, 201, response.content)
        self.assertTrue(response.json()["sessionReset"])
        self.old_sessions[0].refresh_from_db()
        self.old_sessions[1].refresh_from_db()
        self.assertEqual(self.old_sessions[0].status, TableSession.Status.CLOSED)
        self.assertEqual(self.old_sessions[1].status, TableSession.Status.OPEN)
        self.assertEqual(
            TableSession.objects.filter(
                access__floor_id="main",
                access__table_id=5,
                status=TableSession.Status.OPEN,
            ).count(),
            2,
        )

    def test_paid_session_stays_open_until_its_order_is_delivered(self):
        self.first_order.items.update(status=OrderItem.Status.READY)
        response = self.pay(1000)
        self.assertEqual(response.status_code, 201, response.content)
        self.assertFalse(response.json()["sessionReset"])
        for session in self.old_sessions:
            session.refresh_from_db()
            self.assertEqual(session.status, TableSession.Status.OPEN)

    def test_settling_another_session_does_not_close_a_new_access_request(self):
        self.assertEqual(self.pay(1000).status_code, 201)
        new_session = TableSession.objects.get(access=self.old_sessions[0].access, status=TableSession.Status.OPEN)
        new_session.guest_name = "Ana"
        new_session.approval_status = TableSession.ApprovalStatus.PENDING
        new_session.save(update_fields=["guest_name", "approval_status"])

        self.assertEqual(self.pay(2000).status_code, 201)
        new_session.refresh_from_db()
        self.assertEqual(new_session.status, TableSession.Status.OPEN)
        self.assertEqual(new_session.approval_status, TableSession.ApprovalStatus.PENDING)


class OrderFulfillmentRoutingTests(TestCase):
    def test_orders_use_each_products_kitchen_or_direct_delivery_setting(self):
        category = MenuCategory.objects.create(name="Preparación")
        kitchen_product = MenuProduct.objects.create(
            category=category,
            name="Sopa",
            price=Decimal("2500.00"),
            fulfillment=MenuProduct.Fulfillment.KITCHEN,
        )
        waiter_product = MenuProduct.objects.create(
            category=category,
            name="Agua",
            price=Decimal("800.00"),
            fulfillment=MenuProduct.Fulfillment.WAITER,
        )

        order_data = _create_order(
            {
                "customer": "Cliente",
                "items": [
                    {"productId": kitchen_product.pk, "quantity": 1},
                    {"productId": waiter_product.pk, "quantity": 1},
                ],
            },
            order_type=Order.Type.COUNTER,
        )
        items = {item["name"]: item for item in order_data["items"]}

        self.assertEqual(items["Sopa"]["fulfillment"], "kitchen")
        self.assertEqual(items["Sopa"]["status"], "pending")
        self.assertEqual(items["Agua"]["fulfillment"], "waiter")
        self.assertEqual(items["Agua"]["status"], "waiting")


class OrderHistoryCorrectionTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_superuser(
            "owner",
            "owner@example.test",
            "long-test-password",
        )
        CashSession.objects.create(opening_amount=0, opened_by=self.owner)
        self.client.force_login(self.owner)
        self.order = Order.objects.create(
            floor_id="main",
            floor_name="Salón",
            table_id=1,
            table_name="Mesa 1",
            customer="Ana",
        )
        self.item = OrderItem.objects.create(
            order=self.order,
            name="Sopa",
            quantity=1,
            unit_price=Decimal("2500.00"),
        )

    def test_paid_and_delivered_order_leaves_active_list_but_remains_in_history(self):
        self.item.status = OrderItem.Status.READY
        self.item.save(update_fields=["status"])
        payment = self.client.post(
            "/api/orders/payments/",
            data=json.dumps({
                "floorId": "main",
                "tableId": 1,
                "customer": "",
                "method": "cash",
                "amount": 2500,
                "details": {"amountReceived": 2500},
            }),
            content_type="application/json",
        )
        self.assertEqual(payment.status_code, 201, payment.content)
        recorded_payment = Payment.objects.get(pk=payment.json()["payment"]["id"])
        self.assertEqual(recorded_payment.recorded_by, self.owner)
        self.assertTrue(any(
            order["id"] == str(self.order.pk)
            for order in self.client.get("/api/orders/").json()["orders"]
        ))

        delivered = self.client.patch(
            f"/api/orders/items/{self.item.pk}/",
            data=json.dumps({"status": OrderItem.Status.DELIVERED}),
            content_type="application/json",
        )
        self.assertEqual(delivered.status_code, 200, delivered.content)
        self.item.refresh_from_db()
        self.assertEqual(self.item.delivered_by, self.owner)
        self.assertIsNotNone(self.item.delivered_at)
        active = self.client.get("/api/orders/").json()
        self.assertFalse(any(order["id"] == str(self.order.pk) for order in active["orders"]))

        selected_day = timezone.localdate().isoformat()
        history = self.client.get(f"/api/orders/history/?date={selected_day}")
        self.assertEqual(history.status_code, 200)
        historical_order = next(
            order for order in history.json()["orders"] if order["id"] == str(self.order.pk)
        )
        self.assertEqual(historical_order["lifecycle"]["payments"][0]["recordedBy"], self.owner.get_username())
        self.assertEqual(historical_order["items"][0]["deliveredBy"], self.owner.get_username())

    def test_paid_delivered_qr_order_is_hidden_and_history_keeps_qr_approval(self):
        access = TableAccess.objects.create(
            floor_id="main",
            table_id=1,
            token="table-history-token",
        )
        session = TableSession.objects.create(
            access=access,
            guest_name="Ana",
            approval_status=TableSession.ApprovalStatus.APPROVED,
            approval_reviewed_at=timezone.now(),
            approval_reviewed_by=self.owner,
        )
        self.order.session = session
        self.order.approved_at = timezone.now()
        self.order.approved_by = self.owner
        self.order.save(update_fields=["session", "approved_at", "approved_by"])
        self.item.status = OrderItem.Status.READY
        self.item.ready_at = timezone.now()
        self.item.ready_by = self.owner
        self.item.save(update_fields=["status", "ready_at", "ready_by"])

        payment = self.client.post(
            "/api/orders/payments/",
            data=json.dumps({
                "floorId": "main",
                "tableId": 1,
                "customer": "",
                "method": "cash",
                "amount": 2500,
                "details": {"amountReceived": 2500},
            }),
            content_type="application/json",
        )
        self.assertEqual(payment.status_code, 201, payment.content)
        session.refresh_from_db()
        self.assertEqual(session.status, TableSession.Status.OPEN)
        self.assertTrue(any(
            order["id"] == str(self.order.pk)
            for order in self.client.get("/api/orders/").json()["orders"]
        ))
        delivered = self.client.patch(
            f"/api/orders/items/{self.item.pk}/",
            data=json.dumps({"status": OrderItem.Status.DELIVERED}),
            content_type="application/json",
        )
        self.assertEqual(delivered.status_code, 200, delivered.content)

        active = self.client.get("/api/orders/").json()
        self.assertFalse(any(order["id"] == str(self.order.pk) for order in active["orders"]))
        history = self.client.get(f"/api/orders/history/?date={timezone.localdate().isoformat()}")
        self.assertEqual(history.status_code, 200)
        historical_order = next(
            order for order in history.json()["orders"] if order["id"] == str(self.order.pk)
        )
        self.assertEqual(historical_order["lifecycle"]["qrRequest"]["customerName"], "Ana")
        self.assertEqual(historical_order["lifecycle"]["qrRequest"]["approvedBy"], self.owner.get_username())
        self.assertEqual(historical_order["lifecycle"]["qrRequest"]["closedBy"], self.owner.get_username())
        self.assertEqual(historical_order["lifecycle"]["orderApprovedBy"], self.owner.get_username())

    def test_owner_can_search_edit_and_soft_void_unpaid_orders_with_audit(self):
        selected_day = timezone.localdate().isoformat()
        history = self.client.get(f"/api/orders/history/?date={selected_day}&search=Sopa")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(len(history.json()["orders"]), 1)

        updated = self.client.patch(
            f"/api/orders/history/{self.order.pk}/",
            data=json.dumps({
                "reason": "Corregir cantidad y nombre",
                "customer": "Ana María",
                "items": [{
                    "id": str(self.item.pk),
                    "name": "Sopa del día",
                    "quantity": 2,
                    "unitPrice": "2750.00",
                }],
            }),
            content_type="application/json",
        )
        self.assertEqual(updated.status_code, 200, updated.content)
        self.assertEqual(updated.json()["order"]["customer"], "Ana María")
        self.assertEqual(updated.json()["order"]["total"], 5500)

        voided = self.client.delete(
            f"/api/orders/history/{self.order.pk}/",
            data=json.dumps({"reason": "Pedido duplicado"}),
            content_type="application/json",
        )
        self.assertEqual(voided.status_code, 200)
        self.order.refresh_from_db()
        self.assertTrue(self.order.is_voided)
        self.assertEqual(self.client.get("/api/orders/").json()["orders"], [])
        self.assertCountEqual(
            list(FinancialAuditEvent.objects.filter(entity_type="order").values_list("action", flat=True)),
            ["updated", "voided"],
        )

    def test_non_owner_and_paid_order_corrections_are_rejected(self):
        staff = User.objects.create_user("manager", password="long-test-password", is_staff=True)
        grant(staff, "manage_orders")
        self.client.force_login(staff)
        forbidden = self.client.patch(
            f"/api/orders/history/{self.order.pk}/",
            data=json.dumps({"reason": "Corrección", "customer": "Luis"}),
            content_type="application/json",
        )
        self.assertEqual(forbidden.status_code, 403)

        self.client.force_login(self.owner)
        Payment.objects.create(
            floor_id=self.order.floor_id,
            table_id=self.order.table_id,
            amount=Decimal("2500.00"),
            method=Payment.Method.CASH,
            allocations=[{"orderId": str(self.order.pk), "amount": "2500.00"}],
        )
        paid_edit = self.client.patch(
            f"/api/orders/history/{self.order.pk}/",
            data=json.dumps({"reason": "Corregir", "customer": "Luis"}),
            content_type="application/json",
        )
        self.assertEqual(paid_edit.status_code, 409)
        self.order.refresh_from_db()
        self.assertEqual(self.order.customer, "Ana")
        self.assertEqual(FinancialAuditEvent.objects.filter(entity_type="order").count(), 0)

    def test_invalid_item_correction_does_not_partially_update_the_order(self):
        response = self.client.patch(
            f"/api/orders/history/{self.order.pk}/",
            data=json.dumps({
                "reason": "Corrección inválida",
                "customer": "Luis",
                "items": [{
                    "id": "999999",
                    "name": "Producto ajeno",
                    "quantity": 1,
                    "unitPrice": "900.00",
                }],
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 400)
        self.order.refresh_from_db()
        self.assertEqual(self.order.customer, "Ana")
        self.assertEqual(FinancialAuditEvent.objects.filter(entity_type="order").count(), 0)


class DailyProductLimitTests(TestCase):
    def setUp(self):
        self.category = MenuCategory.objects.create(name="Límite diario")
        self.product = MenuProduct.objects.create(
            category=self.category,
            name="Hamburguesa",
            price=Decimal("3500.00"),
            daily_limit=2,
        )

    def create_counter_order(self, quantity, *, approved=True):
        return _create_order(
            {
                "customer": "Cliente",
                "items": [{"productId": self.product.pk, "quantity": quantity}],
            },
            order_type=Order.Type.COUNTER,
            approved=approved,
        )

    def test_orders_reserve_daily_quantity_and_reject_orders_that_exceed_the_limit(self):
        order = self.create_counter_order(1)
        stock = DailyProductStock.objects.get(
            product=self.product,
            business_date=timezone.localdate(),
        )
        self.assertEqual(stock.reserved_quantity, 1)

        self.create_counter_order(1)
        stock.refresh_from_db()
        self.assertEqual(stock.reserved_quantity, 2)

        with self.assertRaisesRegex(ValueError, "Quedan 0"):
            self.create_counter_order(1)
        stock.refresh_from_db()
        self.assertEqual(stock.reserved_quantity, 2)
        self.assertEqual(OrderItem.objects.filter(order_id=order["id"]).count(), 1)

    def test_voiding_or_rejecting_an_order_returns_reserved_quantity(self):
        owner = User.objects.create_superuser("daily-owner", "daily@example.test", "long-test-password")
        grant(owner, "manage_orders")
        self.client.force_login(owner)

        order = self.create_counter_order(2)
        voided = self.client.post(
            f"/api/orders/{order['id']}/action/",
            data=json.dumps({"action": "void", "reason": "Producto no disponible"}),
            content_type="application/json",
        )
        self.assertEqual(voided.status_code, 200, voided.content)
        stock = DailyProductStock.objects.get(
            product=self.product,
            business_date=timezone.localdate(),
        )
        self.assertEqual(stock.reserved_quantity, 0)

        pending_order = self.create_counter_order(1, approved=False)
        item = OrderItem.objects.get(order_id=pending_order["id"])
        rejected = self.client.post(
            f"/api/orders/{pending_order['id']}/action/",
            data=json.dumps({
                "action": "reject_item",
                "itemId": item.pk,
                "reason": "Se agotó",
            }),
            content_type="application/json",
        )
        self.assertEqual(rejected.status_code, 200, rejected.content)
        item.refresh_from_db()
        stock.refresh_from_db()
        self.assertEqual(item.approval_status, OrderItem.ApprovalStatus.REJECTED)
        self.assertEqual(stock.reserved_quantity, 0)

    def test_owner_cannot_edit_an_order_past_the_daily_limit(self):
        owner = User.objects.create_superuser("daily-editor", "editor@example.test", "long-test-password")
        self.client.force_login(owner)
        order = self.create_counter_order(1)
        item = OrderItem.objects.get(order_id=order["id"])

        response = self.client.patch(
            f"/api/orders/history/{order['id']}/",
            data=json.dumps({
                "reason": "Ajustar cantidad",
                "items": [{
                    "id": str(item.pk),
                    "name": item.name,
                    "quantity": 3,
                    "unitPrice": str(item.unit_price),
                }],
            }),
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 400)
        item.refresh_from_db()
        self.assertEqual(item.quantity, 1)
        self.assertEqual(
            DailyProductStock.objects.get(
                product=self.product,
                business_date=timezone.localdate(),
            ).reserved_quantity,
            1,
        )
