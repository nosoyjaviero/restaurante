from datetime import datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP

from django.utils import timezone

from .models import ProductDiscount


def discount_is_active(discount, now=None):
    if not discount or not discount.active:
        return False
    now = timezone.localtime(now or timezone.now())
    if discount.recurrence == ProductDiscount.Recurrence.ONCE:
        starts = timezone.make_aware(datetime.combine(discount.starts_on, discount.starts_at))
        ends = timezone.make_aware(datetime.combine(discount.ends_on, discount.ends_at))
        return starts <= now <= ends

    for candidate in (now.date(), now.date() - timedelta(days=1)):
        if not discount.starts_on <= candidate <= discount.ends_on:
            continue
        if discount.recurrence == ProductDiscount.Recurrence.WEEKLY and candidate.weekday() not in discount.weekdays:
            continue
        starts = timezone.make_aware(datetime.combine(candidate, discount.starts_at))
        end_date = candidate + timedelta(days=discount.ends_at <= discount.starts_at)
        ends = timezone.make_aware(datetime.combine(end_date, discount.ends_at))
        if starts <= now < ends:
            return True
    return False


def effective_price(product, discount=None, now=None):
    if not discount_is_active(discount, now):
        return product.price, Decimal("0.00")
    if discount.kind == ProductDiscount.Kind.PERCENT:
        amount = product.price * discount.value / Decimal("100")
    else:
        amount = discount.value
    amount = min(product.price, amount).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return (product.price - amount).quantize(Decimal("0.01")), amount
