import uuid
from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q


class TableAccess(models.Model):
    floor_id = models.CharField(max_length=64)
    table_id = models.PositiveIntegerField()
    seat_index = models.PositiveSmallIntegerField(null=True, blank=True)
    token = models.CharField(max_length=64, unique=True)
    enabled = models.BooleanField(default=True)
    accepting_guests = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_scanned_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["floor_id", "table_id"], condition=Q(seat_index__isnull=True), name="orders_unique_table_qr_access"),
            models.UniqueConstraint(fields=["floor_id", "table_id", "seat_index"], condition=Q(seat_index__isnull=False), name="orders_unique_seat_qr_access"),
        ]


class TableSession(models.Model):
    class Status(models.TextChoices):
        OPEN = "open", "Abierta"
        CLOSED = "closed", "Cerrada"

    class ApprovalStatus(models.TextChoices):
        PENDING = "pending", "Pendiente"
        APPROVED = "approved", "Aprobada"
        REJECTED = "rejected", "Rechazada"

    access = models.ForeignKey(TableAccess, on_delete=models.PROTECT, related_name="sessions")
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.OPEN)
    approval_status = models.CharField(
        max_length=8,
        choices=ApprovalStatus.choices,
        default=ApprovalStatus.APPROVED,
    )
    guest_name = models.CharField(max_length=80, blank=True)
    approval_reviewed_at = models.DateTimeField(null=True, blank=True)
    approval_reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_table_access_requests",
    )
    opened_at = models.DateTimeField(auto_now_add=True)
    last_activity_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="closed_table_sessions",
    )

    class Meta:
        ordering = ["-opened_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["access"],
                condition=Q(status="open"),
                name="orders_one_open_session_per_access",
            ),
        ]


class GuestTablePresence(models.Model):
    client_id = models.UUIDField(unique=True)
    session = models.ForeignKey(TableSession, on_delete=models.PROTECT, related_name="guest_clients")
    cancelled = models.BooleanField(default=False)
    customer_name = models.CharField(max_length=80, blank=True)
    updated_at = models.DateTimeField(auto_now=True)


class WaiterCall(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pendiente"
        ATTENDED = "attended", "Atendida"
        EXPIRED = "expired", "Expirada"

    session = models.ForeignKey(TableSession, on_delete=models.PROTECT, related_name="waiter_calls")
    floor_name = models.CharField(max_length=100)
    table_name = models.CharField(max_length=100)
    seat_index = models.PositiveSmallIntegerField(null=True, blank=True)
    caller_name = models.CharField(max_length=80)
    status = models.CharField(max_length=9, choices=Status.choices, default=Status.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)
    attended_at = models.DateTimeField(null=True, blank=True)
    attended_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="attended_waiter_calls",
    )

    class Meta:
        ordering = ["created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["session"],
                condition=Q(status="pending"),
                name="orders_one_pending_waiter_call_per_session",
            ),
        ]
        indexes = [models.Index(fields=["status", "created_at"])]


class Order(models.Model):
    class Type(models.TextChoices):
        TABLE = "table", "Mesa"
        COUNTER = "counter", "Mostrador"

    floor_id = models.CharField(max_length=64)
    floor_name = models.CharField(max_length=100)
    table_id = models.PositiveIntegerField()
    table_name = models.CharField(max_length=100)
    order_type = models.CharField(max_length=8, choices=Type.choices, default=Type.TABLE)
    seat_index = models.PositiveSmallIntegerField(null=True, blank=True)
    customer = models.CharField(max_length=80)
    client_id = models.UUIDField(null=True, blank=True, db_index=True)
    tax_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("0.00"),
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    service_charge_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("0.00"),
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    session = models.ForeignKey(
        TableSession,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="orders",
    )
    is_approved = models.BooleanField(default=True)
    approved_at = models.DateTimeField(null=True, blank=True)
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="approved_restaurant_orders",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    is_voided = models.BooleanField(default=False)
    voided_at = models.DateTimeField(null=True, blank=True)
    voided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="voided_orders",
    )
    void_reason = models.CharField(max_length=240, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["floor_id", "table_id", "created_at"]),
        ]

    def __str__(self):
        return f"{self.table_name} · {self.customer}"


