import uuid

from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models


class MenuCategory(models.Model):
    name = models.CharField(max_length=80, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        verbose_name = "categoría del menú"
        verbose_name_plural = "categorías del menú"

    def __str__(self):
        return self.name


class MenuProduct(models.Model):
    class Fulfillment(models.TextChoices):
        KITCHEN = "kitchen", "Cocina"
        WAITER = "waiter", "Mesero"

    category = models.ForeignKey(MenuCategory, on_delete=models.PROTECT, related_name="products")
    name = models.CharField(max_length=120)
    code = models.CharField(max_length=12, unique=True, null=True, blank=True)
    description = models.CharField(max_length=500, blank=True)
    price = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
    daily_limit = models.PositiveIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(1_000_000)],
    )
    emoji = models.CharField(max_length=8, default="🍽️")
    image = models.FileField(upload_to="menu/products/", blank=True)
    available = models.BooleanField(default=True)
    fulfillment = models.CharField(max_length=8, choices=Fulfillment.choices, default=Fulfillment.KITCHEN)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["category__name", "name"]
        verbose_name = "producto del menú"
        verbose_name_plural = "productos del menú"

    def __str__(self):
        return self.name


class DailyProductStock(models.Model):
    product = models.ForeignKey(MenuProduct, on_delete=models.CASCADE, related_name="daily_stock")
    business_date = models.DateField()
    reserved_quantity = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["product", "business_date"],
                name="menu_unique_product_daily_stock",
            ),
        ]
        indexes = [models.Index(fields=["business_date", "product"])]
        verbose_name = "disponibilidad diaria del producto"
        verbose_name_plural = "disponibilidad diaria de productos"


class MenuProductImage(models.Model):
    product = models.ForeignKey(MenuProduct, on_delete=models.CASCADE, related_name="gallery_images")
    image = models.FileField(upload_to="menu/products/")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        verbose_name = "imagen de producto"
        verbose_name_plural = "imágenes de productos"


class ProductView(models.Model):
    product = models.ForeignKey(MenuProduct, on_delete=models.CASCADE, related_name="view_events")
    session_key = models.CharField(max_length=64)
    session = models.ForeignKey(
        "orders.TableSession",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="product_views",
    )
    client_id = models.UUIDField(null=True, blank=True)
    customer_name = models.CharField(max_length=80, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    duration_seconds = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["product", "session_key"], name="menu_unique_product_session_view"),
        ]
        indexes = [models.Index(fields=["created_at", "product"])]
        verbose_name = "vista de producto"
        verbose_name_plural = "vistas de productos"


class ProductReview(models.Model):
    product = models.ForeignKey(MenuProduct, on_delete=models.CASCADE, related_name="reviews")
    session = models.ForeignKey("orders.TableSession", on_delete=models.CASCADE, related_name="product_reviews")
    client_id = models.UUIDField()
    reviewer_key = models.CharField(max_length=64)
    customer_name = models.CharField(max_length=80)
    display_name = models.CharField(max_length=80, blank=True)
    rating = models.PositiveSmallIntegerField(validators=[MinValueValidator(1), MaxValueValidator(5)])
    comment = models.TextField(max_length=1000)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["product", "session", "reviewer_key"],
                name="menu_unique_product_session_review",
            ),
        ]
        indexes = [models.Index(fields=["product", "created_at"])]
        verbose_name = "reseña de producto"
        verbose_name_plural = "reseñas de productos"


