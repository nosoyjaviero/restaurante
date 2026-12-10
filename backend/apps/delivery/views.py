import json
import math
import os
import re
import secrets
from datetime import timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.contrib.auth import authenticate, get_user_model, login, logout
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import F
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from apps.menu.models import DailyProductStock, MenuProduct
from apps.menu.pricing import effective_price
from apps.restaurants.models import BusinessProfile

from .models import DeliveryDriver, DeliveryOffer, DeliveryOrder, DeliveryOrderStock, DeliverySettings

User = get_user_model()
ORS_DIRECTIONS_URL = "https://api.openrouteservice.org/v2/directions/driving-car/json"
MAX_ORDER_LINES = 30


def _json_body(request):
    try:
        body = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return body if isinstance(body, dict) else None


def _staff_allowed(request):
    return bool(
        request.user.is_authenticated
        and request.user.is_staff
        and (
            request.user.is_superuser
            or request.user.has_perm("restaurants.manage_orders")
            or request.user.has_perm("restaurants.manage_business")
        )
    )


def _staff_error(request):
    if _staff_allowed(request):
        return None
    return JsonResponse(
        {"error": "Inicia sesión con permiso para administrar pedidos y delivery."},
        status=401 if not request.user.is_authenticated else 403,
    )


def _coordinates(latitude, longitude):
    try:
        lat = Decimal(str(latitude))
        lng = Decimal(str(longitude))
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError("Selecciona una ubicación válida en el mapa.") from None
    if not lat.is_finite() or not lng.is_finite() or not Decimal("-90") <= lat <= Decimal("90") or not Decimal("-180") <= lng <= Decimal("180"):
        raise ValueError("Selecciona una ubicación válida en el mapa.")
    return lat.quantize(Decimal("0.000001")), lng.quantize(Decimal("0.000001"))


