from django.conf import settings
from django.db import models


class FinancialAuditEvent(models.Model):
    class EntityType(models.TextChoices):
        ORDER = "order", "Pedido"
        EXPENSE = "expense", "Costo o gasto"

    class Action(models.TextChoices):
        CREATED = "created", "Creado"
        UPDATED = "updated", "Editado"
        VOIDED = "voided", "Anulado"

    entity_type = models.CharField(max_length=8, choices=EntityType.choices)
    entity_id = models.CharField(max_length=64)
    action = models.CharField(max_length=8, choices=Action.choices)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="financial_audit_events",
    )
    actor_name = models.CharField(max_length=150)
    reason = models.CharField(max_length=240)
    before_data = models.JSONField(default=dict)
    after_data = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["entity_type", "entity_id", "created_at"]),
        ]
