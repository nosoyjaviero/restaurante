import json
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase
from django.utils import timezone

from apps.orders.models import Order, Payment
from .models import Expense, ExpenseCategory, MovementKind


User = get_user_model()


class MovementKindTests(TestCase):
    def setUp(self):
        user = User.objects.create_user("manager", password="long-test-password", is_staff=True)
        permissions = Permission.objects.filter(
            content_type__app_label="restaurants",
            codename__in=("view_expenses", "manage_expenses"),
        )
        user.user_permissions.add(*permissions)
        self.client.force_login(user)
        self.expense_category = ExpenseCategory.objects.create(name="Insumos", kind=MovementKind.EXPENSE)
        self.cost_category = ExpenseCategory.objects.create(name="Insumos", kind=MovementKind.COST)
        Expense.objects.create(
            kind=MovementKind.EXPENSE,
            category=self.expense_category,
            description="Gasto de insumos",
            amount=Decimal("1000.00"),
        )
        Expense.objects.create(
            kind=MovementKind.COST,
            category=self.cost_category,
            description="Costo de producción",
            amount=Decimal("2500.00"),
        )

    def test_costs_and_expenses_are_returned_in_separate_ledgers(self):
        expense_response = self.client.get("/api/expenses/?kind=expense")
        cost_response = self.client.get("/api/expenses/?kind=cost")

        self.assertEqual(expense_response.status_code, 200)
        self.assertEqual(cost_response.status_code, 200)
        self.assertEqual([item["kind"] for item in expense_response.json()["expenses"]], ["expense"])
        self.assertEqual([item["description"] for item in cost_response.json()["expenses"]], ["Costo de producción"])
        self.assertEqual(cost_response.json()["categories"][0]["kind"], "cost")
        self.assertEqual(cost_response.json()["summary"]["total"], 2500)

    def test_category_names_can_be_reused_between_cost_and_expense_ledgers(self):
        response = self.client.post(
            "/api/expenses/categories/",
            data=json.dumps({"name": "Agua", "kind": "cost"}),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["category"]["kind"], "cost")
        repeated_name = self.client.post(
            "/api/expenses/categories/",
            data=json.dumps({"name": "Agua", "kind": "expense"}),
            content_type="application/json",
        )
        self.assertEqual(repeated_name.status_code, 201)

    def test_only_the_owner_can_edit_or_void_movements(self):
        expense = Expense.objects.get(kind=MovementKind.EXPENSE)
        edit = self.client.patch(
            f"/api/expenses/{expense.pk}/",
            data=json.dumps({"reason": "Corregir", "amount": "1250"}),
            content_type="application/json",
        )
        void = self.client.delete(
            f"/api/expenses/{expense.pk}/",
            data=json.dumps({"reason": "Duplicado"}),
            content_type="application/json",
        )

        self.assertEqual(edit.status_code, 403)
        self.assertEqual(void.status_code, 403)
        expense.refresh_from_db()
        self.assertEqual(expense.amount, Decimal("1000.00"))

    def test_cash_result_subtracts_recorded_costs_and_expenses(self):
        Payment.objects.create(
            floor_id="mostrador",
            table_id=0,
            amount=Decimal("3000.00"),
            method=Payment.Method.CASH,
        )
        today = timezone.localdate().isoformat()

        response = self.client.get(f"/api/expenses/financial-summary/?from={today}&to={today}")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "basis": "cash",
            "revenue": 3000,
            "costs": 2500,
            "expenses": 1000,
            "netResult": -500,
            "isLoss": True,
        })

    def test_cost_can_be_assigned_to_a_valid_order(self):
        order = Order.objects.create(
            floor_id="salon-principal",
            floor_name="Salón principal",
            table_id=3,
            table_name="Mesa 03",
            customer="Ana",
        )
        response = self.client.post(
            "/api/expenses/",
            data=json.dumps({
                "kind": "cost",
                "categoryId": self.cost_category.pk,
                "description": "Ingredientes de la orden",
                "amount": "850.00",
                "date": timezone.localdate().isoformat(),
                "orderId": str(order.pk),
            }),
            content_type="application/json",
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["expense"]["orderId"], str(order.pk))
        self.assertIn("Mesa 03 · Ana", response.json()["expense"]["orderLabel"])
        listing = self.client.get("/api/expenses/?kind=cost")
        self.assertEqual(listing.status_code, 200)
        self.assertEqual(listing.json()["expenses"][0]["orderId"], str(order.pk))
        self.assertIn(str(order.pk), [option["id"] for option in listing.json()["orders"]])

    def test_only_costs_can_be_assigned_to_non_voided_orders(self):
        order = Order.objects.create(
            floor_id="salon-principal",
            floor_name="Salón principal",
            table_id=3,
            table_name="Mesa 03",
            customer="Ana",
        )
        payload = {
            "kind": "expense",
            "categoryId": self.expense_category.pk,
            "description": "Gasto asociado inválido",
            "amount": "100.00",
            "date": timezone.localdate().isoformat(),
            "orderId": str(order.pk),
        }
        response = self.client.post("/api/expenses/", data=json.dumps(payload), content_type="application/json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("Solo se pueden asociar pedidos a un costo.", response.json()["error"])

        voided_order = Order.objects.create(
            floor_id="salon-principal",
            floor_name="Salón principal",
            table_id=4,
            table_name="Mesa 04",
            customer="Luis",
            is_voided=True,
        )
        payload["kind"] = "cost"
        payload["categoryId"] = self.cost_category.pk
        payload["orderId"] = str(voided_order.pk)
        response = self.client.post("/api/expenses/", data=json.dumps(payload), content_type="application/json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("Selecciona un pedido válido", response.json()["error"])
