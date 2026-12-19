import json
import hashlib
import mimetypes
import os
import secrets
import uuid
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from io import BytesIO
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from PIL import Image, UnidentifiedImageError
from django.conf import settings
from django.core import signing
from django.db import IntegrityError, transaction
from django.db.models import Count, F, Q, Sum
from django.http import FileResponse, JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_GET, require_http_methods

from apps.menu.models import DailyProductStock, DemoSale, Ingredient, InventoryBatch, InventoryMovement, MenuProduct, ProductDiscount, ProductReview, ProductView
from apps.menu.pricing import effective_price
from apps.floorplan.models import FloorPlanConfiguration
from apps.restaurants.models import BusinessProfile
from apps.common.audit import record_financial_audit
from apps.common.models import FinancialAuditEvent
from apps.expenses.models import Expense, MovementKind

from .models import CashRegister, CashSession, CashWithdrawal, GuestTablePresence, Order, OrderItem, Payment, PaymentReceipt, PaymentRequest, TableAccess, TableSession, WaiterCall

MAX_PAYMENT_PROOF_BYTES = 5 * 1024 * 1024
PAYMENT_PROOF_FORMATS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}
ITEM_ACTION_QR_MAX_AGE = 60 * 60 * 24 * 90


def _allowed(request, *permissions):
    return request.user.is_authenticated and (
        request.user.is_superuser
        or any(request.user.has_perm(f"restaurants.{permission}") for permission in permissions)
    )


def _json_body(request):
    try:
        payload = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise ValueError("La solicitud no tiene un formato válido.") from None
    if not isinstance(payload, dict):
        raise ValueError("La solicitud no tiene un formato válido.")
    return payload


def _paid_by_order(floor_id, table_id):
    paid = {}
    for allocation_list in Payment.objects.filter(floor_id=floor_id, table_id=table_id).values_list("allocations", flat=True):
        for allocation in allocation_list:
            order_id = str(allocation.get("orderId", ""))
            paid[order_id] = paid.get(order_id, Decimal("0.00")) + Decimal(str(allocation["amount"]))
    return paid


def _expired_inventory_balances(ingredient_ids):
    return {
        row["ingredient_id"]: row["balance"]
        for row in InventoryBatch.objects.filter(
            ingredient_id__in=ingredient_ids, expires_on__lt=timezone.localdate(), remaining_quantity__gt=0,
        ).values("ingredient_id").annotate(balance=Sum("remaining_quantity"))
    }


def _consume_paid_order_inventory(allocations, floor_id, table_id):
    paid = _paid_by_order(floor_id, table_id)
    order_ids = {str(item.get("orderId", "")) for item in allocations if item.get("orderId")}
    orders = list(
        Order.objects.select_for_update()
        .filter(pk__in=order_ids, floor_id=floor_id, table_id=table_id, is_voided=False)
        .prefetch_related("items")
    )
    ready_items = []
    for order in orders:
        order_id = str(order.pk)
        if paid.get(order_id, Decimal("0.00")) < _order_amounts(order)["total"]:
            continue
        ready_items.extend(
            item for item in order.items.all()
            if item.approval_status != OrderItem.ApprovalStatus.REJECTED
        )
    pending = []
    required = {}
    for item in ready_items:
        if InventoryMovement.objects.filter(
            order_item_id=str(item.pk),
            kind=InventoryMovement.Kind.SALE,
        ).exists():
            continue
        for line in item.inventory_recipe_snapshot:
            ingredient_id = int(line["ingredientId"])
            quantity = Decimal(str(line["quantity"])) * item.quantity
            unit_cost = Decimal(str(line["unitCost"]))
            required[ingredient_id] = required.get(ingredient_id, Decimal("0")) + quantity
            pending.append((item, ingredient_id, quantity, unit_cost))
    if not pending:
        return
    ingredients = {
        ingredient.pk: ingredient
        for ingredient in Ingredient.objects.select_for_update().filter(pk__in=required).order_by("pk")
    }
    balances = {
        row["ingredient_id"]: row["balance"] or Decimal("0")
        for row in InventoryMovement.objects.filter(ingredient_id__in=required)
        .values("ingredient_id")
        .annotate(balance=Sum("quantity_change"))
    }
    expired = _expired_inventory_balances(required)
    for ingredient_id, quantity in required.items():
        ingredient = ingredients.get(ingredient_id)
        if ingredient is None:
            raise ValueError("No se pudo descontar una receta porque uno de sus insumos ya no existe.")
        stock = balances.get(ingredient_id, Decimal("0"))
        usable = max(Decimal("0"), stock - expired.get(ingredient_id, Decimal("0")))
        if quantity > usable:
            unit_name = ingredient.get_base_unit_display().lower()
            raise ValueError(
                f"Inventario insuficiente de {ingredient.name}: necesitas {quantity.normalize()} "
                f"{unit_name} y quedan {usable.normalize()} utilizables. Los lotes vencidos no se pueden usar."
            )
    for ingredient_id, quantity in required.items():
        batches = list(InventoryBatch.objects.select_for_update().filter(
            ingredient_id=ingredient_id, remaining_quantity__gt=0,
        ).order_by(F("expires_on").asc(nulls_last=True), "created_at", "pk"))
        tracked = sum((batch.remaining_quantity for batch in batches), Decimal("0"))
        stock = balances.get(ingredient_id, Decimal("0"))
        if tracked > stock:
            raise ValueError(f"Los lotes de {ingredients[ingredient_id].name} no coinciden con el inventario. Revisa sus movimientos.")
        remaining = quantity
        today = timezone.localdate()
        for batch in batches:
            if batch.expires_on and batch.expires_on < today:
                continue
            consumed = min(batch.remaining_quantity, remaining)
            if consumed:
                batch.remaining_quantity -= consumed
                batch.save(update_fields=["remaining_quantity"])
                remaining -= consumed
            if not remaining:
                break
        if remaining > stock - tracked:
            raise ValueError(f"No se pudo asignar el consumo a los lotes de {ingredients[ingredient_id].name}.")
    InventoryMovement.objects.bulk_create([
        InventoryMovement(
            ingredient_id=ingredient_id,
            kind=InventoryMovement.Kind.SALE,
            quantity_change=-quantity,
            total_cost=(quantity * unit_cost).quantize(Decimal("0.01")),
            note=f"Pedido {item.order_id}",
            order_item_id=str(item.pk),
        )
        for item, ingredient_id, quantity, unit_cost in pending
    ])


def _order_amounts(order, items=None):
    items = list(items if items is not None else order.items.all())
    items = [item for item in items if item.approval_status != OrderItem.ApprovalStatus.REJECTED]
    subtotal = sum((item.unit_price * item.quantity for item in items), Decimal("0.00"))
    tax_rate = order.tax_rate
    service_charge_rate = order.service_charge_rate
    tax = (subtotal * tax_rate / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    service_charge = (
        subtotal * service_charge_rate / Decimal("100")
    ).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return {
        "subtotal": subtotal,
        "taxRate": tax_rate,
        "taxAmount": tax,
        "serviceChargeRate": service_charge_rate,
        "serviceChargeAmount": service_charge,
        "total": subtotal + tax + service_charge,
    }


def _lock_cash_register():
    CashRegister.objects.get_or_create(pk=1)
    CashRegister.objects.filter(pk=1).update(id=F("id"))
    return CashSession.objects.filter(is_open=True).first()


def _require_open_cash():
    session = _lock_cash_register()
    if session is None:
        raise ValueError("Abre la caja antes de registrar un cobro.")
    return session


def _cash_money(value):
    try:
        if isinstance(value, bool):
            raise ValueError
        amount = Decimal(str(value))
        if not amount.is_finite() or amount < 0 or amount > Decimal("9999999999.99") or amount != amount.quantize(Decimal("0.01")):
            raise ValueError
        return amount
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError("Ingresa un monto válido con hasta dos decimales.") from None


def _cash_expected(session):
    cash = session.payments.filter(method=Payment.Method.CASH).aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    withdrawn = session.withdrawals.aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    return session.opening_amount + cash - withdrawn


def _cash_operating_totals(session, end):
    expenses = Expense.objects.filter(
        kind=MovementKind.EXPENSE, is_voided=False, date=timezone.localdate(end),
    ).aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    costs = InventoryMovement.objects.filter(
        kind=InventoryMovement.Kind.SALE, created_at__gte=session.opened_at, created_at__lte=end,
    ).aggregate(total=Sum("total_cost"))["total"] or Decimal("0.00")
    return expenses, costs


def _cash_session_json(session, request):
    totals = {method: Decimal("0.00") for method in Payment.Method.values}
    for row in session.payments.values("method").annotate(total=Sum("amount")):
        totals[row["method"]] = row["total"]
    withdrawals = list(session.withdrawals.select_related("created_by").order_by("-created_at"))
    withdrawn = sum((item.amount for item in withdrawals), Decimal("0.00"))
    expected = session.expected_cash if session.expected_cash is not None else session.opening_amount + totals[Payment.Method.CASH] - withdrawn
    expenses, costs = (
        _cash_operating_totals(session, timezone.now())
        if session.is_open else (session.expenses_total, session.product_cost_total)
    )
    return {
        "id": session.pk,
        "isOpen": session.is_open,
        "openingAmount": float(session.opening_amount),
        "openedAt": session.opened_at.isoformat(),
        "openedBy": _display_user(session.opened_by),
        "closedAt": session.closed_at.isoformat() if session.closed_at else None,
        "closedBy": _display_user(session.closed_by),
        "totals": {key: float(value) for key, value in totals.items()},
        "withdrawn": float(withdrawn),
        "expectedCash": float(expected),
        "countedCash": float(session.counted_cash) if session.counted_cash is not None else None,
        "difference": float(session.counted_cash - expected) if session.counted_cash is not None else None,
        "expensesTotal": float(expenses) if expenses is not None and _allowed(request, "view_expenses", "manage_expenses") else None,
        "productCostTotal": float(costs) if costs is not None and _allowed(request, "view_inventory", "manage_inventory") else None,
        "withdrawals": [{
            "id": item.pk, "amount": float(item.amount), "reason": item.reason,
            "createdAt": item.created_at.isoformat(), "createdBy": _display_user(item.created_by),
        } for item in withdrawals],
    }


def _unpaid_order_count():
    paid = {}
    for allocations in Payment.objects.values_list("allocations", flat=True):
        for allocation in allocations:
            order_id = str(allocation.get("orderId", ""))
            paid[order_id] = paid.get(order_id, Decimal("0.00")) + Decimal(str(allocation["amount"]))
    return sum(
        _order_amounts(order)["total"] > paid.get(str(order.pk), Decimal("0.00"))
        for order in Order.objects.filter(is_voided=False).prefetch_related("items")
    )


@require_http_methods(["GET", "POST"])
@csrf_protect
def cash_register(request):
    if not _allowed(request, "view_payments"):
        return JsonResponse({"error": "No tienes permiso para consultar la caja."}, status=401 if not request.user.is_authenticated else 403)
    if request.method == "GET":
        current = CashSession.objects.filter(is_open=True).select_related("opened_by", "closed_by").first()
        history = CashSession.objects.filter(is_open=False).select_related("opened_by", "closed_by")[:10]
        return JsonResponse({"current": _cash_session_json(current, request) if current else None, "history": [_cash_session_json(item, request) for item in history]})
    if not _allowed(request, "manage_payments"):
        return JsonResponse({"error": "No tienes permiso para administrar la caja."}, status=403)
    try:
        payload = _json_body(request)
        with transaction.atomic():
            current = _lock_cash_register()
            action = payload.get("action")
            if action == "open":
                if current:
                    return JsonResponse({"error": "Ya hay una caja abierta."}, status=409)
                current = CashSession.objects.create(opening_amount=_cash_money(payload.get("openingAmount")), opened_by=request.user)
            elif action == "withdraw":
                if not current:
                    raise ValueError("Abre la caja antes de registrar un retiro.")
                amount = _cash_money(payload.get("amount"))
                reason = payload.get("reason")
                if not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 200:
                    raise ValueError("Escribe el motivo del retiro (máximo 200 caracteres).")
                if amount <= 0 or amount > _cash_expected(current):
                    raise ValueError("El retiro debe ser mayor que cero y no superar el efectivo esperado.")
                CashWithdrawal.objects.create(session=current, amount=amount, reason=reason.strip(), created_by=request.user)
            elif action == "close":
                if not current:
                    raise ValueError("No hay una caja abierta.")
                if "sessionId" in payload and str(payload["sessionId"]) != str(current.pk):
                    return JsonResponse({"error": "La caja cambió. Actualiza la información antes de cerrarla."}, status=409)
                pending = _unpaid_order_count()
                if pending:
                    return JsonResponse({"error": f"No se puede cerrar: hay {pending} pedido(s) con saldo pendiente. Cóbralos o anúlalos primero."}, status=409)
                current.expected_cash = _cash_expected(current)
                current.counted_cash = _cash_money(payload.get("countedCash"))
                current.closed_at = timezone.now()
                current.expenses_total, current.product_cost_total = _cash_operating_totals(current, current.closed_at)
                current.closed_by = request.user
                current.is_open = False
                current.save(update_fields=["expected_cash", "counted_cash", "closed_at", "closed_by", "is_open", "expenses_total", "product_cost_total"])
            else:
                raise ValueError("Selecciona una acción válida para la caja.")
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"session": _cash_session_json(current, request)})


def _has_pending_payment_request(order):
    session_ids = TableSession.objects.filter(
        access__floor_id=order.floor_id,
        access__table_id=order.table_id,
    ).values_list("pk", flat=True)
    order_id = str(order.pk)
    return any(
        any(str(allocation.get("orderId", "")) == order_id for allocation in payment_request.allocations)
        for payment_request in PaymentRequest.objects.filter(
            session_id__in=session_ids,
            status=PaymentRequest.Status.PENDING,
        ).only("allocations")
    )


def _pricing_settings():
    profile = BusinessProfile.get_current()
    return {
        "taxEnabled": profile.tax_enabled,
        "taxRate": float(profile.tax_rate),
        "serviceChargeEnabled": profile.service_charge_enabled,
        "serviceChargeRate": float(profile.service_charge_rate),
    }


def _item_action_qr(item, target_status):
    qr_fields = {
        OrderItem.Status.COOKING: "prepare_qr_token",
        OrderItem.Status.READY: "ready_qr_token",
    }
    field_name = qr_fields.get(target_status)
    if field_name is None:
        raise ValueError("El estado no tiene un código QR de comanda.")
    payload = {"itemId": item.pk, "status": target_status}
    token = getattr(item, field_name)
    if token:
        try:
            if signing.loads(
                token,
                salt="orders.item-action-qr",
                max_age=ITEM_ACTION_QR_MAX_AGE,
            ) == payload:
                return token
        except signing.BadSignature:
            pass
    token = signing.dumps(payload, salt="orders.item-action-qr", compress=True)
    setattr(item, field_name, token)
    item.save(update_fields=[field_name])
    return token


def _display_user(user):
    if user is None:
        return None
    return user.get_full_name().strip() or user.get_username()


def _serialize_order(order, paid_by_order, kitchen_only=False, include_item_qr=False, include_history=False):
    items = list(order.items.all())
    if kitchen_only:
        items = [
            item for item in items
            if item.fulfillment == OrderItem.Fulfillment.KITCHEN
            and item.approval_status == OrderItem.ApprovalStatus.APPROVED
        ]
        amounts = {
            "subtotal": Decimal("0.00"),
            "taxRate": Decimal("0.00"),
            "taxAmount": Decimal("0.00"),
            "serviceChargeRate": Decimal("0.00"),
            "serviceChargeAmount": Decimal("0.00"),
            "total": Decimal("0.00"),
        }
    else:
        amounts = _order_amounts(order, items)
    total = amounts["total"]
    paid = Decimal("0.00") if kitchen_only else min(total, paid_by_order.get(str(order.pk), Decimal("0.00")))
    return {
        "id": str(order.pk),
        "floorId": order.floor_id,
        "floorName": order.floor_name,
        "tableId": order.table_id,
        "tableName": order.table_name,
        "orderType": order.order_type,
        "seatIndex": order.seat_index,
        "sessionId": str(order.session_id) if order.session_id else None,
        "sessionStatus": order.session.status if order.session_id else None,
        "isApproved": order.is_approved,
        "customer": order.customer,
        "createdAt": order.created_at.isoformat(),
        "isVoided": order.is_voided,
        "subtotal": float(amounts["subtotal"]),
        "taxRate": float(amounts["taxRate"]),
        "taxAmount": float(amounts["taxAmount"]),
        "serviceChargeRate": float(amounts["serviceChargeRate"]),
        "serviceChargeAmount": float(amounts["serviceChargeAmount"]),
        "total": float(total),
        "paid": float(paid),
        "balanceDue": float(total - paid),
        "items": [
            {
                "id": str(item.pk),
                "productId": str(item.product_id or ""),
                "name": item.name,
                "quantity": item.quantity,
                "unitPrice": 0.0 if kitchen_only else float(item.unit_price),
                "originalUnitPrice": 0.0 if kitchen_only else float(item.original_unit_price or item.unit_price),
                "discountAmount": 0.0 if kitchen_only else float(item.discount_amount),
                "fulfillment": item.fulfillment,
                "status": item.status,
                "approvalStatus": item.approval_status,
                "approvalReason": item.approval_reason,
                "readySource": item.ready_source or None,
                "readyBy": (
                    item.ready_by.get_full_name().strip() or item.ready_by.get_username()
                    if item.ready_by_id
                    else None
                ),
                "readyAt": item.ready_at.isoformat() if item.ready_at else None,
                "recentPreparationChange": bool(
                    item.preparation_changed_at
                    and item.preparation_changed_at >= timezone.now() - timedelta(seconds=20)
                ),
                **({
                    "reviewedAt": item.reviewed_at.isoformat() if item.reviewed_at else None,
                    "reviewedBy": _display_user(item.reviewed_by) if item.reviewed_by_id else None,
                    "deliveredAt": item.delivered_at.isoformat() if item.delivered_at else None,
                    "deliveredBy": _display_user(item.delivered_by) if item.delivered_by_id else None,
                } if include_history else {}),
                **({
                    "prepareQrToken": _item_action_qr(item, OrderItem.Status.COOKING),
                    "readyQrToken": _item_action_qr(item, OrderItem.Status.READY),
                } if include_item_qr and item.fulfillment == OrderItem.Fulfillment.KITCHEN else {}),
            }
            for item in items
        ],
    }


