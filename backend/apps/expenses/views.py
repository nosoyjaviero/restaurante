import json
from datetime import date
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Q, Sum
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_GET, require_http_methods

from apps.common.audit import record_financial_audit
from apps.common.models import FinancialAuditEvent
from apps.orders.models import Order, Payment
from .models import Expense, ExpenseCategory, MovementKind


def _permitted(request, codename):
    return request.user.is_authenticated and request.user.is_active and request.user.is_staff and (
        request.user.is_superuser or request.user.has_perm(f"restaurants.{codename}")
    )


def _payload(request):
    try:
        value = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise ValueError("La solicitud no tiene un formato válido.") from None
    if not isinstance(value, dict):
        raise ValueError("La solicitud no tiene un formato válido.")
    return value


def _category_json(category):
    return {"id": str(category.pk), "name": category.name, "kind": category.kind}


def _order_label(order):
    return f"{order.table_name} · {order.customer} · {timezone.localtime(order.created_at):%d/%m/%Y %H:%M}"


def _order_option_json(order):
    return {"id": str(order.pk), "label": _order_label(order)}


def _expense_json(expense):
    return {
        "id": str(expense.pk),
        "kind": expense.kind,
        "categoryId": str(expense.category_id),
        "categoryName": expense.category.name,
        "description": expense.description,
        "amount": float(expense.amount),
        "date": expense.date.isoformat(),
        "vendor": expense.vendor,
        "paymentMethod": expense.payment_method,
        "reference": expense.reference,
        "notes": expense.notes,
        "orderId": str(expense.order_id) if expense.order_id else "",
        "orderLabel": _order_label(expense.order) if expense.order_id else "",
        "createdAt": expense.created_at.isoformat(),
        "isVoided": expense.is_voided,
    }


def _expense_audit_snapshot(expense):
    return {
        "kind": expense.kind,
        "categoryId": str(expense.category_id),
        "categoryName": expense.category.name,
        "description": expense.description,
        "amount": str(expense.amount),
        "date": expense.date.isoformat(),
        "vendor": expense.vendor,
        "paymentMethod": expense.payment_method,
        "reference": expense.reference,
        "notes": expense.notes,
        "orderId": str(expense.order_id) if expense.order_id else "",
        "orderLabel": _order_label(expense.order) if expense.order_id else "",
    }


def _expense_fields(payload, partial=False, current_kind=None):
    fields = {}
    if "kind" in payload or not partial:
        kind = payload.get("kind", MovementKind.EXPENSE)
        if kind not in MovementKind.values:
            raise ValueError("Selecciona gastos o costos válidos.")
        fields["kind"] = kind
    if not partial or "categoryId" in payload:
        try:
            category_kind = fields.get("kind", MovementKind.EXPENSE)
            fields["category"] = ExpenseCategory.objects.get(pk=int(payload["categoryId"]), kind=category_kind)
        except (KeyError, TypeError, ValueError, ExpenseCategory.DoesNotExist):
            raise ValueError("Selecciona una categoría válida.") from None
    if not partial or "description" in payload:
        description = payload.get("description")
        if not isinstance(description, str) or not description.strip() or len(description.strip()) > 200:
            raise ValueError("Escribe una descripción de hasta 200 caracteres.")
        fields["description"] = description.strip()
    if not partial or "amount" in payload:
        try:
            amount = Decimal(str(payload["amount"]))
        except (KeyError, InvalidOperation, TypeError, ValueError):
            raise ValueError("Escribe un monto válido.") from None
        if not amount.is_finite() or amount <= 0 or amount > Decimal("9999999999.99"):
            raise ValueError("El monto debe ser mayor que cero.")
        fields["amount"] = amount.quantize(Decimal("0.01"))
    if not partial or "date" in payload:
        try:
            fields["date"] = date.fromisoformat(payload["date"])
        except (KeyError, TypeError, ValueError):
            raise ValueError("Selecciona una fecha válida.") from None
    for key, model_field, limit in (
        ("vendor", "vendor", 120),
        ("reference", "reference", 100),
        ("notes", "notes", 2000),
    ):
        if key in payload or not partial:
            value = payload.get(key, "")
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError(f"El campo {key} supera el límite permitido.")
            fields[model_field] = value.strip()
    if "paymentMethod" in payload or not partial:
        method = payload.get("paymentMethod", Expense.PaymentMethod.OTHER)
        if method not in Expense.PaymentMethod.values:
            raise ValueError("Selecciona un método de pago válido.")
        fields["payment_method"] = method
    effective_kind = fields.get("kind", current_kind or MovementKind.EXPENSE)
    if "orderId" in payload or not partial:
        order_id = payload.get("orderId")
        if order_id in (None, ""):
            fields["order"] = None
        else:
            if effective_kind != MovementKind.COST:
                raise ValueError("Solo se pueden asociar pedidos a un costo.")
            try:
                fields["order"] = Order.objects.get(pk=int(order_id), is_voided=False)
            except (TypeError, ValueError, Order.DoesNotExist):
                raise ValueError("Selecciona un pedido válido y no anulado.") from None
    elif "kind" in fields and effective_kind != MovementKind.COST:
        fields["order"] = None
    return fields