class OrderItem(models.Model):
    class Fulfillment(models.TextChoices):
        KITCHEN = "kitchen", "Cocina"
        WAITER = "waiter", "Mesero"

    class ReadySource(models.TextChoices):
        KITCHEN = "kitchen", "Cocina"
        WAITER = "waiter", "Mesero"

    class Status(models.TextChoices):
        PENDING = "pending", "Por preparar"
        COOKING = "cooking", "Preparando"
        READY = "ready", "Listo"
        WAITING_WAITER = "waiting", "Por entregar"
        DELIVERED = "delivered", "Entregado"

    class ApprovalStatus(models.TextChoices):
        PENDING = "pending", "Pendiente"
        APPROVED = "approved", "Aprobado"
        REJECTED = "rejected", "Rechazado"

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name="items")
    product = models.ForeignKey("menu.MenuProduct", on_delete=models.SET_NULL, null=True, blank=True)
    daily_stock_date = models.DateField(null=True, blank=True)
    daily_stock_quantity = models.PositiveIntegerField(default=0)
    daily_stock_reserved = models.BooleanField(default=False)
    name = models.CharField(max_length=120)
    quantity = models.PositiveSmallIntegerField(validators=[MinValueValidator(1)])
    unit_price = models.DecimalField(max_digits=10, decimal_places=2)
    original_unit_price = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    discount_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    inventory_recipe_snapshot = models.JSONField(default=list, blank=True)
    fulfillment = models.CharField(max_length=8, choices=Fulfillment.choices, default=Fulfillment.KITCHEN)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING)
    approval_status = models.CharField(
        max_length=8,
        choices=ApprovalStatus.choices,
        default=ApprovalStatus.APPROVED,
    )
    approval_reason = models.CharField(max_length=240, blank=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_restaurant_order_items",
    )
    ready_source = models.CharField(max_length=8, choices=ReadySource.choices, blank=True)
    ready_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ready_restaurant_order_items",
    )
    ready_at = models.DateTimeField(null=True, blank=True)
    preparation_changed_at = models.DateTimeField(null=True, blank=True)
    delivered_at = models.DateTimeField(null=True, blank=True)
    delivered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="delivered_restaurant_order_items",
    )
    prepare_qr_token = models.CharField(max_length=255, blank=True)
    ready_qr_token = models.CharField(max_length=255, blank=True)

    def __str__(self):
        return f"{self.quantity}× {self.name}"


class CashRegister(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)

    class Meta:
        constraints = [models.CheckConstraint(condition=Q(id=1), name="orders_single_cash_register")]


class CashSession(models.Model):
    is_open = models.BooleanField(default=True)
    opening_amount = models.DecimalField(max_digits=12, decimal_places=2)
    opened_at = models.DateTimeField(auto_now_add=True)
    opened_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="opened_cash_sessions")
    closed_at = models.DateTimeField(null=True, blank=True)
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, blank=True, related_name="closed_cash_sessions")
    counted_cash = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    expected_cash = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    expenses_total = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    product_cost_total = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)

    class Meta:
        ordering = ["-opened_at"]
        constraints = [models.UniqueConstraint(fields=["is_open"], condition=Q(is_open=True), name="orders_one_open_cash_session")]


class CashWithdrawal(models.Model):
    session = models.ForeignKey(CashSession, on_delete=models.PROTECT, related_name="withdrawals")
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reason = models.CharField(max_length=200)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="cash_withdrawals")


class Payment(models.Model):
    class Method(models.TextChoices):
        CASH = "cash", "Efectivo"
        SINPE = "sinpe", "SINPE Móvil"
        CARD = "card", "Tarjeta"
        OTHER = "other", "Otro"

    floor_id = models.CharField(max_length=64)
    table_id = models.PositiveIntegerField()
    amount = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0.01)])
    method = models.CharField(max_length=8, choices=Method.choices)
    customer = models.CharField(max_length=80, blank=True)
    allocations = models.JSONField(default=list)
    details = models.JSONField(default=dict, blank=True)
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="recorded_restaurant_payments",
    )
    cash_session = models.ForeignKey(CashSession, on_delete=models.PROTECT, null=True, blank=True, related_name="payments")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.table_id} · {self.amount} · {self.method}"


class PaymentReceipt(models.Model):
    payment = models.OneToOneField(Payment, on_delete=models.PROTECT, related_name="receipt")
    number = models.CharField(max_length=32, unique=True, blank=True)
    snapshot = models.JSONField(default=dict)
    is_final = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "comprobante interno"
        verbose_name_plural = "comprobantes internos"

    def save(self, *args, **kwargs):
        if self.pk is None:
            super().save(*args, **kwargs)
            from django.utils import timezone

            self.number = f"REC-{timezone.localdate():%Y%m%d}-{self.pk:06d}"
            super().save(update_fields=["number"])
            return
        super().save(*args, **kwargs)

    def __str__(self):
        return self.number or f"Comprobante {self.pk}"


class PaymentRequest(models.Model):
    class Scope(models.TextChoices):
        CUSTOMER = "customer", "Consumo personal"
        TABLE = "table", "Cuenta completa"

    class Status(models.TextChoices):
        PENDING = "pending", "Pendiente"
        APPROVED = "approved", "Confirmada"
        REJECTED = "rejected", "Rechazada"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    session = models.ForeignKey(TableSession, on_delete=models.PROTECT, related_name="payment_requests")
    floor_name = models.CharField(max_length=100)
    table_name = models.CharField(max_length=100)
    scope = models.CharField(max_length=8, choices=Scope.choices)
    customer = models.CharField(max_length=80)
    method = models.CharField(max_length=8, choices=Payment.Method.choices)
    amount = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0.01)])
    allocations = models.JSONField(default=list)
    details = models.JSONField(default=dict, blank=True)
    proof_path = models.CharField(max_length=512, blank=True)
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.PENDING)
    payment = models.OneToOneField(
        Payment,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="request",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_payment_requests",
    )
    rejection_reason = models.CharField(max_length=240, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["session", "status", "created_at"]),
        ]

    @property
    def folio(self):
        prefix = "SINPE" if self.method == Payment.Method.SINPE else "COBRO"
        return f"{prefix}-{self.pk.hex[:8].upper()}"

    def __str__(self):
        return f"{self.folio} · {self.table_name} · {self.amount}"