def _serialize_order_lifecycle(order, payments, payment_requests):
    session = order.session if order.session_id else None
    qr_request = None
    waiter_calls = []
    if session:
        qr_request = {
            "requestedAt": session.opened_at.isoformat(),
            "customerName": session.guest_name or order.customer,
            "approvedAt": session.approval_reviewed_at.isoformat() if session.approval_reviewed_at else None,
            "approvedBy": _display_user(session.approval_reviewed_by) if session.approval_reviewed_by_id else None,
            "closedAt": session.closed_at.isoformat() if session.closed_at else None,
            "closedBy": _display_user(session.closed_by) if session.closed_by_id else None,
        }
        waiter_calls = [
            {
                "requestedAt": call.created_at.isoformat(),
                "callerName": call.caller_name,
                "status": call.status,
                "attendedAt": call.attended_at.isoformat() if call.attended_at else None,
                "attendedBy": _display_user(call.attended_by) if call.attended_by_id else None,
            }
            for call in session.waiter_calls.select_related("attended_by").all()
        ]

    order_id = str(order.pk)
    serialized_payments = []
    for payment in payments:
        allocated_amount = sum(
            (
                Decimal(str(allocation["amount"]))
                for allocation in payment.allocations
                if str(allocation.get("orderId", "")) == order_id
            ),
            Decimal("0.00"),
        )
        if allocated_amount <= 0:
            continue
        payment_request = payment_requests.get(payment.pk)
        serialized_payments.append({
            "id": payment.pk,
            "amount": float(allocated_amount),
            "method": payment.method,
            "paidAt": payment.created_at.isoformat(),
            "recordedBy": _display_user(payment.recorded_by) if payment.recorded_by_id else None,
            "reviewedAt": (
                payment_request.reviewed_at.isoformat()
                if payment_request and payment_request.reviewed_at
                else None
            ),
            "reviewedBy": (
                _display_user(payment_request.reviewed_by)
                if payment_request and payment_request.reviewed_by_id
                else None
            ),
        })

    return {
        "qrRequest": qr_request,
        "orderRequestedAt": order.created_at.isoformat(),
        "orderApprovedAt": order.approved_at.isoformat() if order.approved_at else None,
        "orderApprovedBy": _display_user(order.approved_by) if order.approved_by_id else None,
        "payments": serialized_payments,
        "waiterCalls": waiter_calls,
    }


def _orders_for_table(
    floor_id,
    table_id,
    session=None,
    kitchen_only=False,
    active_sessions_only=False,
    active_orders_only=False,
    unpaid_only=False,
    include_item_qr=False,
):
    queryset = Order.objects.filter(floor_id=floor_id, table_id=table_id, is_voided=False)
    if session is not None:
        queryset = queryset.filter(session=session)
    if active_sessions_only:
        queryset = queryset.filter(session__status=TableSession.Status.OPEN)
    if active_orders_only:
        queryset = _active_table_order_queryset(queryset)
    if kitchen_only:
        queryset = queryset.filter(
            items__approval_status=OrderItem.ApprovalStatus.APPROVED,
        ).distinct()
    orders = list(queryset.select_related("session").prefetch_related("items").order_by("created_at"))
    paid = _paid_by_order(floor_id, table_id)
    if active_orders_only:
        orders = [order for order in orders if not _is_fulfilled_and_paid(order, paid)]
    serialized = [
        _serialize_order(order, paid, kitchen_only=kitchen_only, include_item_qr=include_item_qr)
        for order in orders
    ]
    if kitchen_only:
        serialized = [order for order in serialized if order["items"]]
    if unpaid_only:
        serialized = [
            order for order in serialized
            if order["balanceDue"] > 0
            or any(item["approvalStatus"] == OrderItem.ApprovalStatus.REJECTED for item in order["items"])
        ]
    return serialized


def _active_table_order_queryset(queryset):
    return queryset.filter(
        Q(session__status=TableSession.Status.OPEN)
        | Q(session__isnull=True, created_at__date=timezone.localdate())
    )


def _is_fulfilled_and_paid(order, paid):
    items = list(order.items.all())
    chargeable_items = [
        item for item in items
        if item.approval_status != OrderItem.ApprovalStatus.REJECTED
    ]
    return (
        bool(items)
        and all(item.status == OrderItem.Status.DELIVERED for item in chargeable_items)
        and paid.get(str(order.pk), Decimal("0.00")) >= _order_amounts(order, items)["total"]
    )


def _expire_pending_payment_requests(session_ids, actor, closed_at, reason):
    PaymentRequest.objects.filter(
        session_id__in=session_ids,
        status=PaymentRequest.Status.PENDING,
    ).update(
        status=PaymentRequest.Status.REJECTED,
        reviewed_at=closed_at,
        reviewed_by=actor,
        rejection_reason=reason,
    )


@transaction.atomic
def _rollover_table_session_if_settled(floor_id, table_id, actor):
    open_sessions = list(
        TableSession.objects.select_for_update()
        .filter(
            access__floor_id=floor_id,
            access__table_id=table_id,
            status=TableSession.Status.OPEN,
        )
        .select_related("access")
    )
    if not open_sessions:
        return False

    session_ids = [session.pk for session in open_sessions]
    orders = list(
        Order.objects.select_for_update()
        .filter(floor_id=floor_id, table_id=table_id, is_voided=False)
        .filter(
            Q(session_id__in=session_ids)
            | Q(session__isnull=True, created_at__date=timezone.localdate())
        )
        .prefetch_related("items")
    )
    if not orders:
        return False

    paid = _paid_by_order(floor_id, table_id)
    table_settled = all(_is_fulfilled_and_paid(order, paid) for order in orders)
    if table_settled:
        settled_sessions = [
            session for session in open_sessions
            if any(order.session_id == session.pk for order in orders)
            or (not session.guest_name and not session.guest_clients.exists())
        ]
    else:
        pending_request_sessions = set(
            PaymentRequest.objects.filter(
                session_id__in=session_ids,
                status=PaymentRequest.Status.PENDING,
            ).values_list("session_id", flat=True)
        )
        settled_sessions = [
            session for session in open_sessions
            if session.pk not in pending_request_sessions
            and any(order.session_id == session.pk for order in orders)
            and all(_is_fulfilled_and_paid(order, paid) for order in orders if order.session_id == session.pk)
        ]
    if not settled_sessions:
        return False

    closed_at = timezone.now()
    session_ids = [session.pk for session in settled_sessions]
    TableSession.objects.filter(pk__in=session_ids).update(
        status=TableSession.Status.CLOSED,
        closed_at=closed_at,
        closed_by=actor,
    )
    WaiterCall.objects.filter(
        session_id__in=session_ids,
        status=WaiterCall.Status.PENDING,
    ).update(status=WaiterCall.Status.EXPIRED)
    _expire_pending_payment_requests(
        session_ids,
        actor,
        closed_at,
        "La cuenta se pagó y la sesión se reinició antes de revisar esta solicitud.",
    )
    for access in TableAccess.objects.select_for_update().filter(
        pk__in=[session.access_id for session in settled_sessions], enabled=True,
    ):
        TableSession.objects.get_or_create(
            access=access,
            status=TableSession.Status.OPEN,
        )
    return True


def _receipt_json(receipt):
    payment = receipt.payment
    return {
        "id": receipt.pk,
        "number": receipt.number,
        "createdAt": receipt.created_at.isoformat(),
        "isFinal": receipt.is_final,
        "amount": float(payment.amount),
        "method": payment.method,
        "customer": payment.customer,
        "snapshot": receipt.snapshot,
    }


def _create_payment_receipt(payment):
    order_ids = {
        str(allocation.get("orderId", ""))
        for allocation in payment.allocations
        if allocation.get("orderId")
    }
    orders = list(
        Order.objects.filter(pk__in=order_ids)
        .prefetch_related("items")
        .order_by("created_at")
    )
    if not orders:
        raise ValueError("No se pudo guardar el comprobante porque no se encontraron los pedidos del pago.")
    order_ids = {str(order.pk) for order in orders}
    paid_by_order = _paid_by_order(payment.floor_id, payment.table_id)
    order_amounts = {str(order.pk): _order_amounts(order) for order in orders}
    is_final = all(
        order_amounts[order_id]["total"] <= paid_by_order.get(order_id, Decimal("0.00"))
        for order_id in order_ids
    )
    payment_history = []
    payments = Payment.objects.filter(floor_id=payment.floor_id, table_id=payment.table_id).order_by("created_at")
    for past_payment in payments:
        allocated_amount = sum(
            (
                Decimal(str(allocation["amount"]))
                for allocation in past_payment.allocations
                if str(allocation.get("orderId", "")) in order_ids
            ),
            Decimal("0.00"),
        )
        if allocated_amount:
            payment_history.append({
                "method": past_payment.method,
                "customer": past_payment.customer,
                "amount": str(allocated_amount.quantize(Decimal("0.01"))),
                "details": past_payment.details,
                "createdAt": past_payment.created_at.isoformat(),
            })
    order_snapshots = []
    for order in orders:
        amounts = order_amounts[str(order.pk)]
        order_snapshots.append({
            "id": str(order.pk),
            "customer": order.customer,
            "tableName": order.table_name,
            "seatIndex": order.seat_index,
            "createdAt": order.created_at.isoformat(),
            "subtotal": str(amounts["subtotal"]),
            "taxRate": str(amounts["taxRate"]),
            "taxAmount": str(amounts["taxAmount"]),
            "serviceChargeRate": str(amounts["serviceChargeRate"]),
            "serviceChargeAmount": str(amounts["serviceChargeAmount"]),
            "total": str(amounts["total"]),
            "items": [
                {
                    "name": item.name,
                    "quantity": item.quantity,
                    "unitPrice": str(item.unit_price),
                    "lineTotal": str(item.unit_price * item.quantity),
                }
                for item in order.items.all()
                if item.approval_status != OrderItem.ApprovalStatus.REJECTED
            ],
        })
    total = sum((amount["total"] for amount in order_amounts.values()), Decimal("0.00"))
    paid = sum((paid_by_order.get(order_id, Decimal("0.00")) for order_id in order_ids), Decimal("0.00"))
    profile = BusinessProfile.get_current()
    snapshot = {
        "documentTitle": "Comprobante de venta" if is_final else "Comprobante de abono",
        "fiscalNotice": "Comprobante interno no fiscal; no sustituye la factura electrónica de Hacienda.",
        "issuedAt": payment.created_at.isoformat(),
        "location": {
            "floorName": orders[0].floor_name,
            "tableName": orders[0].table_name,
        },
        "exchangeRate": {
            "usdToCrc": str(profile.usd_exchange_rate) if profile.usd_exchange_rate is not None else None,
            "source": profile.exchange_rate_source,
            "updatedAt": profile.exchange_rate_updated_at.isoformat() if profile.exchange_rate_updated_at else None,
        },
        "business": {
            "name": profile.name,
            "cedulaJuridica": profile.cedula_juridica,
            "address": profile.address,
            "phone": profile.phone,
            "email": profile.email,
            "logoUrl": profile.logo.url if profile.logo else "",
        },
        "tableName": orders[0].table_name,
        "orders": order_snapshots,
        "payments": payment_history,
        "summary": {
            "subtotal": str(sum((amount["subtotal"] for amount in order_amounts.values()), Decimal("0.00"))),
            "taxAmount": str(sum((amount["taxAmount"] for amount in order_amounts.values()), Decimal("0.00"))),
            "serviceChargeAmount": str(sum((amount["serviceChargeAmount"] for amount in order_amounts.values()), Decimal("0.00"))),
            "total": str(total),
            "paid": str(paid),
            "balanceDue": str(max(Decimal("0.00"), total - paid)),
        },
        "paperWidth": profile.receipt_paper_width,
        "footer": profile.receipt_footer,
    }
    receipt = PaymentReceipt.objects.create(payment=payment, snapshot=snapshot, is_final=is_final)
    return _receipt_json(receipt)


def _resolve_orderable(floor_id, table_id):
    configuration = FloorPlanConfiguration.get_current()
    floor = next((item for item in configuration.floors if item["id"] == floor_id), None)
    if not floor:
        raise ValueError("El piso o la mesa seleccionados ya no existen.")
    table = next((item for item in floor["tables"] if item["id"] == table_id), None)
    if table:
        return floor, {
            "name": table["name"],
            "seats": table["seats"],
            "isBarChair": False,
            "qrEnabled": True,
        }
    bar = floor.get("bar")
    if bar:
        chairs = bar.get("chairs", [])
        chair_index = next((index for index, chair in enumerate(chairs) if chair["id"] == table_id), None)
        if chair_index is not None:
            chair = chairs[chair_index]
            return floor, {
                "name": f'{bar["name"]} · Silla {chair_index + 1}',
                "seats": 0,
                "isBarChair": True,
                "qrEnabled": chair["qrEnabled"],
            }
    loose_chairs = floor.get("looseChairs", [])
    loose_chair_index = next(
        (index for index, chair in enumerate(loose_chairs) if chair["id"] == table_id),
        None,
    )
    if loose_chair_index is not None:
        chair = loose_chairs[loose_chair_index]
        return floor, {
            "name": f'Silla independiente {loose_chair_index + 1}',
            "seats": 0,
            "isBarChair": False,
            "isIndependentChair": True,
            "qrEnabled": chair.get("qrEnabled", True),
        }
    raise ValueError("El piso o la mesa seleccionados ya no existen.")


def _reserve_daily_product_stock(product, quantity, business_date):
    existing_quantity = OrderItem.objects.filter(
        product=product,
        order__created_at__date=business_date,
        order__is_voided=False,
    ).exclude(
        approval_status=OrderItem.ApprovalStatus.REJECTED,
    ).aggregate(total=Sum("quantity"))["total"] or 0
    stock, _created = DailyProductStock.objects.get_or_create(
        product=product,
        business_date=business_date,
        defaults={"reserved_quantity": existing_quantity},
    )
    stock_query = DailyProductStock.objects.filter(pk=stock.pk)
    if product.daily_limit is None:
        updated = stock_query.update(reserved_quantity=F("reserved_quantity") + quantity)
    else:
        updated = stock_query.filter(
            reserved_quantity__lte=product.daily_limit - quantity,
        ).update(reserved_quantity=F("reserved_quantity") + quantity)
    if updated != 1:
        if product.daily_limit is None:
            raise RuntimeError("No se pudo actualizar la disponibilidad diaria del producto.")
        stock.refresh_from_db()
        remaining = max(0, product.daily_limit - stock.reserved_quantity)
        raise ValueError(
            f"{product.name} no tiene suficientes unidades para hoy. Quedan {remaining}; "
            "actualiza el menú antes de continuar."
        )


def _release_daily_product_stock(item):
    if not item.daily_stock_reserved:
        return
    if item.product_id and item.daily_stock_date and item.daily_stock_quantity:
        updated = DailyProductStock.objects.filter(
            product_id=item.product_id,
            business_date=item.daily_stock_date,
            reserved_quantity__gte=item.daily_stock_quantity,
        ).update(
            reserved_quantity=F("reserved_quantity") - item.daily_stock_quantity,
        )
        if updated != 1:
            raise RuntimeError("No se pudo devolver la cantidad diaria reservada del producto.")
    item.daily_stock_reserved = False
    item.save(update_fields=["daily_stock_reserved"])


def _resize_daily_product_stock_reservation(item, new_quantity):
    if not item.daily_stock_reserved or not item.daily_stock_date:
        return
    quantity_change = new_quantity - item.daily_stock_quantity
    if not quantity_change:
        return
    if item.product_id is None:
        item.daily_stock_reserved = False
        item.save(update_fields=["daily_stock_reserved"])
        return
    stock_query = DailyProductStock.objects.filter(
        product_id=item.product_id,
        business_date=item.daily_stock_date,
    )
    if quantity_change > 0:
        product = item.product
        if product.daily_limit is not None and item.daily_stock_date == timezone.localdate():
            updated = stock_query.filter(
                reserved_quantity__lte=product.daily_limit - quantity_change,
            ).update(reserved_quantity=F("reserved_quantity") + quantity_change)
            if updated != 1:
                stock = DailyProductStock.objects.get(
                    product_id=item.product_id,
                    business_date=item.daily_stock_date,
                )
                remaining = max(0, product.daily_limit - stock.reserved_quantity)
                raise ValueError(
                    f"{product.name} no tiene suficientes unidades para hoy. Quedan {remaining}."
                )
        else:
            updated = stock_query.update(reserved_quantity=F("reserved_quantity") + quantity_change)
            if updated != 1:
                raise RuntimeError("No se pudo ajustar la cantidad diaria reservada del producto.")
    else:
        updated = stock_query.filter(
            reserved_quantity__gte=-quantity_change,
        ).update(
            reserved_quantity=F("reserved_quantity") + quantity_change,
        )
        if updated != 1:
            raise RuntimeError("No se pudo ajustar la cantidad diaria reservada del producto.")
    item.daily_stock_quantity = new_quantity
    item.save(update_fields=["daily_stock_quantity"])