def _route_distance_km(settings_obj, latitude, longitude):
    if not settings_obj.routes_configured:
        raise ValueError("El servicio de rutas o la ubicación del restaurante todavía no están configurados.")
    payload = json.dumps({
        "coordinates": [
            [float(settings_obj.restaurant_longitude), float(settings_obj.restaurant_latitude)],
            [float(longitude), float(latitude)],
        ],
    }).encode("utf-8")
    request = Request(
        ORS_DIRECTIONS_URL,
        data=payload,
        headers={
            "Authorization": os.environ["OPENROUTESERVICE_API_KEY"],
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=8) as response:
            result = json.loads(response.read())
        distance_meters = Decimal(str(result["features"][0]["properties"]["summary"]["distance"]))
    except (HTTPError, URLError, TimeoutError, OSError, KeyError, IndexError, TypeError, ValueError):
        raise ValueError("No se pudo calcular la ruta. Inténtalo de nuevo más tarde.") from None
    if not distance_meters.is_finite() or distance_meters <= 0:
        raise ValueError("La ruta seleccionada no tiene una distancia válida.")
    return (distance_meters / Decimal("1000")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _distance_km(first_latitude, first_longitude, second_latitude, second_longitude):
    lat1, lon1, lat2, lon2 = map(math.radians, map(float, (
        first_latitude, first_longitude, second_latitude, second_longitude,
    )))
    delta_lat = lat2 - lat1
    delta_lon = lon2 - lon1
    haversine = math.sin(delta_lat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(delta_lon / 2) ** 2
    return round(6371 * 2 * math.asin(math.sqrt(haversine)), 2)


def _delivery_fee(settings_obj, distance_km):
    amount = max(
        settings_obj.minimum_fee,
        settings_obj.base_fee + settings_obj.fee_per_km * distance_km,
    )
    return amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _rate_limit(request, bucket, limit, timeout):
    ip_address = request.META.get("REMOTE_ADDR", "unknown")
    cache_key = f"{bucket}:" + re.sub(r"[^a-zA-Z0-9:._-]", "", ip_address)
    cache.add(cache_key, 0, timeout=timeout)
    return cache.incr(cache_key) <= limit


def _settings_json(settings_obj):
    return {
        "enabled": settings_obj.enabled and settings_obj.routes_configured,
        "configured": settings_obj.routes_configured,
        "restaurantLatitude": float(settings_obj.restaurant_latitude) if settings_obj.restaurant_latitude is not None else None,
        "restaurantLongitude": float(settings_obj.restaurant_longitude) if settings_obj.restaurant_longitude is not None else None,
        "baseFee": float(settings_obj.base_fee),
        "feePerKm": float(settings_obj.fee_per_km),
        "minimumFee": float(settings_obj.minimum_fee),
        "maxDistanceKm": float(settings_obj.max_distance_km),
        "pickupTimeoutMinutes": settings_obj.pickup_timeout_minutes,
        "offerRadiusKm": float(settings_obj.offer_radius_km),
        "offerRadiusStepKm": float(settings_obj.offer_radius_step_km),
        "offerBatchSize": settings_obj.offer_batch_size,
        "offerTimeoutSeconds": settings_obj.offer_timeout_seconds,
    }


def _order_json(order, include_address=True, include_driver=True, include_phone=True):
    data = {
        "id": str(order.pk),
        "reference": order.reference,
        "customerName": order.customer_name,
        **({"customerPhone": order.customer_phone} if include_phone else {}),
        "items": order.items,
        "subtotal": float(order.subtotal),
        "taxRate": float(order.tax_rate),
        "taxAmount": float(order.tax_amount),
        "deliveryFee": float(order.delivery_fee),
        "total": float(order.total),
        "distanceKm": float(order.distance_km),
        "paymentMethod": order.payment_method,
        "paymentStatus": order.payment_status,
        "status": order.status,
        "createdAt": order.created_at.isoformat(),
        "pickupDeadline": order.pickup_deadline.isoformat() if order.pickup_deadline else None,
        "driver": {
            "name": order.driver.full_name,
            "phone": order.driver.phone,
            "latitude": float(order.driver.latitude) if order.driver.latitude is not None else None,
            "longitude": float(order.driver.longitude) if order.driver.longitude is not None else None,
        } if include_driver and order.driver_id else None,
    }
    if include_address:
        data.update({
            "address": order.address,
            "landmark": order.landmark,
            "latitude": float(order.latitude),
            "longitude": float(order.longitude),
        })
    return data


def _release_order_stock(order):
    for reservation in order.stock_reservations.select_for_update().filter(reserved=True):
        stock = DailyProductStock.objects.filter(
            product_id=reservation.product_id,
            business_date=reservation.business_date,
            reserved_quantity__gte=reservation.quantity,
        )
        if stock.update(reserved_quantity=F("reserved_quantity") - reservation.quantity) != 1:
            raise RuntimeError("No se pudo devolver el cupo diario de un producto.")
        reservation.reserved = False
        reservation.save(update_fields=["reserved"])


def _create_driver_offers(order, settings_obj, batch_number):
    if (
        not settings_obj.enabled
        or not settings_obj.routes_configured
        or order.status != DeliveryOrder.Status.READY
        or order.driver_id
    ):
        return 0
    radius = min(
        settings_obj.offer_radius_km + settings_obj.offer_radius_step_km * (batch_number - 1),
        settings_obj.max_distance_km,
    )
    if batch_number > 1 and radius <= settings_obj.offer_radius_km + settings_obj.offer_radius_step_km * (batch_number - 2):
        return 0
    previously_offered = order.offers.values_list("driver_id", flat=True)
    drivers = list(
        DeliveryDriver.objects.filter(
            status=DeliveryDriver.Status.APPROVED,
            available=True,
            latitude__isnull=False,
            longitude__isnull=False,
            location_updated_at__gte=timezone.now() - timedelta(seconds=120),
        ).exclude(pk__in=previously_offered)
    )
    active_driver_ids = DeliveryOrder.objects.filter(
        status__in=[DeliveryOrder.Status.ASSIGNED, DeliveryOrder.Status.PICKED_UP],
    ).exclude(pk=order.pk).values_list("driver_id", flat=True)
    drivers = [driver for driver in drivers if driver.pk not in active_driver_ids]
    candidates = []
    for driver in drivers:
        distance = _distance_km(
            settings_obj.restaurant_latitude,
            settings_obj.restaurant_longitude,
            driver.latitude,
            driver.longitude,
        )
        if distance <= float(radius):
            candidates.append((distance, driver))
    candidates.sort(key=lambda candidate: candidate[0])
    expires_at = timezone.now() + timedelta(seconds=settings_obj.offer_timeout_seconds)
    created = 0
    for distance, driver in candidates[:settings_obj.offer_batch_size]:
        try:
            DeliveryOffer.objects.create(
                order=order,
                driver=driver,
                distance_km=Decimal(str(distance)).quantize(Decimal("0.01")),
                batch_number=batch_number,
                expires_at=expires_at,
            )
            created += 1
        except IntegrityError:
            continue
    return created


def _refresh_dispatch_state(order, settings_obj):
    now = timezone.now()
    if order.status == DeliveryOrder.Status.ASSIGNED and order.pickup_deadline and order.pickup_deadline <= now:
        order.driver = None
        order.pickup_deadline = None
        order.status = DeliveryOrder.Status.READY
        order.save(update_fields=["driver", "pickup_deadline", "status", "updated_at"])
    if order.status != DeliveryOrder.Status.READY:
        return
    expired = order.offers.filter(status=DeliveryOffer.Status.PENDING, expires_at__lte=now)
    if expired.exists():
        expired.update(status=DeliveryOffer.Status.EXPIRED)
    pending = order.offers.filter(status=DeliveryOffer.Status.PENDING, expires_at__gt=now).exists()
    if pending:
        return
    next_batch = order.dispatch_batch + 1
    next_radius = min(
        settings_obj.offer_radius_km + settings_obj.offer_radius_step_km * (next_batch - 1),
        settings_obj.max_distance_km,
    )
    current_radius = min(
        settings_obj.offer_radius_km + settings_obj.offer_radius_step_km * (order.dispatch_batch - 1),
        settings_obj.max_distance_km,
    ) if order.dispatch_batch > 0 else Decimal("0")
    if order.dispatch_batch and next_radius <= current_radius:
        return
    order.dispatch_batch = next_batch
    order.save(update_fields=["dispatch_batch", "updated_at"])
    _create_driver_offers(order, settings_obj, next_batch)


def _expire_and_dispatch():
    settings_obj = DeliverySettings.get_current()
    if not settings_obj.enabled or not settings_obj.routes_configured:
        return
    with transaction.atomic():
        orders = DeliveryOrder.objects.select_for_update().filter(
            status__in=[DeliveryOrder.Status.READY, DeliveryOrder.Status.ASSIGNED],
        ).order_by("created_at")
        for order in orders:
            _refresh_dispatch_state(order, settings_obj)


@require_GET
def delivery_settings_public(request):
    settings_obj = DeliverySettings.get_current()
    return JsonResponse({"delivery": _settings_json(settings_obj)})


@require_POST
@csrf_protect
def delivery_quote(request):
    if not _rate_limit(request, "delivery-quote", 10, 60):
        return JsonResponse({"error": "Espera un minuto antes de calcular otra ruta."}, status=429)
    payload = _json_body(request)
    if payload is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    settings_obj = DeliverySettings.get_current()
    if not settings_obj.enabled or not settings_obj.routes_configured:
        return JsonResponse({"error": "La tarifa de delivery todavía no está configurada."}, status=503)
    try:
        latitude, longitude = _coordinates(payload.get("latitude"), payload.get("longitude"))
        distance_km = _route_distance_km(settings_obj, latitude, longitude)
        if distance_km > settings_obj.max_distance_km:
            raise ValueError("La dirección está fuera de nuestra zona de entrega.")
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({
        "distanceKm": float(distance_km),
        "deliveryFee": float(_delivery_fee(settings_obj, distance_km)),
    })


@require_POST
@csrf_protect
def create_delivery_order(request):
    if not _rate_limit(request, "delivery-order", 3, 60):
        return JsonResponse({"error": "Espera un minuto antes de enviar otro pedido."}, status=429)
    payload = _json_body(request)
    if payload is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    settings_obj = DeliverySettings.get_current()
    if not settings_obj.enabled or not settings_obj.routes_configured:
        return JsonResponse({"error": "La tienda de delivery todavía no está habilitada."}, status=503)
    try:
        name = payload.get("customerName", "").strip()
        phone = payload.get("customerPhone", "").strip()
        address = payload.get("address", "").strip()
        landmark = payload.get("landmark", "").strip()
        payment_method = payload.get("paymentMethod")
        if not isinstance(name, str) or not 2 <= len(name) <= 100:
            raise ValueError("Escribe tu nombre.")
        if not isinstance(phone, str) or not 8 <= len(phone) <= 32:
            raise ValueError("Escribe un teléfono válido.")
        if not isinstance(address, str) or not 5 <= len(address) <= 240:
            raise ValueError("Escribe una dirección de entrega válida.")
        if not isinstance(landmark, str) or len(landmark) > 240:
            raise ValueError("La referencia no puede superar 240 caracteres.")
        if payment_method not in DeliveryOrder.PaymentMethod.values:
            raise ValueError("Selecciona efectivo o SINPE Móvil.")
        latitude, longitude = _coordinates(payload.get("latitude"), payload.get("longitude"))
        distance_km = _route_distance_km(settings_obj, latitude, longitude)
        if distance_km > settings_obj.max_distance_km:
            raise ValueError("La dirección está fuera de nuestra zona de entrega.")
        lines = payload.get("items")
        if not isinstance(lines, list) or not 1 <= len(lines) <= MAX_ORDER_LINES:
            raise ValueError("Agrega entre 1 y 30 productos.")
        quantities = {}
        for line in lines:
            if not isinstance(line, dict) or set(line) != {"productId", "quantity"}:
                raise ValueError("Uno de los productos no es válido.")
            product_id = int(line["productId"])
            quantity = line["quantity"]
            if type(quantity) is not int or not 1 <= quantity <= 30:
                raise ValueError("Cada producto debe tener una cantidad entre 1 y 30.")
            quantities[product_id] = quantities.get(product_id, 0) + quantity
        if len(quantities) != len(lines) or any(quantity > 30 for quantity in quantities.values()):
            raise ValueError("No repitas productos y limita cada uno a 30 unidades.")
        with transaction.atomic():
            products = {
                product.pk: product
                for product in MenuProduct.objects.select_for_update()
                .select_related("category", "discount_schedule")
                .filter(pk__in=quantities, available=True)
                .order_by("pk")
            }
            if len(products) != len(quantities):
                raise ValueError("Un producto ya no está disponible. Actualiza la tienda.")
            business_date = timezone.localdate()
            snapshots = []
            reservations = []
            subtotal = Decimal("0.00")
            ordered_at = timezone.now()
            for product_id, quantity in sorted(quantities.items()):
                product = products[product_id]
                stock, _ = DailyProductStock.objects.get_or_create(
                    product=product,
                    business_date=business_date,
                )
                if product.daily_limit is not None:
                    updated = DailyProductStock.objects.filter(
                        pk=stock.pk,
                        reserved_quantity__lte=product.daily_limit - quantity,
                    ).update(reserved_quantity=F("reserved_quantity") + quantity)
                    if updated != 1:
                        remaining = max(0, product.daily_limit - stock.reserved_quantity)
                        raise ValueError(f"{product.name} está agotado o solo quedan {remaining} unidades.")
                else:
                    DailyProductStock.objects.filter(pk=stock.pk).update(
                        reserved_quantity=F("reserved_quantity") + quantity,
                    )
                discount = getattr(product, "discount_schedule", None)
                unit_price, discount_amount = effective_price(product, discount, ordered_at)
                subtotal += unit_price * quantity
                snapshots.append({
                    "productId": str(product.pk),
                    "name": product.name,
                    "quantity": quantity,
                    "unitPrice": str(unit_price),
                    "emoji": product.emoji,
                    "imageUrl": product.image.url if product.image else "",
                    "discountAmount": str(discount_amount),
                })
                reservations.append(DeliveryOrderStock(
                    product=product,
                    business_date=business_date,
                    quantity=quantity,
                ))
            profile = BusinessProfile.get_current()
            delivery_fee = _delivery_fee(settings_obj, distance_km)
            tax_rate = profile.tax_rate if profile.tax_enabled else Decimal("0.00")
            tax_amount = (
                ((subtotal + delivery_fee) * tax_rate / Decimal("100")).quantize(
                    Decimal("0.01"),
                    rounding=ROUND_HALF_UP,
                )
                if tax_rate else Decimal("0.00")
            )
            order = DeliveryOrder.objects.create(
                reference=f"DEL-{timezone.localdate():%y%m%d}-{secrets.token_hex(3).upper()}",
                customer_name=name,
                customer_phone=phone,
                address=address,
                landmark=landmark,
                latitude=latitude,
                longitude=longitude,
                distance_km=distance_km,
                items=snapshots,
                subtotal=subtotal,
                tax_rate=tax_rate,
                tax_amount=tax_amount,
                delivery_fee=delivery_fee,
                total=subtotal + tax_amount + delivery_fee,
                payment_method=payment_method,
            )
            for reservation in reservations:
                reservation.order = order
            DeliveryOrderStock.objects.bulk_create(reservations)
    except (ValueError, TypeError, KeyError) as error:
        return JsonResponse({"error": str(error) or "Revisa los datos del pedido."}, status=400)
    return JsonResponse({
        "order": _order_json(order, include_address=False),
        "trackingToken": str(order.tracking_token),
    }, status=201)


@require_GET
def delivery_order_tracking(request, tracking_token):
    order = DeliveryOrder.objects.filter(tracking_token=tracking_token).select_related("driver").first()
    if order is None:
        return JsonResponse({"error": "No encontramos ese pedido."}, status=404)
    return JsonResponse({
        "order": _order_json(
            order,
            include_address=False,
            include_driver=False,
            include_phone=False,
        ),
    })


@require_http_methods(["POST"])
@csrf_protect
def register_driver(request):
    if not _rate_limit(request, "delivery-driver-register", 5, 3600):
        return JsonResponse({"error": "Has enviado varias solicitudes. Intenta de nuevo más tarde."}, status=429)
    payload = _json_body(request)
    if payload is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    name = payload.get("name")
    email = payload.get("email")
    phone = payload.get("phone")
    vehicle = payload.get("vehicle")
    plate = payload.get("plate", "")
    password = payload.get("password")
    if not isinstance(name, str) or not 2 <= len(name.strip()) <= 120:
        return JsonResponse({"error": "Escribe tu nombre completo."}, status=400)
    if not isinstance(email, str) or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email.strip()):
        return JsonResponse({"error": "Escribe un correo válido."}, status=400)
    if not isinstance(phone, str) or not 8 <= len(phone.strip()) <= 32:
        return JsonResponse({"error": "Escribe un teléfono válido."}, status=400)
    if vehicle not in DeliveryDriver.Vehicle.values:
        return JsonResponse({"error": "Selecciona un tipo de vehículo válido."}, status=400)
    if not isinstance(plate, str) or len(plate.strip()) > 16:
        return JsonResponse({"error": "La placa no puede superar 16 caracteres."}, status=400)
    if not isinstance(password, str) or len(password) < 12:
        return JsonResponse({"error": "La contraseña debe tener al menos 12 caracteres."}, status=400)
    normalized_email = email.strip().lower()
    if User.objects.filter(username__iexact=normalized_email).exists():
        return JsonResponse({"error": "Ya existe una cuenta con ese correo."}, status=409)
    try:
        with transaction.atomic():
            user = User.objects.create_user(
                username=normalized_email,
                email=normalized_email,
                password=password,
                is_active=True,
                is_staff=False,
            )
            DeliveryDriver.objects.create(
                user=user,
                full_name=name.strip(),
                phone=phone.strip(),
                vehicle=vehicle,
                plate=plate.strip().upper(),
            )
    except IntegrityError:
        return JsonResponse({"error": "No se pudo registrar la cuenta. Verifica si ya existe."}, status=409)
    return JsonResponse({"status": "pending", "message": "Recibimos tu solicitud. El restaurante revisará tus datos."}, status=201)


def _driver_for_request(request):
    if not request.user.is_authenticated:
        return None, JsonResponse({"error": "Inicia sesión como repartidor."}, status=401)
    try:
        driver = request.user.delivery_driver
    except DeliveryDriver.DoesNotExist:
        return None, JsonResponse({"error": "Esta cuenta no está registrada como repartidor."}, status=403)
    if driver.status != DeliveryDriver.Status.APPROVED:
        return None, JsonResponse({"error": "Tu cuenta todavía no está aprobada."}, status=403)
    return driver, None


@require_http_methods(["POST"])
@csrf_protect
def driver_login(request):
    payload = _json_body(request)
    if payload is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    email = str(payload.get("email", "")).strip().lower()
    password = payload.get("password")
    user = authenticate(request, username=email, password=password)
    if user is None or user.is_staff:
        return JsonResponse({"error": "El correo o la contraseña no son válidos."}, status=401)
    try:
        driver = user.delivery_driver
    except DeliveryDriver.DoesNotExist:
        return JsonResponse({"error": "Esta cuenta no está registrada como repartidor."}, status=403)
    if driver.status != DeliveryDriver.Status.APPROVED:
        return JsonResponse({"error": "Tu registro todavía está pendiente de aprobación."}, status=403)
    login(request, user)
    return JsonResponse({"driver": _driver_json(driver)})


@require_GET
def driver_status(request):
    if not request.user.is_authenticated:
        return JsonResponse({"authenticated": False})
    try:
        driver = request.user.delivery_driver
    except DeliveryDriver.DoesNotExist:
        return JsonResponse({"authenticated": False})
    if driver.status != DeliveryDriver.Status.APPROVED:
        return JsonResponse({"authenticated": False})
    return JsonResponse({"authenticated": True, "driver": _driver_json(driver)})


@require_POST
@csrf_protect
def driver_logout(request):
    driver, error = _driver_for_request(request)
    if error:
        return error
    driver.available = False
    driver.save(update_fields=["available"])
    logout(request)
    return JsonResponse({"authenticated": False})


def _driver_json(driver):
    return {
        "id": driver.pk,
        "name": driver.full_name,
        "phone": driver.phone,
        "vehicle": driver.vehicle,
        "plate": driver.plate,
        "available": driver.available,
        "latitude": float(driver.latitude) if driver.latitude is not None else None,
        "longitude": float(driver.longitude) if driver.longitude is not None else None,
    }


@require_http_methods(["GET", "POST"])
@csrf_protect
def driver_presence(request):
    driver, error = _driver_for_request(request)
    if error:
        return error
    if request.method == "GET":
        _expire_and_dispatch()
        offers = DeliveryOffer.objects.filter(
            driver=driver,
            status=DeliveryOffer.Status.PENDING,
            expires_at__gt=timezone.now(),
        ).select_related("order")
        active = DeliveryOrder.objects.filter(
            driver=driver,
            status__in=[DeliveryOrder.Status.ASSIGNED, DeliveryOrder.Status.PICKED_UP],
        ).first()
        return JsonResponse({
            "driver": _driver_json(driver),
            "offers": [{
                "id": offer.pk,
                "distanceKm": float(offer.distance_km),
                "expiresAt": offer.expires_at.isoformat(),
                "order": _order_json(offer.order),
            } for offer in offers],
            "activeOrder": _order_json(active) if active else None,
        })
    payload = _json_body(request)
    if payload is None or not isinstance(payload.get("available"), bool):
        return JsonResponse({"error": "El estado de disponibilidad no es válido."}, status=400)
    if payload["available"] and (driver.latitude is None or driver.longitude is None):
        return JsonResponse({"error": "Permite la ubicación del teléfono antes de ponerte disponible."}, status=400)
    if DeliveryOrder.objects.filter(driver=driver, status__in=[DeliveryOrder.Status.ASSIGNED, DeliveryOrder.Status.PICKED_UP]).exists() and not payload["available"]:
        return JsonResponse({"error": "Termina el viaje activo antes de desconectarte."}, status=409)
    driver.available = payload["available"]
    driver.save(update_fields=["available"])
    return JsonResponse({"driver": _driver_json(driver)})


@require_POST
@csrf_protect
def driver_location(request):
    driver, error = _driver_for_request(request)
    if error:
        return error
    payload = _json_body(request)
    if payload is None:
        return JsonResponse({"error": "La ubicación no es válida."}, status=400)
    try:
        latitude, longitude = _coordinates(payload.get("latitude"), payload.get("longitude"))
    except ValueError as validation_error:
        return JsonResponse({"error": str(validation_error)}, status=400)
    driver.latitude = latitude
    driver.longitude = longitude
    driver.location_updated_at = timezone.now()
    driver.save(update_fields=["latitude", "longitude", "location_updated_at"])
    return JsonResponse({"updatedAt": driver.location_updated_at.isoformat()})


@require_POST
@csrf_protect
def driver_offer_action(request, offer_id):
    driver, error = _driver_for_request(request)
    if error:
        return error
    payload = _json_body(request)
    action = payload.get("action") if payload else None
    if action not in {"accept", "decline"}:
        return JsonResponse({"error": "Selecciona aceptar o rechazar el pedido."}, status=400)
    settings_obj = DeliverySettings.get_current()
    with transaction.atomic():
        offer = DeliveryOffer.objects.select_for_update().select_related("order").filter(
            pk=offer_id,
            driver=driver,
        ).first()
        if offer is None or offer.status != DeliveryOffer.Status.PENDING or offer.expires_at <= timezone.now():
            return JsonResponse({"error": "La oferta ya venció o fue retirada."}, status=409)
        order = DeliveryOrder.objects.select_for_update().get(pk=offer.order_id)
        if order.status != DeliveryOrder.Status.READY or order.driver_id:
            offer.status = DeliveryOffer.Status.WITHDRAWN
            offer.save(update_fields=["status"])
            return JsonResponse({"error": "Otro repartidor ya tomó este pedido."}, status=409)
        if action == "decline":
            offer.status = DeliveryOffer.Status.DECLINED
            offer.save(update_fields=["status"])
            return JsonResponse({"status": order.status})
        offer.status = DeliveryOffer.Status.ACCEPTED
        offer.save(update_fields=["status"])
        order.driver = driver
        order.status = DeliveryOrder.Status.ASSIGNED
        order.pickup_deadline = timezone.now() + timedelta(minutes=settings_obj.pickup_timeout_minutes)
        order.save(update_fields=["driver", "status", "pickup_deadline", "updated_at"])
        driver.available = False
        driver.save(update_fields=["available"])
        DeliveryOffer.objects.filter(order=order, status=DeliveryOffer.Status.PENDING).exclude(pk=offer.pk).update(
            status=DeliveryOffer.Status.WITHDRAWN,
        )
    return JsonResponse({"order": _order_json(order)})


@require_POST
@csrf_protect
def driver_order_action(request, order_id):
    driver, error = _driver_for_request(request)
    if error:
        return error
    payload = _json_body(request)
    action = payload.get("action") if payload else None
    with transaction.atomic():
        order = DeliveryOrder.objects.select_for_update().filter(pk=order_id, driver=driver).first()
        if order is None:
            return JsonResponse({"error": "No encontramos un pedido asignado a tu cuenta."}, status=404)
        if action == "picked_up" and order.status == DeliveryOrder.Status.ASSIGNED:
            order.status = DeliveryOrder.Status.PICKED_UP
            order.save(update_fields=["status", "updated_at"])
        elif action == "delivered" and order.status == DeliveryOrder.Status.PICKED_UP:
            order.status = DeliveryOrder.Status.DELIVERED
            order.delivered_at = timezone.now()
            order.save(update_fields=["status", "delivered_at", "updated_at"])
            driver.available = False
            driver.save(update_fields=["available"])
        else:
            return JsonResponse({"error": "No se puede actualizar el estado de este viaje."}, status=409)
    return JsonResponse({"order": _order_json(order)})


@require_http_methods(["GET", "PATCH"])
@csrf_protect
def delivery_admin(request):
    auth_error = _staff_error(request)
    if auth_error:
        return auth_error
    settings_obj = DeliverySettings.get_current()
    if request.method == "GET":
        _expire_and_dispatch()
        orders = DeliveryOrder.objects.exclude(status=DeliveryOrder.Status.CANCELLED).select_related("driver")[:100]
        drivers = DeliveryDriver.objects.select_related("user").order_by("status", "full_name")
        return JsonResponse({
            "settings": _settings_json(settings_obj),
            "orders": [_order_json(order) for order in orders],
            "drivers": [{
                **_driver_json(driver),
                "email": driver.user.email,
                "status": driver.status,
                "createdAt": driver.created_at.isoformat(),
                "locationUpdatedAt": driver.location_updated_at.isoformat() if driver.location_updated_at else None,
            } for driver in drivers],
        })
    payload = _json_body(request)
    if payload is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    action = payload.get("action")
    if action == "settings":
        try:
            settings_obj.enabled = payload.get("enabled") is True
            settings_obj.restaurant_latitude, settings_obj.restaurant_longitude = _coordinates(
                payload.get("restaurantLatitude"),
                payload.get("restaurantLongitude"),
            )
            for key, field in (
                ("baseFee", "base_fee"),
                ("feePerKm", "fee_per_km"),
                ("minimumFee", "minimum_fee"),
                ("maxDistanceKm", "max_distance_km"),
                ("offerRadiusKm", "offer_radius_km"),
                ("offerRadiusStepKm", "offer_radius_step_km"),
            ):
                value = Decimal(str(payload.get(key)))
                if not value.is_finite() or value < 0:
                    raise ValueError("Las tarifas y distancias deben ser números positivos.")
                setattr(settings_obj, field, value)
            settings_obj.pickup_timeout_minutes = int(payload.get("pickupTimeoutMinutes"))
            settings_obj.offer_batch_size = int(payload.get("offerBatchSize"))
            settings_obj.offer_timeout_seconds = int(payload.get("offerTimeoutSeconds"))
            if not 1 <= settings_obj.pickup_timeout_minutes <= 120:
                raise ValueError("El plazo de recogida debe estar entre 1 y 120 minutos.")
            if not 1 <= settings_obj.offer_batch_size <= 10:
                raise ValueError("El grupo de ofertas debe estar entre 1 y 10 repartidores.")
            if not 15 <= settings_obj.offer_timeout_seconds <= 300:
                raise ValueError("El plazo para aceptar debe estar entre 15 y 300 segundos.")
            if settings_obj.max_distance_km <= 0 or settings_obj.offer_radius_km <= 0 or settings_obj.offer_radius_step_km <= 0:
                raise ValueError("Configura distancias máximas y radios mayores que cero.")
            if settings_obj.fee_per_km <= 0:
                raise ValueError("El costo por kilómetro debe ser mayor que cero.")
            if settings_obj.enabled and not settings_obj.routes_configured:
                raise ValueError("Configura la clave de rutas en el servidor antes de activar la tienda.")
        except (InvalidOperation, TypeError, ValueError) as validation_error:
            return JsonResponse({"error": str(validation_error) or "Revisa la configuración."}, status=400)
        settings_obj.save()
        return JsonResponse({"settings": _settings_json(settings_obj)})
    if action == "review_driver":
        try:
            driver = DeliveryDriver.objects.get(pk=int(payload.get("driverId")))
        except (DeliveryDriver.DoesNotExist, TypeError, ValueError):
            return JsonResponse({"error": "No encontramos al repartidor."}, status=404)
        status = payload.get("status")
        if status not in {DeliveryDriver.Status.APPROVED, DeliveryDriver.Status.REJECTED}:
            return JsonResponse({"error": "Selecciona aprobar o rechazar."}, status=400)
        driver.status = status
        driver.available = False
        driver.reviewed_at = timezone.now()
        driver.reviewed_by = request.user
        driver.save(update_fields=["status", "available", "reviewed_at", "reviewed_by"])
        return JsonResponse({"driver": {**_driver_json(driver), "status": driver.status}})
    if action == "order_status":
        with transaction.atomic():
            order = DeliveryOrder.objects.select_for_update().filter(pk=payload.get("orderId")).first()
            if order is None:
                return JsonResponse({"error": "No encontramos el pedido."}, status=404)
            status = payload.get("status")
            if status == DeliveryOrder.Status.PREPARING and order.status == DeliveryOrder.Status.RECEIVED:
                order.status = status
            elif status == DeliveryOrder.Status.READY and order.status == DeliveryOrder.Status.PREPARING:
                order.status = status
                order.dispatch_batch = 1
                order.save(update_fields=["status", "dispatch_batch", "updated_at"])
                _create_driver_offers(order, settings_obj, 1)
            elif status == DeliveryOrder.Status.CANCELLED and order.status not in {
                DeliveryOrder.Status.DELIVERED, DeliveryOrder.Status.CANCELLED,
            }:
                _release_order_stock(order)
                order.status = status
                order.driver = None
                order.pickup_deadline = None
                order.save(update_fields=["status", "driver", "pickup_deadline", "updated_at"])
                DeliveryOffer.objects.filter(order=order, status=DeliveryOffer.Status.PENDING).update(
                    status=DeliveryOffer.Status.WITHDRAWN,
                )
            elif status == "payment_paid" and order.payment_status == DeliveryOrder.PaymentStatus.PENDING:
                order.payment_status = DeliveryOrder.PaymentStatus.PAID
            else:
                return JsonResponse({"error": "No se puede cambiar el pedido a ese estado."}, status=409)
            order.save(update_fields=["status", "payment_status", "updated_at"])
        return JsonResponse({"order": _order_json(order)})
    return JsonResponse({"error": "La acción no es válida."}, status=400)