class DemoSale(models.Model):
    seed_key = models.CharField(max_length=100, unique=True)
    transaction_key = models.CharField(max_length=64, unique=True)
    product = models.ForeignKey(
        MenuProduct,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="demo_sales",
    )
    product_name = models.CharField(max_length=120)
    category_name = models.CharField(max_length=80, blank=True)
    quantity = models.PositiveSmallIntegerField()
    unit_price = models.DecimalField(max_digits=10, decimal_places=2)
    created_at = models.DateTimeField(db_index=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "venta de demostración"
        verbose_name_plural = "ventas de demostración"


class ProductDiscount(models.Model):
    class Kind(models.TextChoices):
        PERCENT = "percent", "Porcentaje"
        AMOUNT = "amount", "Monto fijo"

    class Recurrence(models.TextChoices):
        ONCE = "once", "Una vez"
        DAILY = "daily", "Diario"
        WEEKLY = "weekly", "Semanal"

    product = models.OneToOneField(MenuProduct, on_delete=models.CASCADE, related_name="discount_schedule")
    kind = models.CharField(max_length=8, choices=Kind.choices)
    value = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        validators=[MinValueValidator(0.01)],
    )
    reason = models.CharField(max_length=80, default="Promoción especial")
    starts_on = models.DateField()
    ends_on = models.DateField()
    starts_at = models.TimeField()
    ends_at = models.TimeField()
    recurrence = models.CharField(max_length=8, choices=Recurrence.choices, default=Recurrence.ONCE)
    weekdays = models.JSONField(default=list, blank=True)
    active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "descuento programado"
        verbose_name_plural = "descuentos programados"

    def clean(self):
        from django.core.exceptions import ValidationError

        errors = {}
        if self.starts_on and self.ends_on and self.ends_on < self.starts_on:
            errors["ends_on"] = "La fecha final debe ser igual o posterior a la fecha inicial."
        if self.kind == self.Kind.PERCENT and self.value and self.value > 100:
            errors["value"] = "El descuento porcentual no puede superar el 100%."
        if not self.reason or not self.reason.strip() or len(self.reason.strip()) > 80:
            errors["reason"] = "Escribe un motivo para la promoción de hasta 80 caracteres."
        if not isinstance(self.weekdays, list) or any(type(day) is not int or not 0 <= day <= 6 for day in self.weekdays):
            errors["weekdays"] = "Selecciona días de la semana válidos."
        if self.recurrence == self.Recurrence.WEEKLY and not self.weekdays:
            errors["weekdays"] = "Selecciona al menos un día para la promoción semanal."
        if errors:
            raise ValidationError(errors)

    def __str__(self):
        return f"{self.product.name} · {self.value} {self.get_kind_display()}"


class Supplier(models.Model):
    name = models.CharField(max_length=120, unique=True)
    phone = models.CharField(max_length=40, blank=True)
    email = models.EmailField(blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]
        verbose_name = "proveedor"
        verbose_name_plural = "proveedores"

    def __str__(self):
        return self.name


class Ingredient(models.Model):
    class BaseUnit(models.TextChoices):
        GRAM = "g", "Gramos"
        MILLILITER = "ml", "Mililitros"
        UNIT = "unit", "Unidades"

    name = models.CharField(max_length=120, unique=True)
    base_unit = models.CharField(max_length=4, choices=BaseUnit.choices)
    low_stock_threshold = models.DecimalField(max_digits=14, decimal_places=3, default=0)
    average_unit_cost = models.DecimalField(max_digits=14, decimal_places=6, default=0)
    suppliers = models.ManyToManyField(Supplier, blank=True, related_name="ingredients")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        verbose_name = "insumo"
        verbose_name_plural = "insumos"

    def __str__(self):
        return self.name


class InventoryMovement(models.Model):
    class Kind(models.TextChoices):
        PURCHASE = "purchase", "Compra"
        SALE = "sale", "Consumo por venta"
        ADJUSTMENT = "adjustment", "Ajuste"

    ingredient = models.ForeignKey(Ingredient, on_delete=models.PROTECT, related_name="movements")
    kind = models.CharField(max_length=12, choices=Kind.choices)
    quantity_change = models.DecimalField(max_digits=14, decimal_places=3)
    total_cost = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    note = models.CharField(max_length=240, blank=True)
    order_item_id = models.CharField(max_length=64, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["ingredient", "order_item_id"],
                condition=models.Q(order_item_id__isnull=False),
                name="menu_unique_sale_ingredient_order_item",
            ),
        ]
        indexes = [models.Index(fields=["ingredient", "created_at"])]


class InventoryBatch(models.Model):
    ingredient = models.ForeignKey(Ingredient, on_delete=models.PROTECT, related_name="batches")
    purchase = models.OneToOneField(InventoryMovement, on_delete=models.PROTECT, null=True, blank=True, related_name="batch")
    initial_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    remaining_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    expires_on = models.DateField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(initial_quantity__gt=0), name="menu_batch_positive_initial"),
            models.CheckConstraint(condition=models.Q(remaining_quantity__gte=0) & models.Q(remaining_quantity__lte=models.F("initial_quantity")), name="menu_batch_valid_remaining"),
        ]


class ProductIngredient(models.Model):
    product = models.ForeignKey(MenuProduct, on_delete=models.CASCADE, related_name="recipe_lines")
    ingredient = models.ForeignKey(Ingredient, on_delete=models.PROTECT, related_name="product_recipes")
    quantity_per_item = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        ordering = ["ingredient__name"]
        constraints = [
            models.UniqueConstraint(fields=["product", "ingredient"], name="menu_unique_product_ingredient"),
        ]
