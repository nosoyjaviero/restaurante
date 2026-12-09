from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models
from django.utils import timezone


class MovementKind(models.TextChoices):
    EXPENSE = "expense", "Gasto"
    COST = "cost", "Costo"


class ExpenseCategory(models.Model):
    name = models.CharField(max_length=80)
    kind = models.CharField(max_length=8, choices=MovementKind.choices, default=MovementKind.EXPENSE)

    class Meta:
        ordering = ["name"]
        verbose_name = "categoría de gasto"
        verbose_name_plural = "categorías de gastos"
        constraints = [
            models.UniqueConstraint(fields=["name", "kind"], name="expenses_category_name_kind_unique"),
        ]

    def __str__(self):
        return self.name


class Expense(models.Model):
    kind = models.CharField(max_length=8, choices=MovementKind.choices, default=MovementKind.EXPENSE)
    order = models.ForeignKey(
        "orders.Order",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="financial_movements",
    )

    class PaymentMethod(models.TextChoices):
        CASH = "cash", "Efectivo"
        CARD = "card", "Tarjeta"
        TRANSFER = "transfer", "Transferencia"
        OTHER = "other", "Otro"

    category = models.ForeignKey(ExpenseCategory, on_delete=models.PROTECT, related_name="expenses")
    description = models.CharField(max_length=200)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0.01)])
    date = models.DateField(default=timezone.localdate, db_index=True)
    vendor = models.CharField(max_length=120, blank=True)
    payment_method = models.CharField(max_length=10, choices=PaymentMethod.choices, default=PaymentMethod.OTHER)
    reference = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    is_voided = models.BooleanField(default=False)
    voided_at = models.DateTimeField(null=True, blank=True)
    voided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="voided_restaurant_expenses",
    )
    void_reason = models.CharField(max_length=240, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="restaurant_expenses",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-created_at"]
        verbose_name = "gasto"
        verbose_name_plural = "gastos"

    def __str__(self):
        return f"{self.description} · {self.amount}"