def _create_order(
    payload,
    session=None,
    guest_client_id=None,
    order_type=Order.Type.TABLE,
    approved=True,
    approved_by=None,
    attach_session=True,
):
    floor_id = payload.get("floorId")
    floor_name = payload.get("floorName")
    table_name = payload.get("tableName")
    customer = payload.get("customer")
    table_id = payload.get("tableId")
    seat_index = payload.get("seatIndex")
    lines = payload.get("items")
    if order_type == Order.Type.COUNTER:
        floor_id, floor_name, table_id, table_name, seat_index = "mostrador", "Mostrador", 0, "Mostrador", None
    else:
        if not isinstance(floor_id, str) or not floor_id.strip() or len(floor_id) > 64:
            raise ValueError("El piso seleccionado no es válido.")
        if not isinstance(floor_name, str) or not floor_name.strip() or len(floor_name) > 100:
            raise ValueError("El nombre del piso no es válido.")
        if type(table_id) is not int or table_id < 1:
            raise ValueError("Selecciona una mesa válida.")
        if seat_index is not None and (type(seat_index) is not int or not 0 <= seat_index <= 9):
            raise ValueError("Selecciona una silla válida.")
    if not isinstance(customer, str) or not customer.strip() or len(customer.strip()) > 80:
        raise ValueError("Escribe el nombre del comensal.")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 30:
        raise ValueError("Agrega entre 1 y 30 productos al pedido.")
    quantities = {}
    for line in lines:
        if not isinstance(line, dict) or set(line) != {"productId", "quantity"}:
            raise ValueError("Uno de los productos del pedido no es válido.")
        try:
            product_id = int(line["productId"])
        except (TypeError, ValueError):
            raise ValueError("Uno de los productos del pedido no es válido.") from None
        quantity = line["quantity"]
        if type(quantity) is not int or not 1 <= quantity <= 30:
            raise ValueError("Cada producto debe tener una cantidad entre 1 y 30.")
        quantities[product_id] = quantities.get(product_id, 0) + quantity
    if any(quantity > 30 for quantity in quantities.values()):
        raise ValueError("Cada producto debe tener una cantidad máxima de 30.")
    if order_type != Order.Type.COUNTER:
        floor, table = _resolve_orderable(floor_id, table_id)
        floor_id, floor_name, table_name = floor["id"], floor["name"], table["name"]
        if seat_index is not None and seat_index >= table["seats"]:
            raise ValueError("La silla seleccionada no existe en esta mesa.")
        if session is None and attach_session:
            session = TableSession.objects.filter(
                access__floor_id=floor_id,
                access__table_id=table_id,
                access__seat_index=seat_index,
                status=TableSession.Status.OPEN,
            ).first()
            if session is None and seat_index is not None:
                session = TableSession.objects.filter(
                    access__floor_id=floor_id,
                    access__table_id=table_id,
                    access__seat_index__isnull=True,
                    status=TableSession.Status.OPEN,
                ).first()
    profile = BusinessProfile.get_current()
    with transaction.atomic():
        _lock_cash_register()
        products = {
            product.pk: product
            for product in MenuProduct.objects.select_for_update()
            .select_related("discount_schedule")
            .prefetch_related("recipe_lines__ingredient")
            .filter(pk__in=quantities, available=True)
            .order_by("pk")
        }
        if len(products) != len(quantities):
            raise ValueError("Un producto ya no está disponible. Actualiza el menú e inténtalo de nuevo.")
        required = {}
        for product_id, product in products.items():
            for line in product.recipe_lines.all():
                required[line.ingredient_id] = required.get(line.ingredient_id, Decimal("0")) + line.quantity_per_item * quantities[product_id]
        ingredients = {
            ingredient.pk: ingredient
            for ingredient in Ingredient.objects.select_for_update().filter(pk__in=required).order_by("pk")
        }
        expired = _expired_inventory_balances(required)
        if expired:
            balances = {
                row["ingredient_id"]: row["balance"] or Decimal("0")
                for row in InventoryMovement.objects.filter(ingredient_id__in=expired)
                .values("ingredient_id").annotate(balance=Sum("quantity_change"))
            }
            for ingredient_id, expired_quantity in expired.items():
                if required[ingredient_id] > max(Decimal("0"), balances.get(ingredient_id, Decimal("0")) - expired_quantity):
                    raise ValueError(f"No hay suficiente {ingredients[ingredient_id].name} sin vencer para este pedido.")
        business_date = timezone.localdate()
        for product_id, quantity in sorted(quantities.items()):
            _reserve_daily_product_stock(products[product_id], quantity, business_date)
        order = Order.objects.create(
            floor_id=floor_id.strip(),
            floor_name=floor_name,
            table_id=table_id,
            table_name=table_name,
            order_type=order_type,
            seat_index=seat_index,
            customer=customer.strip(),
            client_id=guest_client_id,
            tax_rate=profile.tax_rate if profile.tax_enabled else Decimal("0.00"),
            service_charge_rate=(
                profile.service_charge_rate if profile.service_charge_enabled else Decimal("0.00")
            ),
            session=session,
            is_approved=approved,
            approved_at=timezone.now() if approved else None,
            approved_by=approved_by if approved else None,
        )
        ordered_at = timezone.now()
        items = []
        for product_id, product in products.items():
            try:
                discount = product.discount_schedule
            except ProductDiscount.DoesNotExist:
                discount = None
            unit_price, discount_amount = effective_price(product, discount, ordered_at)
            items.append(OrderItem(
                order=order,
                product=product,
                daily_stock_date=business_date,
                daily_stock_quantity=quantities[product_id],
                daily_stock_reserved=True,
                name=product.name,
                quantity=quantities[product_id],
                unit_price=unit_price,
                original_unit_price=product.price,
                discount_amount=discount_amount,
                inventory_recipe_snapshot=[{
                    "ingredientId": str(line.ingredient_id),
                    "name": line.ingredient.name,
                    "quantity": str(line.quantity_per_item),
                    "unit": line.ingredient.base_unit,
                    "unitCost": str(line.ingredient.average_unit_cost),
                } for line in product.recipe_lines.all()],
                fulfillment=product.fulfillment,
                approval_status=(
                    OrderItem.ApprovalStatus.APPROVED
                    if approved
                    else OrderItem.ApprovalStatus.PENDING
                ),
                status=(
                    OrderItem.Status.PENDING
                    if product.fulfillment == MenuProduct.Fulfillment.KITCHEN
                    else OrderItem.Status.WAITING_WAITER
                ),
            ))
        OrderItem.objects.bulk_create(items)
    order = Order.objects.prefetch_related("items").get(pk=order.pk)
    return _serialize_order(order, {})


def _validate_payment_details(method, details, amount, require_cash_received=False):
    if not isinstance(details, dict):
        raise ValueError("Los datos del pago no son válidos.")
    if method == Payment.Method.CASH:
        if require_cash_received and "amountReceived" not in details:
            raise ValueError("Indica el efectivo recibido para calcular el cambio.")
        received_value = details.get("amountReceived", str(amount))
        try:
            if isinstance(received_value, bool):
                raise ValueError
            received = Decimal(str(received_value))
            if not received.is_finite() or received > Decimal("99999999.99") or received != received.quantize(Decimal("0.01")):
                raise ValueError
        except (InvalidOperation, TypeError, ValueError):
            raise ValueError("El efectivo recibido no es válido.") from None
        if received < amount:
            raise ValueError("El efectivo recibido debe cubrir el monto del pago.")
        return {
            "amountReceived": str(received.quantize(Decimal("0.01"))),
            "change": str((received - amount).quantize(Decimal("0.01"))),
        }
    if method == Payment.Method.SINPE:
        reference = details.get("reference")
        phone = details.get("payerPhone")
        if not isinstance(reference, str) or not reference.strip() or len(reference.strip()) > 80:
            raise ValueError("Escribe la referencia del comprobante SINPE.")
        if not isinstance(phone, str) or not 8 <= len(phone.strip()) <= 24:
            raise ValueError("Escribe el teléfono de quien envió el SINPE.")
        return {"reference": reference.strip(), "payerPhone": phone.strip()}
    if method == Payment.Method.CARD:
        reference = details.get("reference")
        brand = details.get("brand")
        last_four = details.get("lastFour", "")
        if not isinstance(reference, str) or not reference.strip() or len(reference.strip()) > 80:
            raise ValueError("Escribe la referencia o autorización del datáfono.")
        if not isinstance(brand, str) or brand not in {"visa", "mastercard", "amex", "other"}:
            raise ValueError("Selecciona la marca de la tarjeta.")
        if not isinstance(last_four, str) or (last_four and (len(last_four) != 4 or not last_four.isdigit())):
            raise ValueError("Los últimos cuatro dígitos deben ser números.")
        return {"reference": reference.strip(), "brand": brand, "lastFour": last_four}
    if method == Payment.Method.OTHER and not require_cash_received:
        return {}
    raise ValueError("Selecciona un método de pago válido.")


def _payment_request_body(request):
    if request.content_type and request.content_type.startswith("multipart/form-data"):
        return request.POST.dict(), request.FILES.get("proof")
    return _json_body(request), None


def _save_payment_proof(upload, request_id, table_id):
    if upload is None:
        raise ValueError("Adjunta la captura del pago SINPE.")
    if upload.size > MAX_PAYMENT_PROOF_BYTES:
        raise ValueError("La captura debe pesar 5 MB o menos.")
    try:
        with Image.open(upload) as image:
            image_format = image.format
            if image_format not in PAYMENT_PROOF_FORMATS:
                raise ValueError("La captura debe ser una imagen PNG, JPEG o WEBP.")
            if image.width > 6000 or image.height > 6000 or image.width * image.height > 30_000_000:
                raise ValueError("La captura tiene dimensiones demasiado grandes.")
            image.load()
            normalized = image.convert("RGB")
            output = BytesIO()
            normalized.save(output, format=image_format, optimize=True)
    except ValueError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise ValueError("No se pudo leer la captura. Selecciona una imagen válida.") from None

    content = output.getvalue()
    if not content or len(content) > MAX_PAYMENT_PROOF_BYTES:
        raise ValueError("La captura procesada supera el límite permitido.")
    root = Path(settings.PRIVATE_UPLOAD_ROOT)
    folder = Path(timezone.localdate().strftime("%Y/%m/%d")) / f"table-{table_id}"
    extension = PAYMENT_PROOF_FORMATS[image_format]
    relative_path = folder / f"SINPE-{request_id.hex.upper()}.{extension}"
    destination = root / relative_path
    temporary = destination.with_name(destination.name + ".tmp")
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary.write_bytes(content)
        temporary.replace(destination)
    except OSError:
        temporary.unlink(missing_ok=True)
        raise ValueError("No se pudo guardar la captura en esta computadora.") from None
    return relative_path.as_posix()


def _serialize_payment_request(payment_request):
    access = payment_request.session.access
    return {
        "id": str(payment_request.pk),
        "folio": payment_request.folio,
        "floorId": access.floor_id,
        "tableId": access.table_id,
        "seatIndex": access.seat_index,
        "floorName": payment_request.floor_name,
        "tableName": payment_request.table_name,
        "scope": payment_request.scope,
        "customer": payment_request.customer,
        "method": payment_request.method,
        "amount": float(payment_request.amount),
        "allocations": payment_request.allocations,
        "details": payment_request.details,
        "cashDetails": (
            payment_request.payment.details
            if payment_request.payment_id and payment_request.method == Payment.Method.CASH
            else None
        ),
        "status": payment_request.status,
        "proofAvailable": bool(payment_request.proof_path),
        "createdAt": payment_request.created_at.isoformat(),
        "reviewedAt": payment_request.reviewed_at.isoformat() if payment_request.reviewed_at else None,
        "rejectionReason": payment_request.rejection_reason,
    }


def _private_proof_file(payment_request):
    root = Path(settings.PRIVATE_UPLOAD_ROOT).resolve()
    proof_path = (root / payment_request.proof_path).resolve()
    try:
        proof_path.relative_to(root)
    except ValueError:
        return None
    return proof_path if proof_path.is_file() else None


@require_http_methods(["GET", "POST"])
@csrf_protect
def orders(request):
    if request.method == "GET":
        can_view_orders = _allowed(request, "view_orders")
        can_view_kitchen = _allowed(request, "view_kitchen")
        if not can_view_orders and not can_view_kitchen:
            status = 401 if not request.user.is_authenticated else 403
            return JsonResponse({"error": "No tienes permiso para ver los pedidos."}, status=status)
        kitchen_only = can_view_kitchen and not can_view_orders
        found = list(
            _active_table_order_queryset(Order.objects.filter(is_voided=False))
            .order_by()
            .values_list("floor_id", "table_id")
            .distinct()
        )
        result = []
        for floor_id, table_id in found:
            result.extend(_orders_for_table(
                floor_id,
                table_id,
                kitchen_only=kitchen_only,
                active_orders_only=True,
                include_item_qr=can_view_kitchen,
            ))
        response = {"orders": sorted(result, key=lambda order: order["createdAt"], reverse=True)}
        if can_view_orders:
            response["floorOrderCounts"] = _active_floor_order_counts()
        return JsonResponse(response)
    if not _allowed(request, "manage_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para crear pedidos desde el dashboard."}, status=status)
    try:
        created = _create_order(_json_body(request), approved_by=request.user)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"order": created}, status=201)


@require_http_methods(["POST"])
@csrf_protect
def resolve_waiter_qr(request):
    if not _allowed(request, "manage_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para registrar pedidos."}, status=status)
    try:
        payload = _json_body(request)
        access, floor, location = _table_access_from_token(payload.get("qrToken"))
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    table_name = (
        f'{location["name"]} · Silla {access.seat_index + 1}'
        if access.seat_index is not None
        else location["name"]
    )
    return JsonResponse({
        "target": {
            "floorId": floor["id"],
            "floorName": floor["name"],
            "tableId": access.table_id,
            "tableName": table_name,
            "seatIndex": access.seat_index,
        },
    })


@require_http_methods(["POST"])
@csrf_protect
def waiter_guest_order(request):
    if not _allowed(request, "manage_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para registrar pedidos."}, status=status)
    try:
        payload = _json_body(request)
        password = payload.get("password")
        if not isinstance(password, str) or not password:
            raise ValueError("Confirma tu contraseña para registrar el pedido.")
        if not request.user.check_password(password):
            return JsonResponse({"error": "La contraseña no es correcta."}, status=403)
        access, floor, location = _table_access_from_token(payload.get("qrToken"))
        table_name = (
            f'{location["name"]} · Silla {access.seat_index + 1}'
            if access.seat_index is not None
            else location["name"]
        )
        order_payload = {
            "floorId": floor["id"],
            "floorName": floor["name"],
            "tableId": access.table_id,
            "tableName": table_name,
            "seatIndex": access.seat_index,
            "customer": payload.get("customer"),
            "items": payload.get("items"),
        }
        created = _create_order(
            order_payload,
            approved_by=request.user,
            attach_session=False,
        )
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"order": created}, status=201)


@require_http_methods(["POST"])
@csrf_protect
def order_action(request, order_id):
    if not _allowed(request, "manage_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar pedidos."}, status=status)
    try:
        payload = _json_body(request)
        action = payload.get("action")
        if action not in {"approve", "void", "approve_item", "reject_item"}:
            raise ValueError("Selecciona una acción válida para el pedido.")
        item_id = None
        if action in {"approve_item", "reject_item"}:
            raw_item_id = payload.get("itemId")
            if type(raw_item_id) is int and raw_item_id > 0:
                item_id = raw_item_id
            elif isinstance(raw_item_id, str) and raw_item_id.isdecimal():
                item_id = int(raw_item_id)
            else:
                raise ValueError("Selecciona un producto válido.")
        reason = payload.get("reason", "")
        if not isinstance(reason, str) or len(reason.strip()) > 240:
            raise ValueError("El motivo no puede superar 240 caracteres.")
        if action in {"void", "reject_item"} and not reason.strip():
            raise ValueError("Escribe el motivo del rechazo.")
        with transaction.atomic():
            _lock_cash_register()
            order = Order.objects.select_for_update().prefetch_related("items").get(pk=order_id)
            if order.is_voided:
                return JsonResponse({"error": "Este pedido ya fue anulado."}, status=409)
            if action in {"approve_item", "reject_item"}:
                item = OrderItem.objects.select_for_update().get(pk=item_id, order=order)
                if item.approval_status != OrderItem.ApprovalStatus.PENDING:
                    return JsonResponse({"error": "Este producto ya fue revisado."}, status=409)
                if action == "reject_item":
                    if _paid_by_order(order.floor_id, order.table_id).get(str(order.pk), Decimal("0.00")) > 0:
                        return JsonResponse({
                            "error": "Este pedido tiene pagos registrados y requiere un ajuste financiero trazable.",
                        }, status=409)
                    if _has_pending_payment_request(order):
                        return JsonResponse({
                            "error": "Este pedido tiene una solicitud de pago pendiente. Revísala antes de rechazar el producto.",
                        }, status=409)
                    _release_daily_product_stock(item)
                before_data = _order_audit_snapshot(order)
                item.approval_status = (
                    OrderItem.ApprovalStatus.APPROVED
                    if action == "approve_item"
                    else OrderItem.ApprovalStatus.REJECTED
                )
                item.approval_reason = reason.strip() if action == "reject_item" else ""
                item.reviewed_at = timezone.now()
                item.reviewed_by = request.user
                item.save(update_fields=[
                    "approval_status",
                    "approval_reason",
                    "reviewed_at",
                    "reviewed_by",
                ])
                order.is_approved = not OrderItem.objects.filter(
                    order=order,
                    approval_status=OrderItem.ApprovalStatus.PENDING,
                ).exists()
                order.approved_at = timezone.now() if order.is_approved else None
                order.approved_by = request.user if order.is_approved else None
                order.save(update_fields=["is_approved", "approved_at", "approved_by"])
                order._prefetched_objects_cache.pop("items", None)
                after_data = _order_audit_snapshot(order)
                audit_reason = (
                    reason.strip()
                    if action == "reject_item"
                    else f"Producto aprobado y enviado: {item.name}"
                )
                record_financial_audit(
                    request,
                    FinancialAuditEvent.EntityType.ORDER,
                    order.pk,
                    FinancialAuditEvent.Action.UPDATED,
                    audit_reason,
                    before_data,
                    after_data,
                )
                response = {
                    "orderId": str(order.pk),
                    "itemId": str(item.pk),
                    "approvalStatus": item.approval_status,
                    "orderApproved": order.is_approved,
                }
            elif action == "approve":
                pending_items = list(
                    OrderItem.objects.select_for_update().filter(
                        order=order,
                        approval_status=OrderItem.ApprovalStatus.PENDING,
                    )
                )
                if not pending_items:
                    return JsonResponse({"error": "Este pedido ya fue aprobado."}, status=409)
                reviewed_at = timezone.now()
                for item in pending_items:
                    item.approval_status = OrderItem.ApprovalStatus.APPROVED
                    item.reviewed_at = reviewed_at
                    item.reviewed_by = request.user
                    item.save(update_fields=["approval_status", "reviewed_at", "reviewed_by"])
                order.is_approved = True
                order.approved_at = reviewed_at
                order.approved_by = request.user
                order.save(update_fields=["is_approved", "approved_at", "approved_by"])
                response = {"approved": True, "orderId": str(order.pk)}
            else:
                if _paid_by_order(order.floor_id, order.table_id).get(str(order.pk), Decimal("0.00")) > 0:
                    return JsonResponse({
                        "error": "Este pedido tiene pagos registrados y requiere un ajuste financiero trazable.",
                    }, status=409)
                if _has_pending_payment_request(order):
                    return JsonResponse({
                        "error": "Este pedido tiene una solicitud de pago pendiente. Revísala antes de anularlo.",
                    }, status=409)
                for item in OrderItem.objects.select_for_update().filter(order=order):
                    _release_daily_product_stock(item)
                before_data = _order_audit_snapshot(order)
                order.is_voided = True
                order.voided_at = timezone.now()
                order.voided_by = request.user
                order.void_reason = reason.strip()
                order.save(update_fields=["is_voided", "voided_at", "voided_by", "void_reason"])
                record_financial_audit(
                    request,
                    FinancialAuditEvent.EntityType.ORDER,
                    order.pk,
                    FinancialAuditEvent.Action.VOIDED,
                    reason.strip(),
                    before_data,
                    {**before_data, "isVoided": True, "voidReason": reason.strip()},
                )
                response = {"voided": True, "orderId": str(order.pk)}
    except Order.DoesNotExist:
        return JsonResponse({"error": "No se encontró el pedido."}, status=404)
    except OrderItem.DoesNotExist:
        return JsonResponse({"error": "No se encontró el producto de este pedido."}, status=404)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse(response)


