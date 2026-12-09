import json
from datetime import date, time
from decimal import Decimal, InvalidOperation

from django.core.exceptions import ValidationError
from django.core.files.storage import default_storage
from django.http import JsonResponse
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_http_methods

from apps.restaurants.models import BusinessProfile

from .models import MenuCategory, MenuProduct, MenuProductImage, ProductDiscount
from .pricing import discount_is_active, effective_price

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_PRODUCT_IMAGE_COUNT = 5
MAX_PRODUCT_REQUEST_BYTES = MAX_IMAGE_BYTES * MAX_PRODUCT_IMAGE_COUNT + 64 * 1024
IMAGE_SIGNATURES = {
    "png": lambda data: data.startswith(b"\x89PNG\r\n\x1a\n"),
    "jpeg": lambda data: data.startswith(b"\xff\xd8\xff"),
    "gif": lambda data: data.startswith((b"GIF87a", b"GIF89a")),
    "webp": lambda data: len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP",
}


def _permitted(request, codename):
    return request.user.is_authenticated and (
        request.user.is_superuser or request.user.has_perm(f"restaurants.{codename}")
    )


def _discount_json(product, discount, now=None):
    if not discount:
        return None
    active_now = discount_is_active(discount, now)
    price, amount = effective_price(product, discount, now)
    return {
        "kind": discount.kind,
        "value": float(discount.value),
        "reason": discount.reason,
        "startsOn": discount.starts_on.isoformat(),
        "endsOn": discount.ends_on.isoformat(),
        "startsAt": discount.starts_at.strftime("%H:%M"),
        "endsAt": discount.ends_at.strftime("%H:%M"),
        "recurrence": discount.recurrence,
        "weekdays": discount.weekdays,
        "active": discount.active,
        "currentlyActive": active_now,
        "amount": float(amount),
        "price": float(price),
    }


def _product_json(product, now=None):
    try:
        discount = product.discount_schedule
    except ProductDiscount.DoesNotExist:
        discount = None
    price, _amount = effective_price(product, discount, now)
    image_urls = []
    if product.image:
        image_urls.append(product.image.url)
    image_urls.extend(image.image.url for image in product.gallery_images.all())
    return {
        "id": str(product.pk),
        "name": product.name,
        "categoryId": str(product.category_id),
        "description": product.description,
        "price": float(price),
        "basePrice": float(product.price),
        "emoji": product.emoji,
        "imageUrl": image_urls[0] if image_urls else "",
        "imageUrls": image_urls,
        "available": product.available,
        "fulfillment": product.fulfillment,
        "discount": _discount_json(product, discount, now),
    }


def _category_json(category):
    return {"id": str(category.pk), "name": category.name}


def _read_payload(request):
    if request.content_type and request.content_type.startswith("multipart/form-data"):
        return request.POST.dict()
    try:
        payload = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise ValueError("La solicitud no tiene un formato válido.") from None
    if not isinstance(payload, dict):
        raise ValueError("La solicitud no tiene un formato válido.")
    return payload


def _validate_image(upload):
    if not upload:
        return None
    if upload.size > MAX_IMAGE_BYTES:
        raise ValueError("La imagen debe pesar 5 MB o menos.")
    header = upload.read(12)
    upload.seek(0)
    extension = next((name for name, check in IMAGE_SIGNATURES.items() if check(header)), None)
    if extension is None:
        raise ValueError("El archivo debe ser una imagen PNG, JPEG, GIF o WEBP válida.")
    upload.name = f"product.{extension}"
    return upload


def _remove_image(payload):
    value = payload.get("removeImage", False)
    if isinstance(value, str):
        return value.lower() == "true"
    return value is True


def _remove_images(payload):
    value = payload.get("removeImages", False)
    if isinstance(value, str):
        return value.lower() == "true"
    return value is True


def _validate_images(uploads):
    if len(uploads) > MAX_PRODUCT_IMAGE_COUNT:
        raise ValueError(f"Puedes cargar hasta {MAX_PRODUCT_IMAGE_COUNT} imágenes por producto.")
    images = [_validate_image(upload) for upload in uploads if upload]
    if sum(image.size for image in images) > MAX_PRODUCT_REQUEST_BYTES - 64 * 1024:
        raise ValueError("El conjunto de imágenes supera el tamaño permitido.")
    return images


def _delete_product_images(product, remove_primary=False):
    for product_image in product.gallery_images.all():
        product_image.image.delete(save=False)
        product_image.delete()
    if remove_primary and product.image:
        product.image.delete(save=False)
        product.image = ""