@require_http_methods(["GET", "POST", "PATCH", "DELETE"])
@csrf_protect
def expense_categories(request, category_id=None):
    if not _permitted(request, "view_expenses" if request.method == "GET" else "manage_expenses"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar categorías de gastos."}, status=status)
    category = None
    if category_id is not None:
        try:
            category = ExpenseCategory.objects.get(pk=category_id)
        except ExpenseCategory.DoesNotExist:
            return JsonResponse({"error": "No se encontró la categoría."}, status=404)
    elif request.method in {"PATCH", "DELETE"}:
        return JsonResponse({"error": "Selecciona una categoría válida."}, status=400)
    if request.method == "GET":
        kind = request.GET.get("kind", MovementKind.EXPENSE)
        if kind not in MovementKind.values:
            return JsonResponse({"error": "Selecciona gastos o costos válidos."}, status=400)
        if category is not None:
            if category.kind != kind:
                return JsonResponse({"error": "No se encontró la categoría."}, status=404)
            return JsonResponse({"category": _category_json(category)})
        return JsonResponse({"categories": [_category_json(item) for item in ExpenseCategory.objects.filter(kind=kind)]})
    if request.method == "DELETE":
        kind = request.GET.get("kind", MovementKind.EXPENSE)
        if category.kind != kind:
            return JsonResponse({"error": "No se encontró la categoría."}, status=404)
        if category.expenses.exists():
            return JsonResponse({"error": "No se puede eliminar una categoría que ya tiene movimientos registrados."}, status=409)
        category.delete()
        return JsonResponse({"deleted": True})
    try:
        payload = _payload(request)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    name = payload.get("name")
    kind = payload.get("kind", category.kind if category else MovementKind.EXPENSE)
    if kind not in MovementKind.values:
        return JsonResponse({"error": "Selecciona gastos o costos válidos."}, status=400)
    if category is not None and category.kind != kind:
        return JsonResponse({"error": "No se encontró la categoría."}, status=404)
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return JsonResponse({"error": "Escribe un nombre de categoría de hasta 80 caracteres."}, status=400)
    normalized_name = name.strip()
    if ExpenseCategory.objects.filter(name__iexact=normalized_name, kind=kind).exclude(pk=getattr(category, "pk", None)).exists():
        return JsonResponse({"error": "Ya existe una categoría con ese nombre."}, status=400)
    created = category is None
    if category:
        category.name = normalized_name
        category.save(update_fields=["name"])
    else:
        category = ExpenseCategory.objects.create(name=normalized_name, kind=kind)
    return JsonResponse({"category": _category_json(category)}, status=201 if created else 200)


@require_http_methods(["GET", "POST"])
@csrf_protect
def expenses(request):
    if request.method == "GET":
        permission = "view_expenses"
    else:
        permission = "manage_expenses"
    if not _permitted(request, permission):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar o registrar gastos."}, status=status)
    if request.method == "POST":
        try:
            payload = _payload(request)
            fields = _expense_fields(payload)
        except ValueError as error:
            return JsonResponse({"error": str(error)}, status=400)
        with transaction.atomic():
            expense = Expense.objects.create(created_by=request.user, **fields)
            record_financial_audit(
                request,
                FinancialAuditEvent.EntityType.EXPENSE,
                expense.pk,
                FinancialAuditEvent.Action.CREATED,
                "Registro inicial",
                {},
                _expense_audit_snapshot(expense),
            )
        return JsonResponse({"expense": _expense_json(expense)}, status=201)

    query = Expense.objects.select_related("category", "order").all()
    kind = request.GET.get("kind", MovementKind.EXPENSE)
    if kind not in MovementKind.values:
        return JsonResponse({"error": "Selecciona gastos o costos válidos."}, status=400)
    query = query.filter(kind=kind)
    search = request.GET.get("search", "").strip()
    if len(search) > 100:
        return JsonResponse({"error": "La búsqueda no puede superar 100 caracteres."}, status=400)
    if search:
        query = query.filter(
            Q(description__icontains=search)
            | Q(vendor__icontains=search)
            | Q(reference__icontains=search)
            | Q(category__name__icontains=search)
        )
    parsed_period = {}
    for key, lookup in (("from", "date__gte"), ("to", "date__lte")):
        value = request.GET.get(key)
        if value:
            try:
                parsed = date.fromisoformat(value)
            except ValueError:
                return JsonResponse({"error": "El periodo seleccionado no es válido."}, status=400)
            parsed_period[key] = parsed
            query = query.filter(**{lookup: parsed})
    if "from" in parsed_period and "to" in parsed_period and parsed_period["from"] > parsed_period["to"]:
        return JsonResponse({"error": "La fecha inicial no puede ser posterior a la fecha final."}, status=400)
    category_id = request.GET.get("categoryId")
    if category_id:
        try:
            query = query.filter(category_id=int(category_id))
        except ValueError:
            return JsonResponse({"error": "La categoría seleccionada no es válida."}, status=400)
    summary_query = query.filter(is_voided=False)
    include_voided = request.GET.get("includeVoided") == "true" and request.user.is_superuser
    if not include_voided:
        query = query.filter(is_voided=False)
    total = summary_query.aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    by_category = summary_query.values("category__id", "category__name").annotate(total=Sum("amount")).order_by("category__name")
    order_options = []
    if kind == MovementKind.COST:
        recent_order_ids = list(
            Order.objects.filter(is_voided=False).order_by("-created_at").values_list("pk", flat=True)[:100]
        )
        selected_order_ids = query.filter(order__isnull=False).values_list("order_id", flat=True)
        order_options = [
            _order_option_json(order)
            for order in Order.objects.filter(is_voided=False)
            .filter(Q(pk__in=recent_order_ids) | Q(pk__in=selected_order_ids))
            .order_by("-created_at")
        ]
    return JsonResponse({
        "expenses": [_expense_json(item) for item in query],
        "categories": [_category_json(item) for item in ExpenseCategory.objects.filter(kind=kind)],
        "orders": order_options,
        "summary": {
            "total": float(total),
            "byCategory": [
                {"categoryId": str(item["category__id"]), "categoryName": item["category__name"], "total": float(item["total"])}
                for item in by_category
            ],
        },
    })


@require_GET
@csrf_protect
def financial_summary(request):
    if not _permitted(request, "view_expenses"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar el resultado financiero."}, status=status)
    parsed_period = {}
    for key, lookup in (("from", "created_at__date__gte"), ("to", "created_at__date__lte")):
        value = request.GET.get(key)
        if value:
            try:
                parsed_period[key] = date.fromisoformat(value)
            except ValueError:
                return JsonResponse({"error": "El periodo seleccionado no es válido."}, status=400)
    if "from" in parsed_period and "to" in parsed_period and parsed_period["from"] > parsed_period["to"]:
        return JsonResponse({"error": "La fecha inicial no puede ser posterior a la fecha final."}, status=400)
    payment_query = Payment.objects.all()
    movement_query = Expense.objects.filter(is_voided=False)
    for key, parsed in parsed_period.items():
        lookup = "created_at__date__gte" if key == "from" else "created_at__date__lte"
        payment_query = payment_query.filter(**{lookup: parsed})
        expense_lookup = "date__gte" if key == "from" else "date__lte"
        movement_query = movement_query.filter(**{expense_lookup: parsed})
    revenue = payment_query.aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    costs = movement_query.filter(kind=MovementKind.COST).aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    expenses_total = movement_query.filter(kind=MovementKind.EXPENSE).aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    result = revenue - costs - expenses_total
    return JsonResponse({
        "basis": "cash",
        "revenue": float(revenue),
        "costs": float(costs),
        "expenses": float(expenses_total),
        "netResult": float(result),
        "isLoss": result < 0,
    })


@require_http_methods(["PATCH", "DELETE"])
@csrf_protect
def expense_detail(request, expense_id):
    if not request.user.is_authenticated or not request.user.is_superuser:
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "Solo la cuenta propietaria puede corregir o anular costos y gastos."}, status=status)
    try:
        expense = Expense.objects.select_related("category", "order").get(pk=expense_id)
    except Expense.DoesNotExist:
        return JsonResponse({"error": "No se encontró el gasto."}, status=404)
    try:
        payload = _payload(request)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    reason = payload.get("reason")
    if not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 240:
        return JsonResponse({"error": "Escribe el motivo de la corrección (máximo 240 caracteres)."}, status=400)
    if expense.is_voided:
        return JsonResponse({"error": "Este movimiento ya fue anulado."}, status=409)
    with transaction.atomic():
        before_data = _expense_audit_snapshot(expense)
        if request.method == "DELETE":
            if set(payload) != {"reason"}:
                return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
            expense.is_voided = True
            expense.voided_at = timezone.now()
            expense.voided_by = request.user
            expense.void_reason = reason.strip()
            expense.save(update_fields=["is_voided", "voided_at", "voided_by", "void_reason", "updated_at"])
            action = FinancialAuditEvent.Action.VOIDED
            after_data = {**before_data, "isVoided": True}
        else:
            allowed = {
                "reason", "kind", "categoryId", "description", "amount", "date",
                "vendor", "paymentMethod", "reference", "notes", "orderId",
            }
            if set(payload) - allowed:
                return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
            try:
                fields = _expense_fields(payload, partial=True, current_kind=expense.kind)
            except ValueError as error:
                return JsonResponse({"error": str(error)}, status=400)
            for key, value in fields.items():
                setattr(expense, key, value)
            expense.save()
            action = FinancialAuditEvent.Action.UPDATED
            after_data = _expense_audit_snapshot(expense)
        record_financial_audit(
            request,
            FinancialAuditEvent.EntityType.EXPENSE,
            expense.pk,
            action,
            reason.strip(),
            before_data,
            after_data,
        )
    if request.method == "DELETE":
        return JsonResponse({"voided": True, "expenseId": str(expense.pk)})
    return JsonResponse({"expense": _expense_json(expense)})