@require_http_methods(["POST"])
@csrf_protect
def scan_order_item_qr(request):
    if not _allowed(request, "manage_kitchen", "manage_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para actualizar la comanda."}, status=status)
    try:
        payload = _json_body(request)
        token = payload.get("token")
        if not isinstance(token, str) or not token:
            raise ValueError("No se encontró un código QR válido.")
        action = signing.loads(token, salt="orders.item-action-qr", max_age=ITEM_ACTION_QR_MAX_AGE)
        if not isinstance(action, dict):
            raise ValueError("El código QR no contiene una acción válida.")
        item_id = action.get("itemId")
        target_status = action.get("status")
        if target_status not in {OrderItem.Status.COOKING, OrderItem.Status.READY}:
            raise ValueError("El código QR no contiene una acción válida.")
        with transaction.atomic():
            item = OrderItem.objects.select_for_update().select_related("order").get(pk=item_id)
            if (
                item.fulfillment != OrderItem.Fulfillment.KITCHEN
                or item.approval_status != OrderItem.ApprovalStatus.APPROVED
                or item.order.is_voided
            ):
                return JsonResponse({"error": "Este producto no está disponible para la comanda."}, status=409)
            expected_status = (
                OrderItem.Status.PENDING
                if target_status == OrderItem.Status.COOKING
                else OrderItem.Status.COOKING
            )
            if item.status != expected_status:
                return JsonResponse({"error": "El estado del producto cambió. Actualiza la comanda."}, status=409)
            item.status = target_status
            item.preparation_changed_at = timezone.now()
            if target_status == OrderItem.Status.READY:
                item.ready_source = OrderItem.ReadySource.KITCHEN
                item.ready_by = request.user
                item.ready_at = timezone.now()
            else:
                item.ready_source = ""
                item.ready_by = None
                item.ready_at = None
            item.save(update_fields=[
                "status",
                "ready_source",
                "ready_by",
                "ready_at",
                "preparation_changed_at",
            ])
    except (ValueError, signing.BadSignature, signing.SignatureExpired) as error:
        return JsonResponse({"error": str(error) or "El código QR no es válido o ya venció."}, status=400)
    except OrderItem.DoesNotExist:
        return JsonResponse({"error": "No se encontró el producto de la comanda."}, status=404)
    return JsonResponse({"id": str(item.pk), "status": item.status})


def _order_audit_snapshot(order):
    amounts = _order_amounts(order)
    return {
        "customer": order.customer,
        "tableName": order.table_name,
        "createdAt": order.created_at.isoformat(),
        "isApproved": order.is_approved,
        "isVoided": order.is_voided,
        "subtotal": str(amounts["subtotal"]),
        "total": str(amounts["total"]),
        "items": [
            {
                "id": item.pk,
                "name": item.name,
                "quantity": item.quantity,
                "unitPrice": str(item.unit_price),
                "approvalStatus": item.approval_status,
                "approvalReason": item.approval_reason,
            }
            for item in order.items.order_by("pk")
        ],
    }


def _active_floor_order_counts():
    relevant_orders = _active_table_order_queryset(
        Order.objects.filter(order_type=Order.Type.TABLE)
    ).prefetch_related("items")
    counts = {}
    paid_by_table = {}
    for order in relevant_orders:
        table_key = (order.floor_id, order.table_id)
        if table_key not in paid_by_table:
            paid_by_table[table_key] = _paid_by_order(*table_key)
        if _is_fulfilled_and_paid(order, paid_by_table[table_key]):
            continue
        order_items = [
            item for item in order.items.all()
            if item.approval_status != OrderItem.ApprovalStatus.REJECTED
        ]
        if not order_items and not order.is_voided:
            continue
        key = (order.floor_id, order.table_id, order.seat_index)
        item = counts.setdefault(key, {
            "floorId": order.floor_id,
            "tableId": order.table_id,
            "seatIndex": order.seat_index,
            "pending": 0,
            "voided": 0,
            "delivered": 0,
        })
        if order.is_voided:
            item["voided"] += 1
            continue
        if order_items and all(order_item.status == OrderItem.Status.DELIVERED for order_item in order_items):
            item["delivered"] += 1
        else:
            item["pending"] += 1
    return list(counts.values())


@require_GET
@csrf_protect
def order_history(request):
    if not request.user.is_authenticated or not request.user.is_superuser:
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "Solo la cuenta propietaria puede consultar el historial de correcciones."}, status=status)
    raw_date = request.GET.get("date", "")
    try:
        selected_date = date.fromisoformat(raw_date)
    except ValueError:
        return JsonResponse({"error": "Selecciona un día válido para buscar pedidos."}, status=400)
    search = request.GET.get("search", "").strip()
    if len(search) > 100:
        return JsonResponse({"error": "La búsqueda no puede superar 100 caracteres."}, status=400)
    query = Order.objects.filter(created_at__date=selected_date).select_related(
        "session__approval_reviewed_by",
        "session__closed_by",
        "approved_by",
    ).prefetch_related(
        "items__reviewed_by",
        "items__ready_by",
        "items__delivered_by",
    )
    if search:
        from django.db.models import Q

        search_filter = (
            Q(customer__icontains=search)
            | Q(table_name__icontains=search)
            | Q(floor_name__icontains=search)
            | Q(items__name__icontains=search)
        )
        if search.isdecimal():
            search_filter |= Q(pk=int(search))
        query = query.filter(search_filter).distinct()
    history_orders = list(query.order_by("-created_at"))
    payments_by_table = {}
    paid_by_table = {}
    payment_ids = set()
    for order in history_orders:
        table_key = (order.floor_id, order.table_id)
        if table_key not in payments_by_table:
            payments_by_table[table_key] = list(
                Payment.objects.filter(floor_id=order.floor_id, table_id=order.table_id)
                .select_related("recorded_by")
            )
            paid_by_table[table_key] = {}
            for payment in payments_by_table[table_key]:
                payment_ids.add(payment.pk)
                for allocation in payment.allocations:
                    order_id = str(allocation.get("orderId", ""))
                    paid_by_table[table_key][order_id] = (
                        paid_by_table[table_key].get(order_id, Decimal("0.00"))
                        + Decimal(str(allocation["amount"]))
                    )
    payment_requests = {
        payment_request.payment_id: payment_request
        for payment_request in PaymentRequest.objects.filter(payment_id__in=payment_ids)
        .select_related("reviewed_by")
    }
    result = []
    for order in history_orders:
        serialized = _serialize_order(
            order,
            paid_by_table[(order.floor_id, order.table_id)],
            include_history=True,
        )
        serialized["lifecycle"] = _serialize_order_lifecycle(
            order,
            payments_by_table[(order.floor_id, order.table_id)],
            payment_requests,
        )
        result.append(serialized)
    return JsonResponse({"orders": result})


@require_http_methods(["PATCH", "DELETE"])
@csrf_protect
def order_history_detail(request, order_id):
    if not request.user.is_authenticated or not request.user.is_superuser:
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "Solo la cuenta propietaria puede corregir pedidos."}, status=status)
    try:
        with transaction.atomic():
            _lock_cash_register()
            order = Order.objects.select_for_update().prefetch_related("items").get(pk=order_id)
            if order.is_voided:
                return JsonResponse({"error": "Este pedido ya fue anulado."}, status=409)
            paid_amount = _paid_by_order(order.floor_id, order.table_id).get(str(order.pk), Decimal("0.00"))
            if paid_amount > 0:
                return JsonResponse({
                    "error": "Este pedido tiene pagos registrados y no se puede editar ni anular. Requiere un ajuste financiero trazable.",
                }, status=409)
            payload = _json_body(request)
            reason = payload.get("reason") if payload else None
            if not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 240:
                return JsonResponse({"error": "Escribe el motivo de la corrección (máximo 240 caracteres)."}, status=400)
            before_data = _order_audit_snapshot(order)
            if request.method == "DELETE":
                if set(payload) != {"reason"}:
                    return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
                for item in OrderItem.objects.select_for_update().filter(order=order):
                    _release_daily_product_stock(item)
                order.is_voided = True
                order.voided_at = timezone.now()
                order.voided_by = request.user
                order.void_reason = reason.strip()
                order.save(update_fields=["is_voided", "voided_at", "voided_by", "void_reason"])
                after_data = {**before_data, "isVoided": True}
                action = FinancialAuditEvent.Action.VOIDED
            else:
                if set(payload) - {"reason", "customer", "items"}:
                    return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
                new_customer = None
                if "customer" in payload:
                    new_customer = payload["customer"]
                    if not isinstance(new_customer, str) or not new_customer.strip() or len(new_customer.strip()) > 80:
                        return JsonResponse({"error": "Escribe un nombre de cliente válido."}, status=400)
                    new_customer = new_customer.strip()
                if "items" in payload:
                    items = payload["items"]
                    if not isinstance(items, list) or not items or len(items) > 100:
                        return JsonResponse({"error": "Conserva al menos un producto y revisa las líneas del pedido."}, status=400)
                    existing = {str(item.pk): item for item in order.items.all()}
                    updates = []
                    seen = set()
                    for line in items:
                        if not isinstance(line, dict) or set(line) != {"id", "name", "quantity", "unitPrice"}:
                            return JsonResponse({"error": "Una línea del pedido no tiene un formato válido."}, status=400)
                        item_id = str(line["id"])
                        item = existing.get(item_id)
                        if item is None or item_id in seen:
                            return JsonResponse({"error": "Una línea ya no pertenece a este pedido."}, status=400)
                        seen.add(item_id)
                        name = line["name"]
                        quantity = line["quantity"]
                        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
                            return JsonResponse({"error": "Escribe un nombre de producto válido."}, status=400)
                        if isinstance(quantity, bool) or not isinstance(quantity, int) or not 1 <= quantity <= 32767:
                            return JsonResponse({"error": "La cantidad debe estar entre 1 y 32767."}, status=400)
                        try:
                            unit_price = Decimal(str(line["unitPrice"]))
                        except (InvalidOperation, TypeError, ValueError):
                            return JsonResponse({"error": "El precio unitario no es válido."}, status=400)
                        if not unit_price.is_finite() or not Decimal("0") <= unit_price <= Decimal("99999999.99"):
                            return JsonResponse({"error": "El precio unitario está fuera del rango permitido."}, status=400)
                        _resize_daily_product_stock_reservation(item, quantity)
                        item.name = name.strip()
                        item.quantity = quantity
                        item.unit_price = unit_price.quantize(Decimal("0.01"))
                        item.original_unit_price = item.unit_price
                        item.discount_amount = Decimal("0.00")
                        updates.append(item)
                    for item_id, item in existing.items():
                        if item_id not in seen:
                            _release_daily_product_stock(item)
                    order.items.exclude(pk__in=[item.pk for item in updates]).delete()
                    OrderItem.objects.bulk_update(
                        updates,
                        ["name", "quantity", "unit_price", "original_unit_price", "discount_amount"],
                    )
                    order._prefetched_objects_cache.pop("items", None)
                if new_customer is not None:
                    order.customer = new_customer
                    order.save(update_fields=["customer"])
                order._prefetched_objects_cache.pop("items", None)
                after_data = _order_audit_snapshot(order)
                action = FinancialAuditEvent.Action.UPDATED
            record_financial_audit(
                request,
                FinancialAuditEvent.EntityType.ORDER,
                order.pk,
                action,
                reason.strip(),
                before_data,
                after_data,
            )
    except Order.DoesNotExist:
        return JsonResponse({"error": "No se encontró el pedido."}, status=404)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    if request.method == "DELETE":
        return JsonResponse({"voided": True, "orderId": str(order.pk)})
    return JsonResponse({
        "order": _serialize_order(order, _paid_by_order(order.floor_id, order.table_id)),
    })


@require_http_methods(["GET", "POST"])
@csrf_protect
def counter_orders(request):
    if request.method == "GET":
        if not _allowed(request, "view_payments"):
            status = 401 if not request.user.is_authenticated else 403
            return JsonResponse({"error": "No tienes permiso para consultar las ventas de mostrador."}, status=status)
        today = timezone.localdate()
        payments_today = list(
            Payment.objects.filter(
                floor_id="mostrador",
                table_id=0,
                created_at__date=today,
            )
        )
        paid = _paid_by_order("mostrador", 0)
        pending_orders = [
            serialized
            for order in Order.objects.filter(order_type=Order.Type.COUNTER, is_voided=False).prefetch_related("items")
            if (serialized := _serialize_order(order, paid))["balanceDue"] > 0
        ]
        return JsonResponse({
            "todayTotal": float(sum((payment.amount for payment in payments_today), Decimal("0.00"))),
            "todayCount": len(payments_today),
            "pricing": _pricing_settings(),
            "pendingOrders": pending_orders,
            "recentSales": [
                {
                    "id": payment.pk,
                    "amount": float(payment.amount),
                    "method": payment.method,
                    "customer": payment.customer,
                    "details": payment.details,
                    "createdAt": payment.created_at.isoformat(),
                }
                for payment in Payment.objects.filter(floor_id="mostrador", table_id=0)[:20]
            ],
        })
    if not _allowed(request, "manage_orders") or not _allowed(request, "manage_payments"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "Necesitas permiso para crear pedidos y registrar pagos de mostrador."}, status=status)
    try:
        payload = _json_body(request)
        deferred = payload.get("deferred", False)
        if not isinstance(deferred, bool):
            raise ValueError("La opción de pago no es válida.")
        method = payload.get("method")
        if not deferred and (not isinstance(method, str) or method not in {Payment.Method.CASH, Payment.Method.SINPE, Payment.Method.CARD}):
            raise ValueError("Selecciona efectivo, SINPE Móvil o tarjeta.")
        details = payload.get("details", {})
        customer = payload.get("customer", "Cliente mostrador")
        if not isinstance(customer, str) or len(customer.strip()) > 80:
            raise ValueError("El nombre del cliente no es válido.")
        payload["customer"] = customer.strip() or "Cliente mostrador"
        with transaction.atomic():
            cash_session = None if deferred else _require_open_cash()
            order_data = _create_order(payload, order_type=Order.Type.COUNTER)
            if deferred:
                return JsonResponse({"order": order_data, "payment": None}, status=201)
            amount = Decimal(str(order_data["total"])).quantize(Decimal("0.01"))
            if method == Payment.Method.CASH:
                payment_details = _validate_payment_details(method, details, amount, require_cash_received=True)
            elif details == {}:
                payment_details = {}
            else:
                payment_details = _validate_payment_details(method, details, amount)
            payment = Payment.objects.create(
                floor_id="mostrador",
                table_id=0,
                amount=amount,
                method=method,
                customer=payload["customer"],
                allocations=[{"orderId": order_data["id"], "amount": str(amount)}],
                details=payment_details,
                recorded_by=request.user,
                cash_session=cash_session,
            )
            _consume_paid_order_inventory(payment.allocations, payment.floor_id, payment.table_id)
            receipt = _create_payment_receipt(payment)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "order": order_data,
        "payment": {
            "id": payment.pk,
            "amount": float(payment.amount),
            "method": payment.method,
            "details": payment.details,
            "createdAt": payment.created_at.isoformat(),
        },
        "receipt": receipt,
    }, status=201)


