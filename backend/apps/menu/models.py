from django.core.validators import MinValueValidator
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
    description = models.CharField(max_length=500, blank=True)
    price = models.DecimalField(max_digits=10, decimal_places=2, validators=[MinValueValidator(0)])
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


class MenuProductImage(models.Model):
    product = models.ForeignKey(MenuProduct, on_delete=models.CASCADE, related_name="gallery_images")
    image = models.FileField(upload_to="menu/products/")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        verbose_name = "imagen de producto"
        verbose_name_plural = "imágenes de productos"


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