def _validate_product(payload, partial=False):
    values = {}
    if not partial or "name" in payload:
        name = payload.get("name", "")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
            raise ValueError("Escribe un nombre de producto válido.")
        values["name"] = name.strip()
    if not partial or "categoryId" in payload:
        try:
            values["category"] = MenuCategory.objects.get(pk=int(payload["categoryId"]))
        except (KeyError, TypeError, ValueError, MenuCategory.DoesNotExist):
            raise ValueError("Selecciona una categoría válida.") from None
    if not partial or "description" in payload:
        description = payload.get("description", "")
        if not isinstance(description, str) or len(description) > 500:
            raise ValueError("La descripción no puede superar 500 caracteres.")
        values["description"] = description.strip()
    if not partial or "price" in payload:
        try:
            price = Decimal(str(payload["price"]))
        except (KeyError, InvalidOperation, TypeError, ValueError):
            raise ValueError("Escribe un precio válido.") from None
        if not price.is_finite() or price < 0 or price > Decimal("99999999.99"):
            raise ValueError("El precio debe ser mayor o igual a cero.")
        values["price"] = price.quantize(Decimal("0.01"))
    if "emoji" in payload or not partial:
        emoji = payload.get("emoji", "🍽️")
        if not isinstance(emoji, str) or len(emoji) > 8:
            raise ValueError("El ícono del producto no es válido.")
        values["emoji"] = emoji or "🍽️"
    if "available" in payload:
        available = payload["available"]
        if isinstance(available, str):
            lowered = available.lower()
            if lowered not in {"true", "false"}:
                raise ValueError("La disponibilidad no es válida.")
            available = lowered == "true"
        if not isinstance(available, bool):
            raise ValueError("La disponibilidad no es válida.")
        values["available"] = available
    if "fulfillment" in payload or not partial:
        fulfillment = payload.get("fulfillment", MenuProduct.Fulfillment.KITCHEN)
        if fulfillment not in MenuProduct.Fulfillment.values:
            raise ValueError("Selecciona cocina o entrega directa válida.")
        values["fulfillment"] = fulfillment
    return values


def _validate_discount(payload):
    expected = {
        "kind", "value", "reason", "startsOn", "endsOn", "startsAt", "endsAt",
        "recurrence", "weekdays", "active",
    }
    if not isinstance(payload, dict) or set(payload) != expected:
        raise ValueError("Completa todos los datos de la promoción.")
    if payload["kind"] not in ProductDiscount.Kind.values:
        raise ValueError("Selecciona un tipo de descuento válido.")
    if payload["recurrence"] not in ProductDiscount.Recurrence.values:
        raise ValueError("Selecciona una repetición válida.")
    reason = payload["reason"]
    if not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 80:
        raise ValueError("Escribe un motivo para la promoción de hasta 80 caracteres.")
    try:
        value = Decimal(str(payload["value"]))
        starts_on = date.fromisoformat(payload["startsOn"])
        ends_on = date.fromisoformat(payload["endsOn"])
        starts_at = time.fromisoformat(payload["startsAt"])
        ends_at = time.fromisoformat(payload["endsAt"])
    except (InvalidOperation, TypeError, ValueError):
        raise ValueError("Revisa el importe, fechas y horarios de la promoción.") from None
    if starts_at.tzinfo is not None or ends_at.tzinfo is not None:
        raise ValueError("Los horarios de la promoción deben usar la zona horaria del restaurante.")
    if not value.is_finite() or value <= 0 or value > Decimal("99999999.99"):
        raise ValueError("El descuento debe ser mayor que cero.")
    if payload["kind"] == ProductDiscount.Kind.PERCENT and value > 100:
        raise ValueError("El descuento porcentual no puede superar el 100%.")
    if ends_on < starts_on:
        raise ValueError("La fecha final debe ser igual o posterior a la inicial.")
    if starts_on == ends_on and starts_at == ends_at:
        raise ValueError("La hora final debe ser distinta de la hora inicial.")
    weekdays = payload["weekdays"]
    if (
        not isinstance(weekdays, list)
        or any(type(day) is not int or not 0 <= day <= 6 for day in weekdays)
        or len(set(weekdays)) != len(weekdays)
    ):
        raise ValueError("Selecciona días de la semana válidos.")
    if payload["recurrence"] == ProductDiscount.Recurrence.WEEKLY and not weekdays:
        raise ValueError("Selecciona al menos un día para la promoción semanal.")
    if not isinstance(payload["active"], bool):
        raise ValueError("El estado de la promoción no es válido.")
    return {
        "kind": payload["kind"],
        "value": value.quantize(Decimal("0.01")),
        "reason": reason.strip(),
        "starts_on": starts_on,
        "ends_on": ends_on,
        "starts_at": starts_at,
        "ends_at": ends_at,
        "recurrence": payload["recurrence"],
        "weekdays": weekdays,
        "active": payload["active"],
    }


@require_http_methods(["GET"])
@csrf_protect
def menu_catalog(request):
    dashboard = request.GET.get("dashboard") == "1"
    if dashboard and not (
        _permitted(request, "view_menu")
        or _permitted(request, "view_orders")
    ):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para ver el catálogo de gestión."}, status=status)
    products = MenuProduct.objects.select_related("category", "discount_schedule").prefetch_related("gallery_images").all()
    profile = BusinessProfile.get_current()
    return JsonResponse({
        "categories": [_category_json(category) for category in MenuCategory.objects.all()],
        "products": [_product_json(product) for product in products],
        "pricing": {
            "taxEnabled": profile.tax_enabled,
            "taxRate": float(profile.tax_rate),
            "serviceChargeEnabled": profile.service_charge_enabled,
            "serviceChargeRate": float(profile.service_charge_rate),
        },
    })