@require_http_methods(["POST"])
@csrf_protect
def pay_counter_order(request, order_id):
    if not _allowed(request, "manage_orders") or not _allowed(request, "manage_payments"):
        return JsonResponse({"error": "Necesitas permiso para cobrar pedidos de mostrador."}, status=401 if not request.user.is_authenticated else 403)
    try:
        payload = _json_body(request)
        method = payload.get("method")
        if method not in {Payment.Method.CASH, Payment.Method.SINPE, Payment.Method.CARD}:
            raise ValueError("Selecciona efectivo, SINPE Móvil o tarjeta.")
        with transaction.atomic():
            cash_session = _require_open_cash()
            order = Order.objects.select_for_update().prefetch_related("items").get(pk=order_id, order_type=Order.Type.COUNTER, is_voided=False)
            items = [item for item in order.items.all() if item.approval_status != OrderItem.ApprovalStatus.REJECTED]
            if not items or any(item.status != OrderItem.Status.DELIVERED for item in items):
                return JsonResponse({"error": "Entrega todos los productos antes de cobrar este pedido."}, status=409)
            amount = _order_amounts(order)["total"] - _paid_by_order("mostrador", 0).get(str(order.pk), Decimal("0.00"))
            if amount <= 0:
                return JsonResponse({"error": "Este pedido ya fue pagado."}, status=409)
            details = payload.get("details", {})
            if method == Payment.Method.CASH:
                details = _validate_payment_details(method, details, amount, require_cash_received=True)
            elif details != {}:
                details = _validate_payment_details(method, details, amount)
            payment = Payment.objects.create(
                floor_id="mostrador", table_id=0, amount=amount, method=method,
                customer=order.customer, allocations=[{"orderId": str(order.pk), "amount": str(amount)}],
                details=details, recorded_by=request.user, cash_session=cash_session,
            )
            _consume_paid_order_inventory(payment.allocations, payment.floor_id, payment.table_id)
            receipt = _create_payment_receipt(payment)
    except Order.DoesNotExist:
        return JsonResponse({"error": "No se encontró el pedido de mostrador."}, status=404)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"payment": {"id": payment.pk, "amount": float(payment.amount), "details": payment.details}, "receipt": receipt}, status=201)


def _table_access_from_token(token):
    if not isinstance(token, str) or not 32 <= len(token) <= 64:
        raise ValueError("El código QR no es válido.")
    try:
        access = TableAccess.objects.get(token=token, enabled=True)
    except TableAccess.DoesNotExist:
        raise ValueError("El código QR no es válido o fue desactivado.") from None
    try:
        floor, location = _resolve_orderable(access.floor_id, access.table_id)
    except ValueError:
        raise ValueError("La mesa de este código QR ya no existe.") from None
    if not location["qrEnabled"]:
        raise ValueError("El QR de esta silla está desactivado.")
    if access.seat_index is not None and (location["isBarChair"] or access.seat_index >= location["seats"]):
        raise ValueError("La silla de este código QR ya no existe.")
    return access, floor, location


def _lock_access_location(access):
    if access.seat_index is None:
        parent = TableAccess.objects.select_for_update().get(pk=access.pk)
        return parent, parent
    parent, _ = TableAccess.objects.get_or_create(
        floor_id=access.floor_id, table_id=access.table_id, seat_index=None,
        defaults={"token": secrets.token_urlsafe(32)},
    )
    parent = TableAccess.objects.select_for_update().get(pk=parent.pk)
    return parent, TableAccess.objects.select_for_update().get(pk=access.pk)


def _access_accepting_guests(access):
    if not access.accepting_guests:
        return False
    if access.seat_index is None:
        return True
    return not TableAccess.objects.filter(
        floor_id=access.floor_id, table_id=access.table_id, seat_index__isnull=True,
        accepting_guests=False,
    ).exists()


def _seat_is_blocked(access, seat_index):
    return type(seat_index) is int and 0 <= seat_index <= 9 and TableAccess.objects.filter(
        floor_id=access.floor_id, table_id=access.table_id, seat_index=seat_index,
        accepting_guests=False,
    ).exists()


@require_http_methods(["POST"])
@csrf_protect
def record_guest_qr_scan(request):
    try:
        payload = _json_body(request)
        access, _, _ = _table_access_from_token(payload.get("qrToken"))
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    access.last_scanned_at = timezone.now()
    access.save(update_fields=["last_scanned_at"])
    return JsonResponse({"recorded": True})


@require_http_methods(["POST"])
@csrf_protect
def record_guest_product_view(request):
    try:
        payload = _json_body(request)
        access, _, _ = _table_access_from_token(payload.get("qrToken"))
        product_id = payload.get("productId")
        if type(product_id) is not int or product_id < 1:
            raise ValueError("El producto solicitado no es válido.")
        raw_client_id = payload.get("clientId")
        if not isinstance(raw_client_id, str):
            raise ValueError("No se pudo identificar este dispositivo.")
        try:
            client_id = uuid.UUID(raw_client_id)
        except (TypeError, ValueError):
            raise ValueError("No se pudo identificar este dispositivo.") from None
        customer_name = payload.get("customerName")
        if not isinstance(customer_name, str) or not customer_name.strip() or len(customer_name.strip()) > 80:
            raise ValueError("Escribe tu nombre para registrar la vista del producto.")
        action = payload.get("action")
        if action not in {"start", "heartbeat", "stop"}:
            raise ValueError("La acción de seguimiento no es válida.")
        session = access.sessions.filter(
            status=TableSession.Status.OPEN,
            approval_status=TableSession.ApprovalStatus.APPROVED,
        ).order_by("-opened_at").first()
        if session is None:
            return JsonResponse({"error": "La sesión debe ser aprobada antes de registrar vistas del menú."}, status=403)
        if not GuestTablePresence.objects.filter(client_id=client_id, session=session).exists():
            return JsonResponse({"error": "No se pudo confirmar la sesión de este dispositivo."}, status=403)
        product = MenuProduct.objects.filter(pk=product_id).first()
        if product is None:
            return JsonResponse({"error": "El producto solicitado ya no existe."}, status=404)
        normalized_name = customer_name.strip().casefold()
        session_key = hashlib.sha256(
            f"{access.token}:{session.pk}:{client_id}:{normalized_name}".encode("utf-8")
        ).hexdigest()
        now = timezone.now()
        with transaction.atomic():
            view, created = ProductView.objects.get_or_create(
                product=product,
                session_key=session_key,
                defaults={
                    "session": session,
                    "client_id": client_id,
                    "customer_name": customer_name.strip(),
                },
            )
            view = ProductView.objects.select_for_update().get(pk=view.pk)
            if action == "start":
                if view.started_at:
                    elapsed = max(0, min(60, int((now - view.started_at).total_seconds())))
                    view.duration_seconds += elapsed
                view.started_at = now
            elif view.started_at:
                elapsed = max(0, min(60, int((now - view.started_at).total_seconds())))
                view.duration_seconds += elapsed
                view.started_at = now if action == "heartbeat" else None
            elif action == "heartbeat":
                view.started_at = now
            view.save(update_fields=["duration_seconds", "started_at"])
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "recorded": created,
        "durationSeconds": view.duration_seconds,
    }, status=201 if created else 200)


def _guest_review_context(token, raw_client_id):
    if not isinstance(raw_client_id, str):
        raise ValueError("No se pudo identificar este dispositivo.")
    try:
        client_id = uuid.UUID(raw_client_id)
    except (TypeError, ValueError):
        raise ValueError("No se pudo identificar este dispositivo.") from None
    access, _, _ = _table_access_from_token(token)
    presence = GuestTablePresence.objects.select_related("session__access").filter(
        client_id=client_id,
        session__access=access,
        session__approval_status=TableSession.ApprovalStatus.APPROVED,
    ).first()
    if presence is None:
        raise ValueError("No se encontró una sesión de cliente para este código QR.")
    return access, presence.session, client_id


def _paid_guest_product_purchases(session, client_id):
    purchases = {}
    orders = Order.objects.filter(
        session=session,
        client_id=client_id,
        is_approved=True,
        is_voided=False,
    ).prefetch_related("items")
    paid_by_order = _paid_by_order(session.access.floor_id, session.access.table_id)
    for order in orders:
        if paid_by_order.get(str(order.pk), Decimal("0.00")) < _order_amounts(order)["total"]:
            continue
        for item in order.items.all():
            if item.product_id is None or item.approval_status != OrderItem.ApprovalStatus.APPROVED:
                continue
            key = (item.product_id, order.customer.casefold())
            purchases[key] = {
                "productId": str(item.product_id),
                "productName": item.name,
                "customerName": order.customer,
            }
    return purchases


@require_http_methods(["GET", "POST"])
@csrf_protect
def guest_product_reviews(request):
    try:
        if request.method == "GET":
            token = request.GET.get("qrToken", "")
            raw_client_id = request.GET.get("clientId")
        else:
            payload = _json_body(request)
            token = payload.get("qrToken", "")
            raw_client_id = payload.get("clientId")
        _access, session, client_id = _guest_review_context(token, raw_client_id)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)

    purchases = _paid_guest_product_purchases(session, client_id)
    if request.method == "GET":
        reviews = {
            (review.product_id, review.customer_name.casefold()): review
            for review in ProductReview.objects.filter(session=session, client_id=client_id)
        }
        return JsonResponse({
            "products": [
                {
                    **purchase,
                    "rating": (
                        reviews[(int(purchase["productId"]), purchase["customerName"].casefold())].rating
                        if (int(purchase["productId"]), purchase["customerName"].casefold()) in reviews
                        else None
                    ),
                    "comment": (
                        reviews[(int(purchase["productId"]), purchase["customerName"].casefold())].comment
                        if (int(purchase["productId"]), purchase["customerName"].casefold()) in reviews
                        else ""
                    ),
                    "displayName": (
                        reviews[(int(purchase["productId"]), purchase["customerName"].casefold())].display_name
                        if (int(purchase["productId"]), purchase["customerName"].casefold()) in reviews
                        else ""
                    ),
                }
                for purchase in purchases.values()
            ],
        })

    product_id = payload.get("productId")
    rating = payload.get("rating")
    customer_name = payload.get("customerName")
    comment = payload.get("comment")
    display_name = payload.get("displayName", "")
    if type(product_id) is not int or not 1 <= product_id:
        return JsonResponse({"error": "Selecciona un producto válido."}, status=400)
    if type(rating) is not int or not 1 <= rating <= 5:
        return JsonResponse({"error": "Selecciona una calificación de 1 a 5 estrellas."}, status=400)
    if not isinstance(customer_name, str) or not customer_name.strip() or len(customer_name.strip()) > 80:
        return JsonResponse({"error": "El nombre del comprador no es válido."}, status=400)
    if not isinstance(comment, str) or not comment.strip() or len(comment.strip()) > 1000:
        return JsonResponse({"error": "Escribe un comentario de hasta 1000 caracteres."}, status=400)
    if not isinstance(display_name, str) or len(display_name.strip()) > 80:
        return JsonResponse({"error": "El nombre público debe tener hasta 80 caracteres."}, status=400)
    purchase = purchases.get((product_id, customer_name.strip().casefold()))
    if purchase is None:
        return JsonResponse({"error": "Solo puedes reseñar productos de una compra pagada de esta sesión."}, status=403)
    reviewer_key = hashlib.sha256(
        f"{client_id}:{customer_name.strip().casefold()}".encode("utf-8")
    ).hexdigest()
    review, created = ProductReview.objects.update_or_create(
        product_id=product_id,
        session=session,
        reviewer_key=reviewer_key,
        defaults={
            "client_id": client_id,
            "customer_name": purchase["customerName"],
            "display_name": display_name.strip(),
            "rating": rating,
            "comment": comment.strip(),
        },
    )
    return JsonResponse({
        "review": {
            "productId": str(review.product_id),
            "rating": review.rating,
            "comment": review.comment,
            "displayName": review.display_name,
        },
    }, status=201 if created else 200)


@require_GET
@csrf_protect
def analytics(request):
    if not _allowed(request, "view_dashboard"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar los análisis."}, status=status)
    try:
        start_date = date.fromisoformat(request.GET.get("startDate", ""))
        end_date = date.fromisoformat(request.GET.get("endDate", ""))
    except ValueError:
        return JsonResponse({"error": "Selecciona un rango de fechas válido."}, status=400)
    if end_date < start_date or end_date - start_date > timedelta(days=365):
        return JsonResponse({"error": "El rango debe ser válido y no puede superar 366 días."}, status=400)
    include_demo = request.GET.get("includeDemo") == "1"

    product_metrics = {
        product["id"]: {
            "id": product["id"],
            "name": product["name"],
            "category": product["category__name"],
            "quantitySold": 0,
            "revenue": Decimal("0.00"),
            "views": 0,
            "viewSeconds": 0,
            "convertedViews": 0,
        }
        for product in MenuProduct.objects.values("id", "name", "category__name")
    }
    view_counts = ProductView.objects.filter(
        created_at__date__range=(start_date, end_date),
    ).values("product_id").annotate(total=Count("id"))
    for row in view_counts:
        metric = product_metrics.get(row["product_id"])
        if metric is not None:
            metric["views"] = row["total"]

    visitor_views = list(
        ProductView.objects.filter(
            created_at__date__range=(start_date, end_date),
            session__isnull=False,
            client_id__isnull=False,
        )
        .select_related("product", "session")
        .order_by("-created_at")
    )
    visitor_keys = {
        (view.session_id, view.client_id)
        for view in visitor_views
        if view.session_id and view.client_id
    }
    paid_product_visits = set()
    if visitor_keys:
        relevant_orders = Order.objects.filter(
            session_id__in={session_id for session_id, _client_id in visitor_keys},
            client_id__in={client_id for _session_id, client_id in visitor_keys},
            is_approved=True,
            is_voided=False,
        ).prefetch_related("items")
        payment_cache = {}
        for order in relevant_orders:
            location_key = (order.floor_id, order.table_id)
            if location_key not in payment_cache:
                payment_cache[location_key] = _paid_by_order(*location_key)
            if payment_cache[location_key].get(str(order.pk), Decimal("0.00")) < _order_amounts(order)["total"]:
                continue
            for item in order.items.all():
                if item.product_id and item.approval_status == OrderItem.ApprovalStatus.APPROVED:
                    paid_product_visits.add((
                        order.session_id,
                        order.client_id,
                        order.customer.casefold(),
                        item.product_id,
                    ))

    visitors = []
    now = timezone.now()
    for view in visitor_views:
        current_seconds = view.duration_seconds
        if view.started_at:
            current_seconds += max(0, min(60, int((now - view.started_at).total_seconds())))
        metric = product_metrics.get(view.product_id)
        if metric is not None:
            metric["viewSeconds"] += current_seconds
        purchased = bool(
            view.session_id
            and view.client_id
            and (view.session_id, view.client_id, view.customer_name.casefold(), view.product_id) in paid_product_visits
        )
        if purchased:
            product_metrics[view.product_id]["convertedViews"] = (
                product_metrics[view.product_id].get("convertedViews", 0) + 1
            )
        visitors.append({
            "productId": view.product_id,
            "productName": view.product.name,
            "customerName": view.customer_name or "Usuario",
            "viewedAt": timezone.localtime(view.created_at).isoformat(),
            "durationSeconds": current_seconds,
            "purchased": purchased,
        })

    orders_by_location = {}
    relevant_orders = Order.objects.filter(
        created_at__date__range=(start_date, end_date),
        is_approved=True,
        is_voided=False,
    ).prefetch_related("items")
    for order in relevant_orders:
        location_key = (order.floor_id, order.table_id)
        if location_key not in orders_by_location:
            orders_by_location[location_key] = _paid_by_order(*location_key)
        if orders_by_location[location_key].get(str(order.pk), Decimal("0.00")) < _order_amounts(order)["total"]:
            continue
        for item in order.items.all():
            metric = product_metrics.get(item.product_id)
            if metric is None or item.approval_status != OrderItem.ApprovalStatus.APPROVED:
                continue
            metric["quantitySold"] += item.quantity
            metric["revenue"] += item.unit_price * item.quantity

    demo_sales = list(
        DemoSale.objects.filter(
            created_at__date__range=(start_date, end_date),
        ).select_related("product")
    ) if include_demo else []
    for sale in demo_sales:
        metric = product_metrics.get(sale.product_id)
        if metric is not None:
            metric["quantitySold"] += sale.quantity
            metric["revenue"] += sale.unit_price * sale.quantity

    payments = Payment.objects.filter(created_at__date__range=(start_date, end_date))
    daily_income = {}
    total_income = Decimal("0.00")
    for payment in payments.only("amount", "created_at"):
        payment_date = timezone.localtime(payment.created_at).date()
        daily_income[payment_date] = daily_income.get(payment_date, Decimal("0.00")) + payment.amount
        total_income += payment.amount
    demo_payment_count = len(demo_sales)
    for sale in demo_sales:
        sale_date = timezone.localtime(sale.created_at).date()
        amount = sale.unit_price * sale.quantity
        daily_income[sale_date] = daily_income.get(sale_date, Decimal("0.00")) + amount
        total_income += amount
    income_series = []
    current_date = start_date
    while current_date <= end_date:
        income_series.append({
            "date": current_date.isoformat(),
            "amount": str(daily_income.get(current_date, Decimal("0.00"))),
        })
        current_date += timedelta(days=1)

    rows = list(product_metrics.values())
    most_sold = sorted(rows, key=lambda row: (-row["quantitySold"], -row["revenue"], row["name"].casefold()))[:6]
    most_viewed = sorted(rows, key=lambda row: (-row["views"], -row["quantitySold"], row["name"].casefold()))[:6]
    least_sold = sorted(rows, key=lambda row: (row["quantitySold"], row["views"], row["name"].casefold()))[:6]

    def serialize_product(row):
        return {
            **row,
            "revenue": str(row["revenue"]),
        }

    return JsonResponse({
        "startDate": start_date.isoformat(),
        "endDate": end_date.isoformat(),
        "products": {
            "mostSold": [serialize_product(row) for row in most_sold],
            "mostViewed": [serialize_product(row) for row in most_viewed],
            "leastSold": [serialize_product(row) for row in least_sold],
            "totalSold": sum(row["quantitySold"] for row in rows),
            "totalViews": sum(row["views"] for row in rows),
            "totalViewSeconds": sum(row["viewSeconds"] for row in rows),
            "convertedViews": sum(row.get("convertedViews", 0) for row in rows),
            "visitors": visitors,
            "demoSalesCount": demo_payment_count,
        },
        "income": {
            "total": str(total_income),
            "paymentCount": payments.count() + demo_payment_count,
            "series": income_series,
        },
        "demoIncluded": include_demo,
    })


def _serialize_session(session, floor_id, table_id, table_name, seat_index=None, floor_name=None):
    last_activity = session.last_activity_at
    is_connected = (
        session.status == TableSession.Status.OPEN
        and (
            session.approval_status == TableSession.ApprovalStatus.PENDING
            or (
                last_activity is not None
                and timezone.now() - last_activity <= timedelta(seconds=45)
            )
        )
    )
    return {
        "id": str(session.pk),
        "floorId": floor_id,
        "floorName": floor_name or floor_id,
        "tableId": table_id,
        "tableName": table_name,
        "seatIndex": seat_index,
        "status": session.status,
        "approvalStatus": session.approval_status,
        "customerName": session.guest_name,
        "approvalReviewedAt": session.approval_reviewed_at.isoformat() if session.approval_reviewed_at else None,
        "openedAt": session.opened_at.isoformat(),
        "lastActivityAt": last_activity.isoformat() if last_activity else None,
        "isConnected": is_connected,
        "closedAt": session.closed_at.isoformat() if session.closed_at else None,
    }


def _guest_final_receipt(session):
    receipt = PaymentReceipt.objects.filter(
        payment__request__session=session,
        is_final=True,
    ).select_related("payment").order_by("-created_at").first()
    if receipt:
        return _receipt_json(receipt)

    order_ids = {str(order_id) for order_id in session.orders.values_list("pk", flat=True)}
    if not order_ids:
        return None
    receipts = PaymentReceipt.objects.filter(
        payment__floor_id=session.access.floor_id,
        payment__table_id=session.access.table_id,
        is_final=True,
    ).select_related("payment").order_by("-created_at")
    for candidate in receipts:
        receipt_order_ids = {
            str(order.get("id", ""))
            for order in candidate.snapshot.get("orders", [])
            if isinstance(order, dict)
        }
        if order_ids.issubset(receipt_order_ids):
            return _receipt_json(candidate)
    return None


def _guest_receipts(session, client_id):
    orders = session.orders.filter(is_voided=False, client_id=client_id)
    if not orders.exists() and session.guest_clients.count() == 1:
        orders = session.orders.filter(is_voided=False, client_id__isnull=True)
    order_ids = {str(order_id) for order_id in orders.values_list("pk", flat=True)}
    if not order_ids:
        return []
    receipts = PaymentReceipt.objects.filter(
        payment__floor_id=session.access.floor_id,
        payment__table_id=session.access.table_id,
    ).select_related("payment").order_by("-created_at")
    result = []
    for receipt in receipts:
        receipt_order_ids = {
            str(order.get("id", ""))
            for order in receipt.snapshot.get("orders", [])
            if isinstance(order, dict)
        }
        if order_ids & receipt_order_ids:
            result.append(_receipt_json(receipt))
    return result


def _serialize_access_session(session):
    access = session.access
    floor, location = _resolve_orderable(access.floor_id, access.table_id)
    table_name = (
        f'{location["name"]} · Silla {access.seat_index + 1}'
        if access.seat_index is not None
        else location["name"]
    )
    return _serialize_session(
        session,
        access.floor_id,
        access.table_id,
        table_name,
        access.seat_index,
        floor["name"],
    )


def _serialize_waiter_call(waiter_call):
    access = waiter_call.session.access
    return {
        "id": waiter_call.pk,
        "floorId": access.floor_id,
        "floorName": waiter_call.floor_name,
        "tableId": access.table_id,
        "tableName": waiter_call.table_name,
        "seatIndex": waiter_call.seat_index,
        "sessionId": str(waiter_call.session_id),
        "callerName": waiter_call.caller_name,
        "status": waiter_call.status,
        "createdAt": waiter_call.created_at.isoformat(),
    }


@require_http_methods(["POST"])
@csrf_protect
def qr_link(request):
    if not _allowed(request, "manage_floorplan"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para generar códigos QR."}, status=status)
    try:
        payload = _json_body(request)
        floor_id = payload.get("floorId")
        table_id = payload.get("tableId")
        seat_index = payload.get("seatIndex")
        if not isinstance(floor_id, str) or not floor_id.strip() or type(table_id) is not int or table_id < 1:
            raise ValueError("Selecciona una mesa o silla válida.")
        floor, location = _resolve_orderable(floor_id, table_id)
        if seat_index is not None and (
            type(seat_index) is not int
            or location["isBarChair"]
            or not 0 <= seat_index < location["seats"]
        ):
            raise ValueError("Selecciona una silla válida de esta mesa.")
        if not location["qrEnabled"]:
            raise ValueError("Activa el QR de esta silla antes de generarlo.")
        public_base_url = os.getenv("MESA_PUBLIC_URL", "").rstrip("/")
        lan_address = os.getenv("MESA_LAN_ADDRESS", "")
        parsed_url = urlsplit(public_base_url)
        expected_scheme = "https" if os.getenv("MESA_HTTPS") == "true" else "http"
        if (
            os.getenv("MESA_LAN_ENABLED") != "true"
            or not lan_address
            or parsed_url.scheme != expected_scheme
            or parsed_url.hostname != lan_address
            or not parsed_url.port
        ):
            raise ValueError(
                "Mesa no detectó una conexión Wi‑Fi privada. Conecta esta computadora a la red "
                "del restaurante y reinicia Mesa para activar los códigos QR."
            )
        access, _ = TableAccess.objects.get_or_create(
            floor_id=floor_id,
            table_id=table_id,
            seat_index=seat_index,
            defaults={"token": secrets.token_urlsafe(32)},
        )
        query = urlencode({
            "floorId": floor["id"],
            "tableId": str(table_id),
            "qrToken": access.token,
        })
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "url": f"{public_base_url}/menu?{query}",
        "tableName": f'{location["name"]} · Silla {seat_index + 1}' if seat_index is not None else location["name"],
        "seatIndex": seat_index,
    })


