from decimal import Decimal

from django.db import models
from django.core.validators import MaxValueValidator, MinValueValidator

from .capabilities import CAPABILITY_GROUPS


class BusinessProfile(models.Model):
    id = models.PositiveSmallIntegerField(default=1, primary_key=True, editable=False)
    name = models.CharField(max_length=100, default="Casa Oliva")
    cedula_juridica = models.CharField(max_length=10, blank=True)
    address = models.CharField(max_length=240, blank=True)
    phone = models.CharField(max_length=32, blank=True)
    email = models.EmailField(blank=True)
    logo = models.FileField(upload_to="business/logos/", blank=True)
    currency = models.CharField(max_length=3, default="CRC")
    usd_exchange_rate = models.DecimalField(max_digits=10, decimal_places=4, null=True, blank=True)
    exchange_rate_source = models.CharField(
        max_length=8,
        choices=(("bank", "Banco Central"), ("manual", "Manual")),
        default="bank",
    )
    exchange_rate_updated_at = models.DateTimeField(null=True, blank=True)
    show_usd_equivalent = models.BooleanField(default=False)
    tax_enabled = models.BooleanField(default=False)
    tax_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("13.00"),
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    service_charge_enabled = models.BooleanField(default=False)
    service_charge_rate = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("10.00"),
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    receipt_paper_width = models.CharField(
        max_length=3,
        choices=(("58", "58 mm"), ("80", "80 mm"), ("a4", "A4")),
        default="80",
    )
    receipt_footer = models.CharField(max_length=240, blank=True)
    theme_palette = models.JSONField(default=dict, blank=True)
    pos_liquid_glass = models.BooleanField(default=True)
    require_guest_order_approval = models.BooleanField(default=True)
    require_card_request_details = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "perfil del negocio"
        verbose_name_plural = "perfil del negocio"
        permissions = tuple(
            (codename, label)
            for group in CAPABILITY_GROUPS
            for codename, label in group["permissions"]
        )

    def __str__(self):
        return self.name

    @classmethod
    def get_current(cls):
        profile, _ = cls.objects.get_or_create(pk=1)
        return profile
