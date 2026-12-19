import json
from decimal import ROUND_HALF_UP
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation

from django.core.exceptions import ValidationError
from django.core.files.storage import default_storage
from django.http import JsonResponse
from django.db import IntegrityError, transaction
from django.db.models import Avg, Sum
from django.utils import timezone
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_http_methods

from apps.restaurants.models import BusinessProfile

from .models import DailyProductStock, Ingredient, InventoryBatch, InventoryMovement, MenuCategory, MenuProduct, MenuProductImage, ProductDiscount, ProductIngredient, ProductReview, Supplier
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
UNIT_CONVERSIONS = {
    "g": ("g", Decimal("1")),
    "kg": ("g", Decimal("1000")),
    "ml": ("ml", Decimal("1")),
    "l": ("ml", Decimal("1000")),
    "unit": ("unit", Decimal("1")),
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


def _stock_balances(ingredient_ids):
    return {
        row["ingredient_id"]: row["balance"] or Decimal("0")
        for row in InventoryMovement.objects.filter(ingredient_id__in=ingredient_ids)
        .values("ingredient_id")
        .annotate(balance=Sum("quantity_change"))
    }


def _usable_stock_balances(ingredient_ids):
    balances = _stock_balances(ingredient_ids)
    expired = InventoryBatch.objects.filter(
        ingredient_id__in=ingredient_ids, expires_on__lt=timezone.localdate(), remaining_quantity__gt=0,
    ).values("ingredient_id").annotate(balance=Sum("remaining_quantity"))
    for row in expired:
        ingredient_id = row["ingredient_id"]
        balances[ingredient_id] = max(Decimal("0"), balances.get(ingredient_id, Decimal("0")) - row["balance"])
    return balances


def _product_json(product, now=None, include_inventory=False, balances=None, daily_committed=None, public=False):
    try:
        discount = product.discount_schedule
    except ProductDiscount.DoesNotExist:
        discount = None
    price, _amount = effective_price(product, discount, now)
    if daily_committed is None:
        daily_committed = DailyProductStock.objects.filter(
            product=product,
            business_date=timezone.localdate(),
        ).values_list("reserved_quantity", flat=True).first() or 0
    image_urls = []
    if product.image:
        image_urls.append(product.image.url)
    image_urls.extend(image.image.url for image in product.gallery_images.all())
    result = {
        "id": str(product.pk),
        "name": product.name,
        "code": product.code or "",
        "categoryId": str(product.category_id),
        "description": product.description,
        "price": float(price),
        "basePrice": float(product.price),
        "emoji": product.emoji,
        "imageUrl": image_urls[0] if image_urls else "",
        "imageUrls": image_urls,
        "available": product.available and (
            not public
            or product.daily_limit is None
            or daily_committed < product.daily_limit
        ),
        "dailyLimit": product.daily_limit,
        "dailyCommitted": daily_committed,
        "dailyRemaining": (
            max(0, product.daily_limit - daily_committed)
            if product.daily_limit is not None
            else None
        ),
        "fulfillment": product.fulfillment,
        "discount": _discount_json(product, discount, now),
    }
    if include_inventory:
        recipe_lines = list(product.recipe_lines.select_related("ingredient"))
        ingredient_ids = [line.ingredient_id for line in recipe_lines]
        stock = balances if balances is not None else _usable_stock_balances(ingredient_ids)
        servings = []
        recipe = []
        ingredient_cost = Decimal("0")
        for line in recipe_lines:
            ingredient = line.ingredient
            available_quantity = stock.get(ingredient.pk, Decimal("0"))
            ingredient_cost += line.quantity_per_item * ingredient.average_unit_cost
            servings.append(int(available_quantity // line.quantity_per_item))
            recipe.append({
                "ingredientId": str(ingredient.pk),
                "name": ingredient.name,
                "quantity": float(line.quantity_per_item),
                "unit": ingredient.base_unit,
                "stock": float(available_quantity),
                "unitCost": float(ingredient.average_unit_cost),
                "lineCost": float(line.quantity_per_item * ingredient.average_unit_cost),
            })
        result.update({
            "recipe": recipe,
            "ingredientCost": float(ingredient_cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
            "availableServings": min(servings) if servings else None,
        })
    return result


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


def _validate_product(payload, partial=False, product_id=None):
    values = {}
    if not partial or "name" in payload:
        name = payload.get("name", "")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
            raise ValueError("Escribe un nombre de producto válido.")
        values["name"] = name.strip()
    if "code" in payload or not partial:
        code = payload.get("code", "")
        if not isinstance(code, str):
            raise ValueError("El código del producto no es válido.")
        code = code.strip().upper()
        if len(code) > 12 or any(not char.isprintable() for char in code):
            raise ValueError("El código debe tener hasta 12 caracteres visibles.")
        if code and MenuProduct.objects.filter(code=code).exclude(pk=product_id).exists():
            raise ValueError("Ya existe un producto con ese código.")
        values["code"] = code or None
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
    if "dailyLimit" in payload or not partial:
        raw_daily_limit = payload.get("dailyLimit")
        if raw_daily_limit is None or raw_daily_limit == "":
            values["daily_limit"] = None
        else:
            if isinstance(raw_daily_limit, bool) or not (
                isinstance(raw_daily_limit, int)
                or isinstance(raw_daily_limit, str) and raw_daily_limit.isdecimal()
            ):
                raise ValueError("El límite diario debe ser un número entero positivo.")
            daily_limit = int(raw_daily_limit)
            if not 1 <= daily_limit <= 1_000_000:
                raise ValueError("El límite diario debe estar entre 1 y 1 000 000 unidades.")
            values["daily_limit"] = daily_limit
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


def _validated_recipe(payload):
    raw_recipe = payload.get("recipe", [])
    if isinstance(raw_recipe, str):
        try:
            raw_recipe = json.loads(raw_recipe)
        except (json.JSONDecodeError, TypeError):
            raise ValueError("La receta no tiene un formato válido.") from None
    if not isinstance(raw_recipe, list) or len(raw_recipe) > 50:
        raise ValueError("La receta debe contener hasta 50 insumos.")
    parsed = []
    seen = set()
    for row in raw_recipe:
        if not isinstance(row, dict) or set(row) != {"ingredientId", "quantity"}:
            raise ValueError("Uno de los insumos de la receta no es válido.")
        try:
            ingredient_id = int(row["ingredientId"])
            quantity = Decimal(str(row["quantity"]))
        except (TypeError, ValueError, InvalidOperation):
            raise ValueError("Revisa el insumo y la cantidad por platillo.") from None
        if ingredient_id in seen:
            raise ValueError("No repitas un insumo en la receta.")
        if not quantity.is_finite() or quantity <= 0 or quantity > Decimal("99999999999"):
            raise ValueError("La cantidad de cada insumo debe ser mayor que cero.")
        seen.add(ingredient_id)
        quantity = quantity.quantize(Decimal("0.001"))
        if quantity <= 0:
            raise ValueError("La cantidad de cada insumo es demasiado pequeña.")
        parsed.append((ingredient_id, quantity))
    ingredients = {
        item.pk: item
        for item in Ingredient.objects.filter(pk__in=seen)
    }
    if len(ingredients) != len(seen):
        raise ValueError("Uno de los insumos seleccionados ya no existe.")
    return [(ingredients[ingredient_id], quantity) for ingredient_id, quantity in parsed]


def _save_recipe(product, recipe):
    ProductIngredient.objects.filter(product=product).delete()
    ProductIngredient.objects.bulk_create([
        ProductIngredient(product=product, ingredient=ingredient, quantity_per_item=quantity)
        for ingredient, quantity in recipe
    ])


def _inventory_allowed(request, manage=False):
    return _permitted(request, "manage_inventory") if manage else (
        _permitted(request, "view_inventory") or _permitted(request, "manage_inventory")
    )


def _ingredient_json(ingredient, stock):
    today = timezone.localdate()
    batches = [batch for batch in ingredient.batches.all() if batch.remaining_quantity > 0]
    expired = sum((batch.remaining_quantity for batch in batches if batch.expires_on and batch.expires_on < today), Decimal("0"))
    usable = max(Decimal("0"), stock - expired)
    return {
        "id": str(ingredient.pk),
        "name": ingredient.name,
        "baseUnit": ingredient.base_unit,
        "stock": float(stock),
        "usableStock": float(usable),
        "lowStockThreshold": float(ingredient.low_stock_threshold),
        "averageUnitCost": float(ingredient.average_unit_cost),
        "stockCost": float((stock * ingredient.average_unit_cost).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)),
        "isLowStock": usable <= ingredient.low_stock_threshold,
        "supplierIds": [str(supplier.pk) for supplier in ingredient.suppliers.all()],
        "batches": [{
            "id": batch.pk,
            "remaining": float(batch.remaining_quantity),
            "expiresOn": batch.expires_on.isoformat() if batch.expires_on else None,
            "daysUntilExpiry": (batch.expires_on - today).days if batch.expires_on else None,
        } for batch in batches],
    }


def _supplier_json(supplier):
    return {
        "id": str(supplier.pk),
        "name": supplier.name,
        "phone": supplier.phone,
        "email": supplier.email,
        "notes": supplier.notes,
    }


def _save_supplier(supplier, payload):
    for field, limit in (("name", 120), ("phone", 40), ("email", 254), ("notes", 2000)):
        value = payload.get(field, getattr(supplier, field))
        if not isinstance(value, str) or len(value.strip()) > limit or (field == "name" and not value.strip()):
            raise ValueError(f"El campo {field} no es válido.")
        setattr(supplier, field, value.strip())
    supplier.full_clean(validate_unique=False)
    supplier.save()


@require_http_methods(["GET", "POST"])
@csrf_protect
def suppliers(request):
    permission = "manage_purchasing" if request.method == "POST" else "view_purchasing"
    if not (_permitted(request, permission) or (request.method == "GET" and _permitted(request, "manage_purchasing"))):
        return JsonResponse({"error": "No tienes permiso para consultar o administrar proveedores."}, status=401 if not request.user.is_authenticated else 403)
    if request.method == "GET":
        return JsonResponse({"suppliers": [_supplier_json(item) for item in Supplier.objects.all()]})
    try:
        supplier = Supplier()
        _save_supplier(supplier, _read_payload(request))
    except (ValueError, ValidationError) as error:
        return JsonResponse({"error": "; ".join(error.messages) if isinstance(error, ValidationError) else str(error)}, status=400)
    except IntegrityError:
        return JsonResponse({"error": "Ya existe un proveedor con ese nombre."}, status=409)
    return JsonResponse({"supplier": _supplier_json(supplier)}, status=201)


@require_http_methods(["PATCH"])
@csrf_protect
def supplier_detail(request, supplier_id):
    if not _permitted(request, "manage_purchasing"):
        return JsonResponse({"error": "No tienes permiso para administrar proveedores."}, status=401 if not request.user.is_authenticated else 403)
    try:
        supplier = Supplier.objects.get(pk=supplier_id)
        _save_supplier(supplier, _read_payload(request))
    except Supplier.DoesNotExist:
        return JsonResponse({"error": "No se encontró el proveedor."}, status=404)
    except (ValueError, ValidationError) as error:
        return JsonResponse({"error": "; ".join(error.messages) if isinstance(error, ValidationError) else str(error)}, status=400)
    except IntegrityError:
        return JsonResponse({"error": "Ya existe un proveedor con ese nombre."}, status=409)
    return JsonResponse({"supplier": _supplier_json(supplier)})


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
    include_inventory = dashboard and _inventory_allowed(request)
    product_query = MenuProduct.objects.select_related("category", "discount_schedule") \
        .prefetch_related("gallery_images", "recipe_lines__ingredient")
    if not dashboard:
        product_query = product_query.filter(available=True)
    products = list(product_query.all())
    daily_stock = {
        row["product_id"]: row["reserved_quantity"]
        for row in DailyProductStock.objects.filter(
            product_id__in=[product.pk for product in products],
            business_date=timezone.localdate(),
        ).values("product_id", "reserved_quantity")
    }
    ingredient_ids = {
        line.ingredient_id
        for product in products
        for line in (product.recipe_lines.all() if include_inventory else [])
    }
    balances = _usable_stock_balances(ingredient_ids) if ingredient_ids else {}
    profile = BusinessProfile.get_current()
    return JsonResponse({
        "categories": [_category_json(category) for category in MenuCategory.objects.all()],
        "products": [
            _product_json(
                product,
                include_inventory=include_inventory,
                balances=balances,
                daily_committed=daily_stock.get(product.pk, 0),
                public=not dashboard,
            )
            for product in products
        ],
        "pricing": {
            "taxEnabled": profile.tax_enabled,
            "taxRate": float(profile.tax_rate),
            "serviceChargeEnabled": profile.service_charge_enabled,
            "serviceChargeRate": float(profile.service_charge_rate),
        },
    })


@require_http_methods(["GET"])
@csrf_protect
def product_reviews(request, product_id):
    product = MenuProduct.objects.filter(pk=product_id).first()
    if product is None:
        return JsonResponse({"error": "El producto solicitado ya no existe."}, status=404)
    reviews = ProductReview.objects.filter(product=product)
    summary = reviews.aggregate(average=Avg("rating"))
    return JsonResponse({
        "averageRating": round(float(summary["average"] or 0), 1),
        "reviewCount": reviews.count(),
        "reviews": [
            {
                "rating": review.rating,
                "comment": review.comment,
                "displayName": review.display_name,
                "createdAt": review.created_at.isoformat(),
            }
            for review in reviews[:30]
        ],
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
        if "recipe" in payload and not _inventory_allowed(request, manage=True):
            return JsonResponse({"error": "No tienes permiso para administrar las recetas y los insumos."}, status=403)
        values = _validate_product(payload)
        recipe = _validated_recipe(payload)
        image = _validate_image(request.FILES.get("image"))
        images = _validate_images(request.FILES.getlist("images"))
        if image and len(images) >= MAX_PRODUCT_IMAGE_COUNT:
            raise ValueError(f"Puedes cargar hasta {MAX_PRODUCT_IMAGE_COUNT} imágenes por producto.")
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    with transaction.atomic():
        product = MenuProduct(**values)
        try:
            with transaction.atomic():
                product.save()
        except IntegrityError:
            if product.code and MenuProduct.objects.filter(code=product.code).exists():
                return JsonResponse({"error": "Ya existe un producto con ese código."}, status=400)
            raise
        if image:
            product.image.save(image.name, image, save=False)
            product.save(update_fields=["image"])
        _save_recipe(product, recipe)
        for upload in images:
            MenuProductImage.objects.create(product=product, image=upload)
    product = MenuProduct.objects.select_related("category", "discount_schedule").prefetch_related(
        "gallery_images", "recipe_lines__ingredient",
    ).get(pk=product.pk)
    return JsonResponse({"product": _product_json(product, include_inventory=_inventory_allowed(request))}, status=201)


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
        if "recipe" in payload and not _inventory_allowed(request, manage=True):
            return JsonResponse({"error": "No tienes permiso para administrar las recetas y los insumos."}, status=403)
        values = _validate_product(payload, partial=True, product_id=product.pk)
        recipe = _validated_recipe(payload) if "recipe" in payload else None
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
    with transaction.atomic():
        for field, value in values.items():
            setattr(product, field, value)
        try:
            with transaction.atomic():
                product.save()
        except IntegrityError:
            if product.code and MenuProduct.objects.filter(code=product.code).exclude(pk=product.pk).exists():
                return JsonResponse({"error": "Ya existe un producto con ese código."}, status=400)
            raise
        if remove_images:
            _delete_product_images(product, remove_primary=True)
        elif _remove_image(payload) and product.image:
            product.image.delete(save=False)
            product.image = ""
        if image:
            product.image.save(image.name, image, save=False)
        product.save()
        if recipe is not None:
            _save_recipe(product, recipe)
        for upload in images:
            MenuProductImage.objects.create(product=product, image=upload)
    if previous_image and (image or remove_primary):
        default_storage.delete(previous_image)
    product = MenuProduct.objects.select_related("category", "discount_schedule").prefetch_related(
        "gallery_images", "recipe_lines__ingredient",
    ).get(pk=product.pk)
    return JsonResponse({"product": _product_json(product, include_inventory=_inventory_allowed(request))})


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


@require_http_methods(["POST"])
@csrf_protect
def expiry_promotion(request, product_id):
    if not _permitted(request, "manage_menu") or not _inventory_allowed(request):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "Necesitas permiso para administrar el menú y consultar el inventario."}, status=status)
    try:
        payload = _read_payload(request)
        if not isinstance(payload, dict) or set(payload) != {"batchId", "percentage", "endsOn", "endsAt"}:
            raise ValueError("Completa el porcentaje, lote y finalización de la promoción.")
        batch_id = payload["batchId"]
        if type(batch_id) is not int or not 1 <= batch_id <= 9223372036854775807:
            raise ValueError("Selecciona un lote válido.")
        now = timezone.localtime()
        values = _validate_discount({
            "kind": "percent", "value": payload["percentage"], "reason": "Liquidación",
            "startsOn": now.date().isoformat(), "startsAt": now.strftime("%H:%M"),
            "endsOn": payload["endsOn"], "endsAt": payload["endsAt"],
            "recurrence": "once", "weekdays": [], "active": True,
        })
        end = timezone.make_aware(datetime.combine(values["ends_on"], values["ends_at"]))
        if end <= now:
            raise ValueError("La finalización debe ser posterior a la hora actual del restaurante.")
        with transaction.atomic():
            product = MenuProduct.objects.select_for_update().get(pk=product_id)
            if not product.available:
                raise ValueError("El producto no está disponible en el menú.")
            if ProductDiscount.objects.filter(product=product).exists():
                return JsonResponse({"error": "El producto ya tiene una promoción; se conservó sin cambios."}, status=409)
            batch = InventoryBatch.objects.select_related("ingredient").get(pk=batch_id)
            Ingredient.objects.select_for_update().get(pk=batch.ingredient_id)
            batch.refresh_from_db()
            today = timezone.localdate()
            if not batch.expires_on or not today <= batch.expires_on <= today + timedelta(days=7) or batch.remaining_quantity <= 0:
                raise ValueError("El lote ya no está disponible o no vence durante los próximos siete días.")
            if not ProductIngredient.objects.filter(product=product, ingredient_id=batch.ingredient_id).exists():
                raise ValueError("El insumo de este lote ya no está vinculado a la receta del producto.")
            discount = ProductDiscount(product=product, **values)
            discount.full_clean(exclude=["product"])
            discount.save(force_insert=True)
    except MenuProduct.DoesNotExist:
        return JsonResponse({"error": "No se encontró el producto."}, status=404)
    except InventoryBatch.DoesNotExist:
        return JsonResponse({"error": "No se encontró el lote."}, status=404)
    except IntegrityError:
        if ProductDiscount.objects.filter(product_id=product_id).exists():
            return JsonResponse({"error": "El producto ya tiene una promoción; se conservó sin cambios."}, status=409)
        raise
    except (ValueError, ValidationError) as error:
        message = "; ".join(error.messages) if isinstance(error, ValidationError) else str(error)
        return JsonResponse({"error": message}, status=400)
    product = MenuProduct.objects.select_related("category", "discount_schedule").prefetch_related(
        "gallery_images", "recipe_lines__ingredient",
    ).get(pk=product.pk)
    return JsonResponse({"product": _product_json(product, include_inventory=True)}, status=201)


@require_http_methods(["GET", "POST"])
@csrf_protect
def inventory(request):
    if not _inventory_allowed(request, manage=request.method == "POST"):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para consultar o administrar el inventario."}, status=status)
    if request.method == "GET":
        ingredients = list(Ingredient.objects.prefetch_related("suppliers", "batches"))
        balances = _stock_balances([item.pk for item in ingredients])
        movements = InventoryMovement.objects.select_related("ingredient")[:100]
        return JsonResponse({
            "ingredients": [_ingredient_json(item, balances.get(item.pk, Decimal("0"))) for item in ingredients],
            "supportsCompleteCreation": True,
            "movements": [{
                "id": item.pk,
                "ingredient": item.ingredient.name,
                "kind": item.kind,
                "quantityChange": float(item.quantity_change),
                "unit": item.ingredient.base_unit,
                "totalCost": float(item.total_cost),
                "note": item.note,
                "createdAt": item.created_at.isoformat(),
            } for item in movements],
        })
    try:
        payload = _read_payload(request)
        name = payload.get("name")
        base_unit = payload.get("baseUnit")
        threshold = Decimal(str(payload.get("lowStockThreshold", "0")))
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
            raise ValueError("Escribe un nombre de insumo válido.")
        if base_unit not in Ingredient.BaseUnit.values:
            raise ValueError("Selecciona una unidad base válida: gramos, mililitros o unidades.")
        if not threshold.is_finite() or threshold < 0 or threshold > Decimal("99999999999"):
            raise ValueError("El mínimo de inventario no es válido.")
        selected_suppliers = None
        if "supplierIds" in payload:
            if not (_permitted(request, "view_purchasing") or _permitted(request, "manage_purchasing")):
                return JsonResponse({"error": "Necesitas permiso para consultar proveedores."}, status=403)
            selected_suppliers = _validated_suppliers(payload["supplierIds"])
        purchase = payload.get("initialPurchase")
        if purchase is not None and not isinstance(purchase, dict):
            raise ValueError("Los datos de la compra inicial no son válidos.")
        with transaction.atomic():
            ingredient = Ingredient.objects.create(
                name=name.strip(),
                base_unit=base_unit,
                low_stock_threshold=threshold.quantize(Decimal("0.001")),
            )
            if selected_suppliers is not None:
                ingredient.suppliers.set(selected_suppliers)
            stock = Decimal("0")
            if purchase is not None:
                stock, _ = _record_inventory_purchase(ingredient, purchase)
    except (ValueError, InvalidOperation, TypeError) as error:
        return JsonResponse({"error": str(error)}, status=400)
    except IntegrityError:
        if Ingredient.objects.filter(name=name.strip()).exists():
            return JsonResponse({"error": "Ya existe un insumo con ese nombre."}, status=409)
        raise
    return JsonResponse({"ingredient": _ingredient_json(ingredient, stock)}, status=201)


def _validated_suppliers(supplier_ids):
    if not isinstance(supplier_ids, list) or any(
        not isinstance(item, str) or not item.isascii() or not item.isdigit() or len(item) > 18
        for item in supplier_ids
    ) or len(set(supplier_ids)) != len(supplier_ids):
        raise ValueError("Selecciona proveedores válidos.")
    suppliers = list(Supplier.objects.filter(pk__in=[int(item) for item in supplier_ids]))
    if len(suppliers) != len(supplier_ids):
        raise ValueError("Uno de los proveedores seleccionados ya no existe.")
    return suppliers


@require_http_methods(["PATCH"])
@csrf_protect
def inventory_ingredient_detail(request, ingredient_id):
    if not _inventory_allowed(request, manage=True):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar el inventario."}, status=status)
    try:
        ingredient = Ingredient.objects.get(pk=ingredient_id)
        payload = _read_payload(request)
        supplier_ids = payload.get("supplierIds")
        selected_suppliers = None
        if "supplierIds" in payload:
            if not (_permitted(request, "view_purchasing") or _permitted(request, "manage_purchasing")):
                return JsonResponse({"error": "Necesitas permiso para consultar proveedores."}, status=403)
            selected_suppliers = _validated_suppliers(supplier_ids)
        name = payload.get("name", ingredient.name)
        threshold = Decimal(str(payload.get("lowStockThreshold", ingredient.low_stock_threshold)))
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 120:
            raise ValueError("Escribe un nombre de insumo válido.")
        if not threshold.is_finite() or threshold < 0 or threshold > Decimal("99999999999"):
            raise ValueError("El mínimo de inventario no es válido.")
        ingredient.name = name.strip()
        ingredient.low_stock_threshold = threshold.quantize(Decimal("0.001"))
        with transaction.atomic():
            ingredient.save(update_fields=["name", "low_stock_threshold", "updated_at"])
            if selected_suppliers is not None:
                ingredient.suppliers.set(selected_suppliers)
    except Ingredient.DoesNotExist:
        return JsonResponse({"error": "No se encontró el insumo."}, status=404)
    except (ValueError, InvalidOperation, TypeError) as error:
        return JsonResponse({"error": str(error) or "El mínimo de inventario no es válido."}, status=400)
    except IntegrityError:
        return JsonResponse({"error": "Ya existe un insumo con ese nombre."}, status=409)
    balance = _stock_balances([ingredient.pk]).get(ingredient.pk, Decimal("0"))
    return JsonResponse({"ingredient": _ingredient_json(ingredient, balance)})


def _parse_batch_expiry(value):
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise ValueError("La fecha de vencimiento no es válida.")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError("La fecha de vencimiento no es válida.") from None


def _record_inventory_purchase(ingredient, payload):
    quantity = Decimal(str(payload.get("quantity")))
    total_cost = Decimal(str(payload.get("totalCost")))
    unit = payload.get("unit", ingredient.base_unit)
    note = payload.get("note", "")
    expires_on = _parse_batch_expiry(payload.get("expiresOn"))
    if not isinstance(note, str) or len(note.strip()) > 240:
        raise ValueError("La nota de la compra no puede superar 240 caracteres.")
    if unit not in UNIT_CONVERSIONS or UNIT_CONVERSIONS[unit][0] != ingredient.base_unit:
        raise ValueError("La unidad de compra no coincide con la unidad del insumo.")
    if not quantity.is_finite() or quantity <= 0 or quantity > Decimal("99999999999"):
        raise ValueError("La cantidad comprada debe ser mayor que cero.")
    if not total_cost.is_finite() or total_cost < 0 or total_cost > Decimal("999999999999"):
        raise ValueError("El costo total de la compra no es válido.")
    base_quantity = (quantity * UNIT_CONVERSIONS[unit][1]).quantize(Decimal("0.001"))
    if base_quantity <= 0 or base_quantity > Decimal("99999999999.999"):
        raise ValueError("La cantidad comprada está fuera del rango permitido.")
    current_stock = _stock_balances([ingredient.pk]).get(ingredient.pk, Decimal("0"))
    total_value = current_stock * ingredient.average_unit_cost + total_cost
    average_unit_cost = (total_value / (current_stock + base_quantity)).quantize(Decimal("0.000001"))
    if average_unit_cost > Decimal("99999999.999999"):
        raise ValueError("El costo unitario de la compra supera el límite permitido.")
    ingredient.average_unit_cost = average_unit_cost
    ingredient.save(update_fields=["average_unit_cost", "updated_at"])
    movement = InventoryMovement.objects.create(
        ingredient=ingredient,
        kind=InventoryMovement.Kind.PURCHASE,
        quantity_change=base_quantity,
        total_cost=total_cost.quantize(Decimal("0.01")),
        note=note.strip(),
    )
    InventoryBatch.objects.create(
        ingredient=ingredient, purchase=movement,
        initial_quantity=base_quantity, remaining_quantity=base_quantity, expires_on=expires_on,
    )
    return current_stock + base_quantity, movement


@require_http_methods(["PATCH"])
@csrf_protect
def inventory_batch_detail(request, batch_id):
    if not _inventory_allowed(request, manage=True):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para administrar el inventario."}, status=status)
    try:
        payload = _read_payload(request)
        if "expiresOn" not in payload:
            raise ValueError("Indica la fecha de vencimiento del lote.")
        expires_on = _parse_batch_expiry(payload["expiresOn"])
        with transaction.atomic():
            ingredient_id = InventoryBatch.objects.values_list("ingredient_id", flat=True).get(pk=batch_id)
            Ingredient.objects.select_for_update().get(pk=ingredient_id)
            batch = InventoryBatch.objects.select_for_update().get(pk=batch_id, ingredient_id=ingredient_id)
            batch.expires_on = expires_on
            batch.save(update_fields=["expires_on"])
    except InventoryBatch.DoesNotExist:
        return JsonResponse({"error": "No se encontró el lote."}, status=404)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    return JsonResponse({"batchId": batch.pk, "expiresOn": expires_on.isoformat() if expires_on else None})


@require_http_methods(["POST"])
@csrf_protect
def inventory_purchase(request, ingredient_id):
    if not _inventory_allowed(request, manage=True):
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "No tienes permiso para registrar compras de inventario."}, status=status)
    try:
        payload = _read_payload(request)
        with transaction.atomic():
            ingredient = Ingredient.objects.select_for_update().get(pk=ingredient_id)
            stock, movement = _record_inventory_purchase(ingredient, payload)
    except Ingredient.DoesNotExist:
        return JsonResponse({"error": "No se encontró el insumo."}, status=404)
    except (ValueError, InvalidOperation, TypeError) as error:
        return JsonResponse({"error": str(error) or "Los datos de compra no son válidos."}, status=400)
    return JsonResponse({
        "ingredient": _ingredient_json(ingredient, stock),
        "movement": {
            "id": movement.pk,
            "ingredient": ingredient.name,
            "kind": movement.kind,
            "quantityChange": float(movement.quantity_change),
            "unit": ingredient.base_unit,
            "totalCost": float(movement.total_cost),
            "note": movement.note,
            "createdAt": movement.created_at.isoformat(),
        },
    }, status=201)