@require_http_methods(["GET"])
@csrf_protect
def qr_network_status(request):
    if not _allowed(request, "view_floorplan"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar la conexión QR."}, status=status)
    public_base_url = os.getenv("MESA_PUBLIC_URL", "").rstrip("/")
    lan_address = os.getenv("MESA_LAN_ADDRESS", "")
    parsed_url = urlsplit(public_base_url)
    expected_scheme = "https" if os.getenv("MESA_HTTPS") == "true" else "http"
    enabled = (
        os.getenv("MESA_LAN_ENABLED") == "true"
        and bool(lan_address)
        and parsed_url.scheme == expected_scheme
        and parsed_url.hostname == lan_address
        and parsed_url.port is not None
    )
    return JsonResponse({
        "enabled": enabled,
        "address": public_base_url,
        "security": "https" if os.getenv("MESA_HTTPS") == "true" else "http",
        "message": "" if enabled else (
            "Mesa no detectó una dirección Wi‑Fi privada activa. Conecta esta computadora a la Wi‑Fi "
            "del restaurante y reinicia Mesa para habilitar los QR."
        ),
    })


@require_http_methods(["GET", "POST"])
@csrf_protect
@transaction.atomic
def guest_table_session(request):
    if request.method == "GET":
        token = request.GET.get("qrToken", "")
        raw_client_id = request.GET.get("clientId")
        guest_name = ""
    else:
        try:
            payload = _json_body(request)
            token = payload.get("qrToken", "")
            raw_client_id = payload.get("clientId")
            guest_name = payload.get("customerName")
        except ValueError as error:
            return JsonResponse({"error": str(error)}, status=400)
        if not isinstance(guest_name, str) or not guest_name.strip() or len(guest_name.strip()) > 80:
            return JsonResponse({"error": "Escribe tu nombre para solicitar acceso al menú."}, status=400)
    client_id = None
    if raw_client_id is not None:
        if not isinstance(raw_client_id, str):
            return JsonResponse({"error": "No se pudo identificar este dispositivo."}, status=400)
        try:
            client_id = uuid.UUID(raw_client_id)
        except ValueError:
            return JsonResponse({"error": "No se pudo identificar este dispositivo."}, status=400)
    try:
        access, floor, location = _table_access_from_token(token)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=404)
    if request.method == "POST":
        parent, access = _lock_access_location(access)
        if not parent.accepting_guests or not access.accepting_guests:
            return JsonResponse({
                "error": "Esta mesa o silla no está habilitada. Pide al personal que la habilite o escanea el QR de otra ubicación."
            }, status=409)
    accepting_guests = _access_accepting_guests(access)
    require_approval = BusinessProfile.get_current().require_guest_order_approval
    presence = (
        GuestTablePresence.objects.select_related("session__access")
        .filter(client_id=client_id)
        .first()
        if client_id else None
    )
    if presence and not presence.cancelled and presence.session.status == TableSession.Status.OPEN and (
        presence.session.access.floor_id != access.floor_id
        or presence.session.access.table_id != access.table_id
    ):
        active_access = presence.session.access
        active_location = f"Mesa {active_access.table_id:02d}"
        try:
            _active_floor, active_location_data = _resolve_orderable(active_access.floor_id, active_access.table_id)
            active_location = active_location_data["name"]
            if active_access.seat_index is not None:
                active_location += f" · Silla {active_access.seat_index + 1}"
        except ValueError:
            pass
        return JsonResponse({
            "error": f"Ya tienes una sesión abierta en {active_location}. Pide al mesero que la cierre antes de cambiar de mesa."
        }, status=409)

    if presence and presence.session.access_id == access.pk:
        latest = presence.session
    else:
        latest = access.sessions.order_by("-opened_at", "-pk").first()

    if request.method == "GET":
        if presence and presence.cancelled and presence.session.access_id == access.pk:
            latest = None
        elif presence and presence.session.access_id == access.pk and presence.session.status == TableSession.Status.CLOSED:
            latest = presence.session
        elif not accepting_guests and latest and latest.status == TableSession.Status.OPEN:
            latest = None
        elif client_id and latest and latest.status == TableSession.Status.OPEN and not latest.guest_name and not latest.guest_clients.exists():
            latest = None
        elif client_id and latest and latest.status == TableSession.Status.OPEN:
            latest = TableSession.objects.select_for_update().get(pk=latest.pk)
            presence = GuestTablePresence.objects.select_for_update().filter(client_id=client_id).first()
            if latest.status != TableSession.Status.OPEN or (presence and presence.cancelled):
                latest = None
            else:
                presence, _ = GuestTablePresence.objects.update_or_create(client_id=client_id, defaults={"session": latest, "cancelled": False})
        return JsonResponse({
            "status": latest.status if latest else "not_started",
            "session": _serialize_session(
                latest, floor["id"], access.table_id,
                f'{location["name"]} · Silla {access.seat_index + 1}' if access.seat_index is not None else location["name"],
                access.seat_index, floor["name"],
            ) if latest else None,
            "finalReceipt": (
                _guest_final_receipt(latest)
                if client_id and latest and presence and presence.session_id == latest.pk
                and latest.status == TableSession.Status.CLOSED
                else None
            ),
            "receipts": (
                _guest_receipts(latest, client_id)
                if client_id and latest and presence and presence.session_id == latest.pk
                and latest.status == TableSession.Status.CLOSED
                else []
            ),
            "requireOrderApproval": require_approval,
            "acceptingGuests": accepting_guests,
            "closedForClient": bool(presence and latest and presence.session_id == latest.pk and latest.status == TableSession.Status.CLOSED),
        })
    if latest and latest.status == TableSession.Status.CLOSED:
        with transaction.atomic():
            TableAccess.objects.select_for_update().get(pk=access.pk)
            current = access.sessions.select_for_update().filter(status=TableSession.Status.OPEN).first()
            if current and (current.guest_name or current.guest_clients.exists()):
                return JsonResponse({
                    "error": "Esta mesa o silla ya tiene una sesión activa. Pide ayuda al personal para volver a conectarte."
                }, status=409)
            created = current is None
            if current is None:
                current = TableSession.objects.create(
                    access=access,
                    guest_name=guest_name.strip(),
                    approval_status=TableSession.ApprovalStatus.PENDING,
                )
            else:
                current.guest_name = guest_name.strip()
                current.approval_status = TableSession.ApprovalStatus.PENDING
                current.save(update_fields=["guest_name", "approval_status"])
            if client_id:
                GuestTablePresence.objects.update_or_create(client_id=client_id, defaults={"session": current, "cancelled": False, "customer_name": guest_name.strip()})
        return JsonResponse({
            "status": current.status,
            "session": _serialize_session(
                current, floor["id"], access.table_id,
                f'{location["name"]} · Silla {access.seat_index + 1}' if access.seat_index is not None else location["name"],
                access.seat_index, floor["name"],
            ),
            "requireOrderApproval": require_approval,
        }, status=201 if created else 200)
    created = False
    if latest is None:
        try:
            with transaction.atomic():
                latest = TableSession.objects.create(
                    access=access,
                    guest_name=guest_name.strip(),
                    approval_status=(
                        TableSession.ApprovalStatus.PENDING
                        if require_approval
                        else TableSession.ApprovalStatus.APPROVED
                    ),
                )
                created = True
        except IntegrityError:
            latest = access.sessions.filter(status=TableSession.Status.OPEN).first()
            if latest is None:
                raise
    elif client_id and not latest.guest_name and not latest.guest_clients.exists():
        latest.guest_name = guest_name.strip()
        latest.approval_status = (
            TableSession.ApprovalStatus.PENDING
            if require_approval
            else TableSession.ApprovalStatus.APPROVED
        )
        latest.save(update_fields=["guest_name", "approval_status"])
    if client_id:
        GuestTablePresence.objects.update_or_create(client_id=client_id, defaults={"session": latest, "cancelled": False, "customer_name": guest_name.strip()})
    return JsonResponse({
        "status": latest.status,
        "session": _serialize_session(
            latest, floor["id"], access.table_id,
            f'{location["name"]} · Silla {access.seat_index + 1}' if access.seat_index is not None else location["name"],
            access.seat_index, floor["name"],
        ),
        "requireOrderApproval": require_approval,
    }, status=201 if created else 200)


@require_http_methods(["POST"])
@csrf_protect
def cancel_guest_access(request):
    try:
        payload = _json_body(request)
        client_id = uuid.UUID(str(payload.get("clientId", "")))
        access, _, _ = _table_access_from_token(payload.get("qrToken", ""))
        with transaction.atomic():
            presence = GuestTablePresence.objects.select_related("session").get(client_id=client_id, session__access=access)
            session = TableSession.objects.select_for_update().get(pk=presence.session_id)
            presence = GuestTablePresence.objects.select_for_update().get(pk=presence.pk, session=session)
            if presence.cancelled or session.status != TableSession.Status.OPEN or session.approval_status != TableSession.ApprovalStatus.PENDING:
                return JsonResponse({"error": "La solicitud ya fue atendida o cancelada. Actualiza la pantalla."}, status=409)
            presence.cancelled = True
            presence.save(update_fields=["cancelled", "updated_at"])
            if not session.guest_clients.filter(cancelled=False).exists() and not session.orders.exists():
                session.status = TableSession.Status.CLOSED
                session.closed_at = timezone.now()
                session.save(update_fields=["status", "closed_at"])
            elif session.guest_name == presence.customer_name:
                session.guest_name = session.guest_clients.filter(cancelled=False).exclude(customer_name="").values_list("customer_name", flat=True).first() or "Cliente en espera"
                session.save(update_fields=["guest_name"])
    except (ValueError, TypeError):
        return JsonResponse({"error": "No se pudo identificar la solicitud o la mesa."}, status=400)
    except (GuestTablePresence.DoesNotExist, TableSession.DoesNotExist):
        return JsonResponse({"error": "No se encontró una solicitud de este dispositivo."}, status=404)
    return JsonResponse({"cancelled": True})


@require_http_methods(["POST"])
@csrf_protect
def create_guest_waiter_call(request):
    try:
        payload = _json_body(request)
        access, floor, location = _table_access_from_token(payload.get("qrToken", ""))
        caller_name = payload.get("callerName")
        if not isinstance(caller_name, str) or not caller_name.strip() or len(caller_name.strip()) > 80:
            raise ValueError("Escribe tu nombre para que el mesero sepa quién necesita ayuda.")
        requested_seat = payload.get("seatIndex", access.seat_index)
        if access.seat_index is not None:
            seat_index = access.seat_index
        elif requested_seat is None:
            seat_index = None
        elif (
            type(requested_seat) is int
            and not location["isBarChair"]
            and 0 <= requested_seat < location["seats"]
        ):
            seat_index = requested_seat
        else:
            raise ValueError("Selecciona una silla válida para llamar al mesero.")
        if _seat_is_blocked(access, seat_index):
            return JsonResponse({"error": "Esta silla no está habilitada. Pide al personal que la habilite."}, status=409)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)

    created = False
    try:
        with transaction.atomic():
            session = TableSession.objects.select_for_update().filter(
                access=access,
                status=TableSession.Status.OPEN,
            ).first()
            if session is None:
                return JsonResponse({"error": "La sesión de esta mesa está cerrada. Solicita ayuda al personal."}, status=410)
            if session.approval_status != TableSession.ApprovalStatus.APPROVED:
                return JsonResponse({"error": "Espera a que el mesero apruebe tu acceso al menú."}, status=403)
            waiter_call = WaiterCall.objects.select_for_update().filter(
                session=session,
                status=WaiterCall.Status.PENDING,
            ).first()
            if waiter_call is None:
                waiter_call = WaiterCall.objects.create(
                    session=session,
                    floor_name=floor["name"],
                    table_name=location["name"],
                    seat_index=seat_index,
                    caller_name=caller_name.strip(),
                )
                created = True
    except IntegrityError:
        waiter_call = WaiterCall.objects.get(
            session=session,
            status=WaiterCall.Status.PENDING,
        )

    return JsonResponse({
        "waiterCall": _serialize_waiter_call(waiter_call),
        "alreadyPending": not created,
    }, status=201 if created else 200)