@require_http_methods(["POST"])
@csrf_protect
def create_category(request):
    if not _permitted(request, "manage_menu"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar el menú."}, status=status)
    try:
        payload = _read_payload(request)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    name = payload.get("name")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return JsonResponse({"error": "Escribe un nombre de categoría válido."}, status=400)
    category, created = MenuCategory.objects.get_or_create(name=name.strip())
    return JsonResponse({"category": _category_json(category)}, status=201 if created else 200)


@require_http_methods(["POST"])
@csrf_protect
def create_product(request):
    if not _permitted(request, "manage_menu"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar el menú."}, status=status)
    if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_PRODUCT_REQUEST_BYTES:
        return JsonResponse({"error": "La solicitud del producto supera el tamaño permitido."}, status=413)
    try:
        payload = _read_payload(request)
        values = _validate_product(payload)
        image = _validate_image(request.FILES.get("image"))
        images = _validate_images(request.FILES.getlist("images"))
        if image and len(images) >= MAX_PRODUCT_IMAGE_COUNT:
            raise ValueError(f"Puedes cargar hasta {MAX_PRODUCT_IMAGE_COUNT} imágenes por producto.")
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    product = MenuProduct(**values)
    if image:
        product.image.save(image.name, image, save=False)
    product.save()
    for upload in images:
        MenuProductImage.objects.create(product=product, image=upload)
    return JsonResponse({"product": _product_json(product)}, status=201)


@require_http_methods(["PATCH", "POST", "DELETE"])
@csrf_protect
def product_detail(request, product_id):
    if not _permitted(request, "manage_menu"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar el menú."}, status=status)
    try:
        product = MenuProduct.objects.select_related("category", "discount_schedule").get(pk=product_id)
    except MenuProduct.DoesNotExist:
        return JsonResponse({"error": "No se encontró el producto."}, status=404)
    if request.method == "DELETE":
        _delete_product_images(product, remove_primary=True)
        product.delete()
        return JsonResponse({"deleted": True})
    if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_PRODUCT_REQUEST_BYTES:
        return JsonResponse({"error": "La solicitud del producto supera el tamaño permitido."}, status=413)
    try:
        payload = _read_payload(request)
        values = _validate_product(payload, partial=True)
        image = _validate_image(request.FILES.get("image"))
        images = _validate_images(request.FILES.getlist("images"))
        remove_images = _remove_images(payload)
        remove_primary = remove_images or _remove_image(payload)
        current_image_count = 0 if remove_images else product.gallery_images.count() + int(bool(product.image) and not remove_primary)
        if current_image_count + len(images) + int(bool(image)) > MAX_PRODUCT_IMAGE_COUNT:
            raise ValueError(f"Puedes cargar hasta {MAX_PRODUCT_IMAGE_COUNT} imágenes por producto.")
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    previous_image = product.image.name if product.image else ""
    for field, value in values.items():
        setattr(product, field, value)
    if remove_images:
        _delete_product_images(product, remove_primary=True)
    elif _remove_image(payload) and product.image:
        product.image.delete(save=False)
        product.image = ""
    if image:
        product.image.save(image.name, image, save=False)
    product.save()
    for upload in images:
        MenuProductImage.objects.create(product=product, image=upload)
    if previous_image and (image or remove_primary):
        default_storage.delete(previous_image)
    return JsonResponse({"product": _product_json(product)})


@require_http_methods(["PATCH", "DELETE"])
@csrf_protect
def product_discount(request, product_id):
    if not _permitted(request, "manage_menu"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar el menú."}, status=status)
    try:
        product = MenuProduct.objects.select_related("category", "discount_schedule").get(pk=product_id)
    except MenuProduct.DoesNotExist:
        return JsonResponse({"error": "No se encontró el producto."}, status=404)
    if request.method == "DELETE":
        try:
            product.discount_schedule.delete()
        except ProductDiscount.DoesNotExist:
            pass
        return JsonResponse({"deleted": True})
    try:
        values = _validate_discount(_read_payload(request))
        try:
            discount = product.discount_schedule
        except ProductDiscount.DoesNotExist:
            discount = ProductDiscount(product=product)
        for field, value in values.items():
            setattr(discount, field, value)
        discount.full_clean(exclude=["product"])
    except (ValueError, ValidationError) as error:
        message = "; ".join(error.messages) if isinstance(error, ValidationError) else str(error)
        return JsonResponse({"error": message}, status=400)
    discount.save()
    product.refresh_from_db()
    return JsonResponse({"product": _product_json(product)})
