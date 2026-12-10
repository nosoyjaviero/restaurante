import uuid
from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models


class DeliverySettings(models.Model):
    id = models.PositiveSmallIntegerField(default=1, primary_key=True, editable=False)
    enabled = models.BooleanField(default=False)
    restaurant_latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    restaurant_longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    base_fee = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("0.00"))
    fee_per_km = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("0.00"))
    minimum_fee = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("0.00"))
    max_distance_km = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("25.00"))
    pickup_timeout_minutes = models.PositiveSmallIntegerField(
        default=5,
        validators=[MinValueValidator(1), MaxValueValidator(120)],
    )
    offer_radius_km = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("5.00"))
    offer_radius_step_km = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("5.00"))
    offer_batch_size = models.PositiveSmallIntegerField(
        default=3,
        validators=[MinValueValidator(1), MaxValueValidator(10)],
    )
    offer_timeout_seconds = models.PositiveSmallIntegerField(
        default=45,
        validators=[MinValueValidator(15), MaxValueValidator(300)],
    )
    updated_at = models.DateTimeField(auto_now=True)

    @classmethod
    def get_current(cls):
        settings_obj, _ = cls.objects.get_or_create(pk=1)
        return settings_obj

    @property
    def routes_configured(self):
        return bool(
            self.restaurant_latitude is not None
            and self.restaurant_longitude is not None
            and settings.OPENROUTESERVICE_API_KEY
        )


class DeliveryDriver(models.Model):
    class Vehicle(models.TextChoices):
        MOTORCYCLE = "motorcycle", "Motocicleta"
        BICYCLE = "bicycle", "Bicicleta"
        CAR = "car", "Automóvil"

    class Status(models.TextChoices):
        PENDING = "pending", "Pendiente"
        APPROVED = "approved", "Aprobado"
        REJECTED = "rejected", "Rechazado"

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="delivery_driver",
    )
    full_name = models.CharField(max_length=120)
    phone = models.CharField(max_length=32)
    vehicle = models.CharField(max_length=12, choices=Vehicle.choices)
    plate = models.CharField(max_length=16, blank=True)
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.PENDING)
    available = models.BooleanField(default=False)
    latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    location_updated_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reviewed_delivery_drivers",
    )

    def __str__(self):
        return self.full_name


class DeliveryOrder(models.Model):
    class Status(models.TextChoices):
        RECEIVED = "received", "Recibido"
        PREPARING = "preparing", "Preparando"
        READY = "ready", "Listo para recoger"
        ASSIGNED = "assigned", "Repartidor asignado"
        PICKED_UP = "picked_up", "En camino"
        DELIVERED = "delivered", "Entregado"
        CANCELLED = "cancelled", "Cancelado"

    class PaymentMethod(models.TextChoices):
        CASH = "cash", "Efectivo"
        SINPE = "sinpe", "SINPE Móvil"

    class PaymentStatus(models.TextChoices):
        PENDING = "pending", "Pendiente"
        PAID = "paid", "Confirmado"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tracking_token = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    reference = models.CharField(max_length=20, unique=True, blank=True)
    customer_name = models.CharField(max_length=100)
    customer_phone = models.CharField(max_length=32)
    address = models.CharField(max_length=240)
    landmark = models.CharField(max_length=240, blank=True)
    latitude = models.DecimalField(max_digits=9, decimal_places=6)
    longitude = models.DecimalField(max_digits=9, decimal_places=6)
    distance_km = models.DecimalField(max_digits=7, decimal_places=2)
    items = models.JSONField(default=list)
    subtotal = models.DecimalField(max_digits=10, decimal_places=2)
    tax_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0.00"))
    tax_amount = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("0.00"))
    delivery_fee = models.DecimalField(max_digits=10, decimal_places=2)
    total = models.DecimalField(max_digits=10, decimal_places=2)
    payment_method = models.CharField(max_length=8, choices=PaymentMethod.choices)
    payment_status = models.CharField(max_length=8, choices=PaymentStatus.choices, default=PaymentStatus.PENDING)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.RECEIVED)
    dispatch_batch = models.PositiveSmallIntegerField(default=0)
    driver = models.ForeignKey(
        DeliveryDriver,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="deliveries",
    )
    pickup_deadline = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    delivered_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["status", "created_at"])]

    def __str__(self):
        return self.reference or str(self.pk)


class DeliveryOrderStock(models.Model):
    order = models.ForeignKey(DeliveryOrder, on_delete=models.CASCADE, related_name="stock_reservations")
    product = models.ForeignKey("menu.MenuProduct", on_delete=models.PROTECT)
    business_date = models.DateField()
    quantity = models.PositiveIntegerField()
    reserved = models.BooleanField(default=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["order", "product"], name="delivery_unique_order_product_stock"),
        ]


class DeliveryOffer(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pendiente"
        ACCEPTED = "accepted", "Aceptada"
        DECLINED = "declined", "Rechazada"
        EXPIRED = "expired", "Expirada"
        WITHDRAWN = "withdrawn", "Retirada"

    order = models.ForeignKey(DeliveryOrder, on_delete=models.CASCADE, related_name="offers")
    driver = models.ForeignKey(DeliveryDriver, on_delete=models.CASCADE, related_name="offers")
    status = models.CharField(max_length=9, choices=Status.choices, default=Status.PENDING)
    distance_km = models.DecimalField(max_digits=7, decimal_places=2)
    batch_number = models.PositiveSmallIntegerField(default=1)
    expires_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["order", "driver"], name="delivery_unique_order_driver_offer"),
        ]
        indexes = [models.Index(fields=["driver", "status", "expires_at"])]