@require_GET
@csrf_protect
def waiter_calls(request):
    if not _allowed(request, "view_floorplan", "view_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar las llamadas al mesero."}, status=status)
    floor_id = request.GET.get("floorId", "")
    if not floor_id or len(floor_id) > 64:
        return JsonResponse({"error": "Selecciona un piso válido."}, status=400)
    calls = WaiterCall.objects.filter(
        session__access__floor_id=floor_id,
        status=WaiterCall.Status.PENDING,
    ).select_related("session__access")
    return JsonResponse({"waiterCalls": [_serialize_waiter_call(call) for call in calls]})


@require_http_methods(["POST"])
@csrf_protect
def attend_waiter_call(request, call_id):
    if not _allowed(request, "manage_orders", "manage_floorplan", "deliver_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para atender llamadas al mesero."}, status=status)
    with transaction.atomic():
        try:
            waiter_call = WaiterCall.objects.select_for_update().get(pk=call_id)
        except WaiterCall.DoesNotExist:
            return JsonResponse({"error": "La llamada al mesero ya no existe."}, status=404)
        if waiter_call.status != WaiterCall.Status.PENDING:
            return JsonResponse({"error": "Esta llamada ya fue atendida o expiró."}, status=409)
        waiter_call.status = WaiterCall.Status.ATTENDED
        waiter_call.attended_at = timezone.now()
        waiter_call.attended_by = request.user
        waiter_call.save(update_fields=["status", "attended_at", "attended_by"])
    return JsonResponse({"waiterCall": _serialize_waiter_call(waiter_call)})


@require_http_methods(["GET", "POST"])
@csrf_protect
@transaction.atomic
def table_sessions(request):
    if request.method == "GET":
        if not _allowed(request, "view_floorplan", "view_orders", "view_payments"):
            status = 401 if not request.user.is_authenticated else 403
            return JsonResponse({"error": "No tienes permiso para consultar las sesiones."}, status=status)
        floor_id = request.GET.get("floorId", "")
        sessions = []
        recent_scans = []
        for access in TableAccess.objects.filter(floor_id=floor_id, enabled=True).prefetch_related("sessions"):
            try:
                floor, location = _resolve_orderable(access.floor_id, access.table_id)
            except ValueError:
                continue
            valid_seat = access.seat_index is None or (
                not location["isBarChair"] and access.seat_index < location["seats"]
            )
            if access.last_scanned_at and access.last_scanned_at >= timezone.now() - timedelta(seconds=30) and valid_seat and location["qrEnabled"]:
                recent_scans.append({
                    "floorId": access.floor_id,
                    "tableId": access.table_id,
                    "seatIndex": access.seat_index,
                    "scannedAt": access.last_scanned_at.isoformat(),
                })
            latest = access.sessions.order_by("-opened_at", "-pk").first()
            if not latest:
                continue
            table_name = f'{location["name"]} · Silla {access.seat_index + 1}' if access.seat_index is not None else location["name"]
            sessions.append(_serialize_session(latest, access.floor_id, access.table_id, table_name, access.seat_index, floor["name"]))
        blocked_access = list(TableAccess.objects.filter(
            floor_id=floor_id, enabled=True, accepting_guests=False,
        ).values("floor_id", "table_id", "seat_index"))
        return JsonResponse({
            "sessions": sessions, "recentScans": recent_scans,
            "blockedAccess": [{
                "floorId": item["floor_id"], "tableId": item["table_id"], "seatIndex": item["seat_index"],
            } for item in blocked_access],
        })

    if not _allowed(request, "manage_floorplan", "manage_orders", "deliver_orders", "manage_payments"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para abrir o cerrar sesiones."}, status=status)
    try:
        payload = _json_body(request)
        floor_id = payload.get("floorId")
        table_id = payload.get("tableId")
        seat_index = payload.get("seatIndex")
        action = payload.get("action")
        if isinstance(action, str) and action in {"approve_access", "reject_access"}:
            session_id = payload.get("sessionId")
            if not isinstance(session_id, str):
                raise ValueError("La solicitud de acceso no es válida.")
            try:
                with transaction.atomic():
                    session = TableSession.objects.select_for_update().select_related("access").get(pk=session_id)
                    if (
                        session.status != TableSession.Status.OPEN
                        or session.approval_status != TableSession.ApprovalStatus.PENDING
                    ):
                        return JsonResponse({"error": "La solicitud ya fue atendida o dejó de estar activa."}, status=409)
                    reviewed_at = timezone.now()
                    session.approval_status = (
                        TableSession.ApprovalStatus.APPROVED
                        if action == "approve_access"
                        else TableSession.ApprovalStatus.REJECTED
                    )
                    session.approval_reviewed_at = reviewed_at
                    session.approval_reviewed_by = request.user
                    update_fields = ["approval_status", "approval_reviewed_at", "approval_reviewed_by"]
                    if action == "reject_access":
                        session.status = TableSession.Status.CLOSED
                        session.closed_at = reviewed_at
                        session.closed_by = request.user
                        update_fields.extend(["status", "closed_at", "closed_by"])
                    session.save(update_fields=update_fields)
            except TableSession.DoesNotExist:
                return JsonResponse({"error": "La solicitud de acceso ya no existe."}, status=404)
            return JsonResponse({"session": _serialize_access_session(session)})
        if (
            not isinstance(floor_id, str)
            or type(table_id) is not int
            or table_id < 1
            or (seat_index is not None and (type(seat_index) is not int or seat_index < 0))
            or not isinstance(action, str)
            or action not in {"open", "close"}
        ):
            raise ValueError("Selecciona una mesa y una acción válidas.")
        floor, location = _resolve_orderable(floor_id, table_id)
        if seat_index is not None and (location["isBarChair"] or seat_index >= location["seats"]):
            raise ValueError("Selecciona una silla válida de esta mesa.")
        access, _ = TableAccess.objects.get_or_create(
            floor_id=floor["id"],
            table_id=table_id,
            seat_index=seat_index,
            defaults={"token": secrets.token_urlsafe(32)},
        )
        parent, access = _lock_access_location(access)
        if action == "open" and seat_index is not None and not parent.accepting_guests:
            raise ValueError("Primero habilita la mesa completa antes de habilitar una silla.")
        created = False
        if action == "close":
            if seat_index is None:
                open_sessions = list(
                    TableSession.objects.filter(
                        access__floor_id=floor["id"],
                        access__table_id=table_id,
                        status=TableSession.Status.OPEN,
                    )
                    .select_related("access")
                    .order_by("access__seat_index", "-opened_at")
                )
                if not open_sessions:
                    raise ValueError("Esta mesa no tiene una sesión abierta.")
                closed_at = timezone.now()
                open_session_ids = [item.pk for item in open_sessions]
                TableSession.objects.filter(
                    pk__in=open_session_ids,
                    approval_status=TableSession.ApprovalStatus.PENDING,
                ).update(
                    approval_status=TableSession.ApprovalStatus.REJECTED,
                    approval_reviewed_at=closed_at,
                    approval_reviewed_by=request.user,
                )
                TableSession.objects.filter(pk__in=open_session_ids).update(
                    status=TableSession.Status.CLOSED,
                    closed_at=closed_at,
                    closed_by=request.user,
                )
                WaiterCall.objects.filter(
                    session_id__in=open_session_ids,
                    status=WaiterCall.Status.PENDING,
                ).update(status=WaiterCall.Status.EXPIRED)
                _expire_pending_payment_requests(
                    open_session_ids,
                    request.user,
                    closed_at,
                    "La sesión se cerró antes de revisar esta solicitud de pago.",
                )
                session = next((item for item in open_sessions if item.access_id == access.pk), None)
                if session is None:
                    session = access.sessions.order_by("-opened_at", "-pk").first()
                if session is None:
                    session = TableSession.objects.create(
                        access=access,
                        status=TableSession.Status.CLOSED,
                        closed_at=closed_at,
                        closed_by=request.user,
                    )
                else:
                    session.status = TableSession.Status.CLOSED
                    session.closed_at = closed_at
                    session.closed_by = request.user
            else:
                current = access.sessions.filter(status=TableSession.Status.OPEN).first()
                if current is None:
                    raise ValueError("Esta silla no tiene una sesión abierta.")
                current.status = TableSession.Status.CLOSED
                current.closed_at = timezone.now()
                current.closed_by = request.user
                update_fields = ["status", "closed_at", "closed_by"]
                if current.approval_status == TableSession.ApprovalStatus.PENDING:
                    current.approval_status = TableSession.ApprovalStatus.REJECTED
                    current.approval_reviewed_at = current.closed_at
                    current.approval_reviewed_by = request.user
                    update_fields.extend(["approval_status", "approval_reviewed_at", "approval_reviewed_by"])
                current.save(update_fields=update_fields)
                current.waiter_calls.filter(status=WaiterCall.Status.PENDING).update(status=WaiterCall.Status.EXPIRED)
                _expire_pending_payment_requests(
                    [current.pk],
                    request.user,
                    current.closed_at,
                    "La sesión se cerró antes de revisar esta solicitud de pago.",
                )
                session = current
            access.accepting_guests = False
            access.save(update_fields=["accepting_guests"])
        elif seat_index is None:
            access.accepting_guests = True
            access.save(update_fields=["accepting_guests"])
            session = None
            for table_access in TableAccess.objects.filter(
                floor_id=floor["id"],
                table_id=table_id,
                enabled=True,
                accepting_guests=True,
            ):
                current = table_access.sessions.filter(status=TableSession.Status.OPEN).first()
                if current is None:
                    try:
                        current = TableSession.objects.create(access=table_access)
                        created = created or table_access.pk == access.pk
                    except IntegrityError:
                        current = table_access.sessions.filter(status=TableSession.Status.OPEN).first()
                        if current is None:
                            raise
                if table_access.pk == access.pk:
                    session = current
            if session is None:
                raise ValueError("No se pudo abrir la sesión de la mesa.")
        else:
            access.accepting_guests = True
            access.save(update_fields=["accepting_guests"])
            current = access.sessions.filter(status=TableSession.Status.OPEN).first()
            if current:
                session = current
            else:
                try:
                    session = TableSession.objects.create(access=access)
                    created = True
                except IntegrityError:
                    session = access.sessions.filter(status=TableSession.Status.OPEN).first()
                    if session is None:
                        raise
        if session is None:
            raise ValueError("No se pudo actualizar la sesión.")
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "session": _serialize_session(
            session, floor["id"], table_id,
            f'{location["name"]} · Silla {seat_index + 1}' if seat_index is not None else location["name"],
            seat_index, floor["name"],
        ),
    }, status=201 if created else 200)


@require_http_methods(["GET", "POST"])
@csrf_protect
def guest_orders(request):
    if request.method == "GET":
        floor_id = request.GET.get("floorId", "")
        try:
            table_id = int(request.GET.get("tableId", ""))
        except (TypeError, ValueError):
            return JsonResponse({"error": "La mesa solicitada no es válida."}, status=400)
        if not floor_id or len(floor_id) > 64 or table_id < 1:
            return JsonResponse({"error": "La mesa solicitada no es válida."}, status=400)
        try:
            access, floor, location = _table_access_from_token(request.GET.get("qrToken", ""))
        except ValueError as error:
            return JsonResponse({"error": str(error)}, status=404)
        if access.floor_id != floor_id or access.table_id != table_id:
            return JsonResponse({"error": "El código QR no corresponde a esta mesa."}, status=403)
        session = access.sessions.order_by("-opened_at", "-pk").first()
        if session is None or session.status != TableSession.Status.OPEN:
            return JsonResponse({"error": "La sesión de esta mesa está cerrada. Solicita ayuda al personal."}, status=410)
        if session.approval_status != TableSession.ApprovalStatus.APPROVED:
            return JsonResponse({"error": "Espera a que el mesero apruebe tu acceso al menú."}, status=403)
        now = timezone.now()
        if session.last_activity_at is None or now - session.last_activity_at >= timedelta(seconds=15):
            TableSession.objects.filter(pk=session.pk, status=TableSession.Status.OPEN).update(last_activity_at=now)
            session.last_activity_at = now
        open_sessions = TableSession.objects.filter(
            access__floor_id=floor_id,
            access__table_id=table_id,
            status=TableSession.Status.OPEN,
        )
        latest_waiter_call = session.waiter_calls.order_by("-created_at", "-pk").first()
        return JsonResponse({
            "table": {
                "floorId": floor["id"],
                "floorName": floor["name"],
                "tableId": access.table_id,
                "tableName": f'{location["name"]} · Silla {access.seat_index + 1}' if access.seat_index is not None else location["name"],
                "seats": location["seats"],
                "seatIndex": access.seat_index,
                "sessionId": str(session.pk),
            },
            "members": list(
                Order.objects.filter(
                    session__in=open_sessions,
                    floor_id=floor_id,
                    table_id=table_id,
                    is_voided=False,
                ).order_by("customer").values_list("customer", flat=True).distinct()
            ),
            "orders": _orders_for_table(
                floor_id,
                table_id,
                active_sessions_only=True,
                unpaid_only=True,
            ),
            "waiterCall": _serialize_waiter_call(latest_waiter_call) if latest_waiter_call else None,
            "requireOrderApproval": BusinessProfile.get_current().require_guest_order_approval,
        })
    try:
        payload = _json_body(request)
        access, floor, _location = _table_access_from_token(payload.get("qrToken", ""))
        if access.floor_id != payload.get("floorId") or access.table_id != payload.get("tableId"):
            return JsonResponse({"error": "El código QR no corresponde a esta mesa."}, status=403)
        session = access.sessions.filter(status=TableSession.Status.OPEN).first()
        if session is None:
            return JsonResponse({"error": "La sesión de esta mesa está cerrada. Solicita ayuda al personal."}, status=410)
        if session.approval_status != TableSession.ApprovalStatus.APPROVED:
            return JsonResponse({"error": "Espera a que el mesero apruebe tu acceso al menú."}, status=403)
        raw_client_id = payload.get("clientId")
        if raw_client_id is not None:
            if not isinstance(raw_client_id, str):
                raise ValueError("No se pudo identificar este dispositivo.")
            try:
                client_id = uuid.UUID(raw_client_id)
            except (TypeError, ValueError):
                raise ValueError("No se pudo identificar este dispositivo.") from None
            if not GuestTablePresence.objects.filter(client_id=client_id, session=session).exists():
                return JsonResponse({"error": "No se pudo confirmar la sesión de este dispositivo."}, status=403)
        if access.seat_index is not None:
            payload["seatIndex"] = access.seat_index
        if _seat_is_blocked(access, payload.get("seatIndex")):
            return JsonResponse({"error": "Esta silla no está habilitada. Pide al personal que la habilite."}, status=409)
        created = _create_order(
            payload,
            session=session,
            guest_client_id=client_id if raw_client_id is not None else None,
            approved=not BusinessProfile.get_current().require_guest_order_approval,
        )
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"order": created}, status=201)


@require_http_methods(["POST"])
@csrf_protect
def create_guest_payment_request(request):
    try:
        payload, proof = _payment_request_body(request)
        token = payload.get("qrToken", "")
        access, floor, location = _table_access_from_token(token)
        customer = payload.get("customer")
        scope = payload.get("scope")
        method = payload.get("method")
        if not isinstance(customer, str) or not customer.strip() or len(customer.strip()) > 80:
            raise ValueError("Escribe tu nombre para identificar la solicitud.")
        if scope not in PaymentRequest.Scope.values:
            raise ValueError("Selecciona si pagarás tu consumo o la cuenta completa.")
        if method not in {Payment.Method.CASH, Payment.Method.CARD, Payment.Method.SINPE}:
            raise ValueError("Selecciona efectivo, tarjeta o SINPE Móvil.")
        if method == Payment.Method.SINPE and proof is None:
            raise ValueError("Adjunta la captura del pago SINPE.")
        if method != Payment.Method.SINPE and proof is not None:
            raise ValueError("Solo se adjuntan capturas para pagos SINPE.")

        payment_request_id = uuid.uuid4()
        with transaction.atomic():
            access_session = TableSession.objects.select_for_update().filter(
                access=access,
                status=TableSession.Status.OPEN,
            ).first()
            if access_session is None:
                return JsonResponse({"error": "La sesión de esta mesa está cerrada."}, status=410)
            if access_session.approval_status != TableSession.ApprovalStatus.APPROVED:
                return JsonResponse({"error": "Espera a que el mesero apruebe tu acceso al menú."}, status=403)
            open_sessions = list(
                TableSession.objects.select_for_update()
                .filter(
                    access__floor_id=access.floor_id,
                    access__table_id=access.table_id,
                    status=TableSession.Status.OPEN,
                    approval_status=TableSession.ApprovalStatus.APPROVED,
                )
                .select_related("access")
            )
            locked_session = next((item for item in open_sessions if item.access_id == access.pk), None)
            if locked_session is None:
                return JsonResponse({"error": "La sesión de esta mesa está cerrada."}, status=410)
            orders_for_session = list(
                Order.objects.select_for_update().filter(
                    session__in=open_sessions,
                    floor_id=access.floor_id,
                    table_id=access.table_id,
                    is_voided=False,
                ).prefetch_related("items").order_by("created_at")
            )
            paid = _paid_by_order(access.floor_id, access.table_id)
            allocations = []
            order_ids = set()
            for order in orders_for_session:
                if scope == PaymentRequest.Scope.CUSTOMER and order.customer.casefold() != customer.strip().casefold():
                    continue
                total = _order_amounts(order)["total"]
                due = max(Decimal("0.00"), total - paid.get(str(order.pk), Decimal("0.00")))
                if due > 0:
                    allocations.append({"orderId": str(order.pk), "amount": str(due)})
                    order_ids.add(str(order.pk))
            if not allocations:
                raise ValueError(
                    "No hay saldo pendiente para tu consumo." if scope == PaymentRequest.Scope.CUSTOMER
                    else "La cuenta de esta mesa ya está pagada."
                )
            amount = sum((Decimal(item["amount"]) for item in allocations), Decimal("0.00"))
            if amount > Decimal("99999999.99"):
                raise ValueError("El saldo de la cuenta supera el límite permitido para un cobro.")
            details = {}
            if method == Payment.Method.SINPE:
                details = _validate_payment_details(method, {
                    "reference": payload.get("reference"),
                    "payerPhone": payload.get("payerPhone"),
                }, amount)
            for pending in PaymentRequest.objects.filter(
                session__in=open_sessions,
                status=PaymentRequest.Status.PENDING,
            ).only("allocations"):
                if order_ids.intersection(str(item.get("orderId")) for item in pending.allocations):
                    return JsonResponse({
                        "error": "Ya hay una solicitud pendiente para parte de esta cuenta. Espera a que el personal la revise.",
                    }, status=409)
            payment_request = PaymentRequest.objects.create(
                id=payment_request_id,
                session=locked_session,
                floor_name=floor["name"],
                table_name=location["name"],
                scope=scope,
                customer=customer.strip(),
                method=method,
                amount=amount,
                allocations=allocations,
                details=details,
            )
            if proof is not None:
                payment_request.proof_path = _save_payment_proof(proof, payment_request_id, access.table_id)
                payment_request.save(update_fields=["proof_path"])
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"paymentRequest": _serialize_payment_request(payment_request)}, status=201)


