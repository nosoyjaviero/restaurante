import json
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase, override_settings
from django.utils import timezone

from apps.common.models import FinancialAuditEvent
from apps.menu.models import MenuCategory, MenuProduct
from apps.restaurants.models import BusinessProfile

from .views import _create_order, _item_action_qr, _order_amounts
from .models import Order, OrderItem, Payment, PaymentReceipt, TableAccess, TableSession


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
        response = self.client.patch(
            f"/api/orders/items/{self.kitchen_item.pk}/",
            data=json.dumps({"status": OrderItem.Status.COOKING}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 200)
        self.kitchen_item.refresh_from_db()
        self.assertEqual(self.kitchen_item.status, OrderItem.Status.COOKING)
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
        profile.save(update_fields=["cedula_juridica"])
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
                "details": {"amountReceived": 1230},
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
        self.assertEqual(receipt.snapshot["business"]["cedulaJuridica"], "3101123456")

        archive_response = self.client.get("/api/orders/receipts/")
        self.assertEqual(archive_response.status_code, 200)
        self.assertEqual(archive_response.json()["receipts"][0]["id"], receipt.pk)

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


class PaidTableSessionRolloverTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("session-cashier", password="long-test-password", is_staff=True)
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

    def test_partial_payment_keeps_the_current_sessions_open(self):
        response = self.pay(1000)

        self.assertEqual(response.status_code, 201, response.content)
        self.assertFalse(response.json()["sessionReset"])
        self.assertTrue(all(session.status == TableSession.Status.OPEN for session in self.old_sessions))
        self.assertEqual(
            TableSession.objects.filter(
                access__floor_id="main",
                access__table_id=5,
                status=TableSession.Status.OPEN,
            ).count(),
            2,
        )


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
