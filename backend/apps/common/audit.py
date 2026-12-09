from .models import FinancialAuditEvent


def record_financial_audit(request, entity_type, entity_id, action, reason, before_data, after_data):
    return FinancialAuditEvent.objects.create(
        entity_type=entity_type,
        entity_id=str(entity_id),
        action=action,
        actor=request.user,
        actor_name=request.user.get_username(),
        reason=reason,
        before_data=before_data,
        after_data=after_data,
    )