@require_http_methods(["GET"])
@csrf_protect
def guest_payment_request_status(request, request_id):
    try:
        access, _floor, _location = _table_access_from_token(request.GET.get("qrToken", ""))
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=404)
    try:
        payment_request = PaymentRequest.objects.get(pk=request_id, session__access=access)
    except PaymentRequest.DoesNotExist:
        return JsonResponse({"error": "No se encontró la solicitud de pago."}, status=404)
    receipt = None
    if payment_request.status == PaymentRequest.Status.APPROVED and payment_request.payment_id:
        saved_receipt = PaymentReceipt.objects.filter(payment_id=payment_request.payment_id).first()
        if saved_receipt:
            receipt = {
                "number": saved_receipt.number,
                "isFinal": saved_receipt.is_final,
                "createdAt": saved_receipt.created_at.isoformat(),
                "snapshot": saved_receipt.snapshot,
            }
    return JsonResponse({
        "id": str(payment_request.pk),
        "folio": payment_request.folio,
        "status": payment_request.status,
        "method": payment_request.method,
        "amount": float(payment_request.amount),
        "rejectionReason": payment_request.rejection_reason,
        "reviewedAt": payment_request.reviewed_at.isoformat() if payment_request.reviewed_at else None,
        "receipt": receipt,
    })


@require_http_methods(["GET"])
@csrf_protect
def payment_requests(request):
    if not _allowed(request, "view_payments", "view_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar solicitudes de pago."}, status=status)
    requests = PaymentRequest.objects.select_related("session__access", "payment")
    floor_id = request.GET.get("floorId", "")
    if floor_id:
        if len(floor_id) > 64:
            return JsonResponse({"error": "Selecciona un piso válido."}, status=400)
        requests = requests.filter(session__access__floor_id=floor_id)
    if request.GET.get("status") == PaymentRequest.Status.PENDING:
        requests = requests.filter(status=PaymentRequest.Status.PENDING)
    else:
        requests = requests[:100]
    return JsonResponse({
        "paymentRequests": [_serialize_payment_request(item) for item in requests],
        "requireCardRequestDetails": BusinessProfile.get_current().require_card_request_details,
    })


@require_http_methods(["POST"])
@csrf_protect
def review_payment_request(request, request_id):
    if not _allowed(request, "manage_payments", "manage_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para revisar solicitudes de pago."}, status=status)
    receipt = None
    session_reset = False
    try:
        payload = _json_body(request)
        action = payload.get("action")
        if action not in {"approve", "reject"}:
            raise ValueError("Selecciona confirmar o rechazar la solicitud.")
        reason = payload.get("reason", "")
        if not isinstance(reason, str) or len(reason.strip()) > 240:
            raise ValueError("La explicación no puede superar 240 caracteres.")
        with transaction.atomic():
            cash_session = _require_open_cash() if action == "approve" else None
            payment_request = PaymentRequest.objects.select_for_update().select_related(
                "session__access",
            ).get(pk=request_id)
            if payment_request.status != PaymentRequest.Status.PENDING:
                return JsonResponse({"error": "Esta solicitud ya fue revisada."}, status=409)
            locked_session = TableSession.objects.select_for_update().get(pk=payment_request.session_id)
            access = payment_request.session.access
            open_sessions = list(
                TableSession.objects.select_for_update()
                .filter(
                    access__floor_id=access.floor_id,
                    access__table_id=access.table_id,
                    status=TableSession.Status.OPEN,
                )
                .select_related("access")
            )
            if locked_session.status != TableSession.Status.OPEN:
                return JsonResponse({"error": "La sesión de la mesa ya fue cerrada."}, status=409)
            if action == "reject":
                payment_request.status = PaymentRequest.Status.REJECTED
                payment_request.rejection_reason = reason.strip() or "Consulta al personal para más información."
                payment_request.reviewed_by = request.user
                payment_request.reviewed_at = timezone.now()
                payment_request.save(update_fields=["status", "rejection_reason", "reviewed_by", "reviewed_at"])
                session_reset = _rollover_table_session_if_settled(
                    access.floor_id,
                    access.table_id,
                    request.user,
                )
            else:
                if payment_request.method == Payment.Method.SINPE and _private_proof_file(payment_request) is None:
                    raise ValueError("No se encontró la captura SINPE. Solicita que el cliente la envíe de nuevo.")
                details = payment_request.details if payment_request.method == Payment.Method.SINPE else payload.get("details", {})
                if payment_request.method == Payment.Method.CARD and not BusinessProfile.get_current().require_card_request_details and details == {}:
                    payment_details = {}
                else:
                    payment_details = _validate_payment_details(payment_request.method, details, payment_request.amount, require_cash_received=payment_request.method == Payment.Method.CASH)
                allocation_ids = [str(item.get("orderId", "")) for item in payment_request.allocations]
                table_orders = {
                    str(order.pk): order
                    for order in Order.objects.select_for_update().filter(
                        pk__in=allocation_ids,
                        session__in=open_sessions,
                        floor_id=access.floor_id,
                        table_id=access.table_id,
                        is_voided=False,
                    ).prefetch_related("items")
                }
                if len(table_orders) != len(allocation_ids):
                    return JsonResponse({"error": "La cuenta cambió. Actualiza la mesa antes de confirmar."}, status=409)
                paid = _paid_by_order(access.floor_id, access.table_id)
                allocated_total = Decimal("0.00")
                for allocation in payment_request.allocations:
                    order_id = str(allocation["orderId"])
                    amount = Decimal(str(allocation["amount"]))
                    order = table_orders[order_id]
                    total = _order_amounts(order)["total"]
                    due = max(Decimal("0.00"), total - paid.get(order_id, Decimal("0.00")))
                    if not amount.is_finite() or amount <= 0 or amount > due:
                        return JsonResponse({
                            "error": "El saldo cambió desde que se solicitó el pago. Actualiza la mesa y crea una nueva solicitud.",
                        }, status=409)
                    allocated_total += amount
                if allocated_total != payment_request.amount:
                    return JsonResponse({"error": "El total de la solicitud ya no coincide con la cuenta."}, status=409)
                payment = Payment.objects.create(
                    floor_id=access.floor_id,
                    table_id=access.table_id,
                    amount=payment_request.amount,
                    method=payment_request.method,
                    customer=payment_request.customer,
                    allocations=payment_request.allocations,
                    details=payment_details,
                    recorded_by=request.user,
                    cash_session=cash_session,
                )
                _consume_paid_order_inventory(payment.allocations, payment.floor_id, payment.table_id)
                receipt = _create_payment_receipt(payment)
                payment_request.status = PaymentRequest.Status.APPROVED
                payment_request.payment = payment
                payment_request.reviewed_by = request.user
                payment_request.reviewed_at = timezone.now()
                payment_request.save(update_fields=["status", "payment", "reviewed_by", "reviewed_at"])
                session_reset = _rollover_table_session_if_settled(
                    access.floor_id,
                    access.table_id,
                    request.user,
                )
    except PaymentRequest.DoesNotExist:
        return JsonResponse({"error": "No se encontró la solicitud de pago."}, status=404)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "paymentRequest": _serialize_payment_request(payment_request),
        "receipt": receipt,
        "sessionReset": session_reset,
    })


@require_http_methods(["GET"])
@csrf_protect
def payment_request_proof(request, request_id):
    if not _allowed(request, "view_payments", "view_orders"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para ver comprobantes de pago."}, status=status)
    try:
        payment_request = PaymentRequest.objects.get(pk=request_id)
    except PaymentRequest.DoesNotExist:
        return JsonResponse({"error": "No se encontró el comprobante."}, status=404)
    if not payment_request.proof_path:
        return JsonResponse({"error": "Esta solicitud no tiene una captura adjunta."}, status=404)
    proof_path = _private_proof_file(payment_request)
    if proof_path is None:
        return JsonResponse({"error": "No se encontró el archivo del comprobante."}, status=404)
    content_type = mimetypes.guess_type(proof_path.name)[0] or "application/octet-stream"
    response = FileResponse(proof_path.open("rb"), content_type=content_type)
    response["Content-Disposition"] = f'inline; filename="{payment_request.folio}.{proof_path.suffix.lstrip(".")}"'
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@require_http_methods(["PATCH"])
@csrf_protect
@transaction.atomic
def update_order_item(request, item_id):
    if not request.user.is_authenticated:
        return JsonResponse({"error": "Inicia sesión para actualizar los pedidos."}, status=401)
    try:
        payload = _json_body(request)
        status = payload.get("status")
        item = OrderItem.objects.select_for_update().select_related("order").get(pk=item_id)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    except OrderItem.DoesNotExist:
        return JsonResponse({"error": "No se encontró el producto del pedido."}, status=404)
    if status not in OrderItem.Status.values:
        return JsonResponse({"error": "El estado del producto no es válido."}, status=400)
    if item.order.is_voided or item.approval_status != OrderItem.ApprovalStatus.APPROVED:
        return JsonResponse({"error": "El pedido debe estar aprobado y activo antes de actualizar sus productos."}, status=409)
    if status == OrderItem.Status.DELIVERED:
        if not _allowed(request, "deliver_orders", "manage_orders"):
            return JsonResponse({"error": "No tienes permiso para entregar pedidos."}, status=403)
        if item.status == OrderItem.Status.DELIVERED:
            return JsonResponse({"id": str(item.pk), "status": item.status})
        if item.status not in {OrderItem.Status.READY, OrderItem.Status.WAITING_WAITER}:
            return JsonResponse({"error": "El producto debe estar listo antes de marcarlo como entregado."}, status=409)
        item.delivered_at = timezone.now()
        item.delivered_by = request.user
    elif item.status == OrderItem.Status.DELIVERED:
        return JsonResponse({"error": "No se puede cambiar el estado de un producto que ya fue entregado."}, status=409)
    elif (
        status == OrderItem.Status.READY
        and item.fulfillment == OrderItem.Fulfillment.KITCHEN
        and _allowed(request, "deliver_orders")
    ):
        if item.status not in {OrderItem.Status.PENDING, OrderItem.Status.COOKING}:
            return JsonResponse({"error": "El producto ya no está pendiente de preparación."}, status=409)
        item.ready_source = OrderItem.ReadySource.WAITER
        item.ready_by = request.user
        item.ready_at = timezone.now()
    elif status in {
        OrderItem.Status.PENDING,
        OrderItem.Status.COOKING,
        OrderItem.Status.READY,
    } and item.fulfillment == OrderItem.Fulfillment.KITCHEN:
        if not _allowed(request, "manage_kitchen", "manage_orders"):
            return JsonResponse({"error": "No tienes permiso para actualizar la comanda de cocina."}, status=403)
        if status == OrderItem.Status.READY:
            item.ready_source = OrderItem.ReadySource.KITCHEN
            item.ready_by = request.user
            item.ready_at = timezone.now()
        else:
            item.ready_source = ""
            item.ready_by = None
            item.ready_at = None
    else:
        return JsonResponse({"error": "Los pedidos solo se pueden marcar como entregados desde el panel administrativo."}, status=400)
    if item.status != status and item.fulfillment == OrderItem.Fulfillment.KITCHEN and status != OrderItem.Status.DELIVERED:
        item.preparation_changed_at = timezone.now()
    item.status = status
    item.save(update_fields=[
        "status",
        "ready_source",
        "ready_by",
        "ready_at",
        "delivered_at",
        "delivered_by",
        "preparation_changed_at",
    ])
    if status == OrderItem.Status.DELIVERED:
        _rollover_table_session_if_settled(
            item.order.floor_id,
            item.order.table_id,
            request.user,
        )
    return JsonResponse({"id": str(item.pk), "status": item.status})


@require_http_methods(["GET", "POST"])
@csrf_protect
def payments(request):
    if not _allowed(request, "view_payments"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para ver los cobros."}, status=status)
    if request.method == "GET":
        floor_id = request.GET.get("floorId", "")
        table_value = request.GET.get("tableId", "")
        if not floor_id and not table_value:
            summaries = []
            for table_floor, table_id in Order.objects.order_by().values_list("floor_id", "table_id").distinct():
                if table_floor == "mostrador":
                    continue
                table_orders = _orders_for_table(table_floor, table_id, active_orders_only=True)
                if not table_orders:
                    continue
                summaries.append({
                    "floorId": table_floor,
                    "floorName": table_orders[0]["floorName"],
                    "tableId": table_id,
                    "tableName": table_orders[0]["tableName"],
                    "orders": table_orders,
                    "total": sum(order["total"] for order in table_orders),
                    "paid": sum(order["paid"] for order in table_orders),
                    "balanceDue": sum(order["balanceDue"] for order in table_orders),
                })
            return JsonResponse({"tables": summaries})
        try:
            table_id = int(table_value)
        except (TypeError, ValueError):
            return JsonResponse({"error": "Selecciona una mesa válida."}, status=400)
        if not floor_id or table_id < 1:
            return JsonResponse({"error": "Selecciona una mesa válida."}, status=400)
        table_orders = _orders_for_table(floor_id, table_id, active_orders_only=True)
        return JsonResponse({"payments": [
            {
                "id": payment.pk,
                "amount": float(payment.amount),
                "method": payment.method,
                "customer": payment.customer,
                "details": payment.details,
                "createdAt": payment.created_at.isoformat(),
            }
            for payment in Payment.objects.filter(floor_id=floor_id, table_id=table_id)
        ], "orders": table_orders})
    if not _allowed(request, "manage_payments"):
        return JsonResponse({"error": "No tienes permiso para registrar cobros."}, status=403)
    try:
        payload = _json_body(request)
        floor_id = payload.get("floorId")
        table_id = payload.get("tableId")
        customer = payload.get("customer", "")
        method = payload.get("method")
        raw_details = payload.get("details", {})
        amount = Decimal(str(payload.get("amount")))
        if not isinstance(floor_id, str) or not floor_id.strip() or len(floor_id) > 64:
            raise ValueError("Selecciona un piso válido.")
        if type(table_id) is not int or table_id < 1:
            raise ValueError("Selecciona una mesa válida.")
        if not isinstance(customer, str) or len(customer) > 80:
            raise ValueError("El comensal seleccionado no es válido.")
        if method not in Payment.Method.values:
            raise ValueError("Selecciona un método de pago válido.")
        if not amount.is_finite() or amount <= 0 or amount > Decimal("99999999.99"):
            raise ValueError("El monto debe ser mayor que cero.")
        details = _validate_payment_details(method, raw_details, amount, require_cash_received=method == Payment.Method.CASH)
    except (ValueError, InvalidOperation, TypeError) as error:
        message = str(error) or "El monto del cobro no es válido."
        return JsonResponse({"error": message}, status=400)
    try:
        with transaction.atomic():
            cash_session = _require_open_cash()
            table_orders = list(
                Order.objects.select_for_update().filter(floor_id=floor_id.strip(), table_id=table_id, is_voided=False)
                .prefetch_related("items")
                .order_by("created_at")
            )
            paid = _paid_by_order(floor_id.strip(), table_id)
            allocations = []
            remaining_amount = amount.quantize(Decimal("0.01"))
            eligible = [order for order in table_orders if not customer or order.customer == customer]
            for order in eligible:
                total = _order_amounts(order)["total"]
                due = max(Decimal("0.00"), total - paid.get(str(order.pk), Decimal("0.00")))
                allocation = min(due, remaining_amount)
                if allocation > 0:
                    allocations.append({"orderId": str(order.pk), "amount": str(allocation)})
                    remaining_amount -= allocation
                if remaining_amount <= 0:
                    break
            if remaining_amount > 0:
                return JsonResponse({"error": "El monto supera el saldo pendiente de la selección."}, status=400)
            if not allocations:
                return JsonResponse({"error": "La selección no tiene saldo pendiente."}, status=400)
            payment = Payment.objects.create(
                floor_id=floor_id.strip(),
                table_id=table_id,
                amount=amount.quantize(Decimal("0.01")),
                method=method,
                customer=customer.strip(),
                allocations=allocations,
                details=details,
                recorded_by=request.user,
                cash_session=cash_session,
            )
            _consume_paid_order_inventory(payment.allocations, payment.floor_id, payment.table_id)
            receipt = _create_payment_receipt(payment)
            session_reset = _rollover_table_session_if_settled(
                floor_id.strip(),
                table_id,
                request.user,
            )
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "payment": {
            "id": payment.pk,
            "amount": float(payment.amount),
            "method": payment.method,
            "customer": payment.customer,
            "details": payment.details,
            "createdAt": payment.created_at.isoformat(),
        },
        "receipt": receipt,
        "allocations": allocations,
        "sessionReset": session_reset,
    }, status=201)


@require_GET
@csrf_protect
def receipts(request):
    if not _allowed(request, "view_payments"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar los comprobantes guardados."}, status=status)
    saved = PaymentReceipt.objects.select_related("payment")[:100]
    return JsonResponse({"receipts": [_receipt_json(receipt) for receipt in saved]})
