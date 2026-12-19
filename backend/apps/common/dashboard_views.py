import hashlib
import io
import json
import os
import re
import threading
import uuid
from decimal import Decimal, InvalidOperation

from PIL import Image, UnidentifiedImageError
from django.contrib.auth import authenticate, get_user_model, login, logout, update_session_auth_hash
from django.core.cache import cache
from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.http import JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from apps.common.currency import ExchangeRateError, currency_settings_json, rate_needs_refresh, update_exchange_rate
from apps.common.models import FinancialAuditEvent
from apps.restaurants.models import BusinessProfile
from apps.restaurants.capabilities import CAPABILITY_CODENAMES

User = get_user_model()
MAX_LOGIN_ATTEMPTS = 5
LOCKOUT_SECONDS = 15 * 60
PASSWORD_MIN_LENGTH = 12
MAX_LOGO_BYTES = 5 * 1024 * 1024
ALLOWED_LOGO_FORMATS = {"JPEG", "PNG", "WEBP"}


def _json_body(request):
    try:
        body = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return body if isinstance(body, dict) else None


def _auth_error(request):
    if request.user.is_authenticated and request.user.is_staff and request.user.is_active:
        return None
    return JsonResponse({"error": "Inicia sesión para continuar."}, status=401)


def _login_cache_key(request):
    address = request.META.get("REMOTE_ADDR", "unknown")
    return "dashboard-login:" + hashlib.sha256(address.encode()).hexdigest()


def _business_profile_json(profile):
    return {
        "name": profile.name,
        "cedulaJuridica": profile.cedula_juridica,
        "address": profile.address,
        "phone": profile.phone,
        "email": profile.email,
        "currency": "CRC",
        "logoUrl": profile.logo.url if profile.logo else "",
        "taxEnabled": profile.tax_enabled,
        "taxRate": float(profile.tax_rate),
        "serviceChargeEnabled": profile.service_charge_enabled,
        "serviceChargeRate": float(profile.service_charge_rate),
        "receiptPaperWidth": profile.receipt_paper_width,
        "receiptFooter": profile.receipt_footer,
        "themePalette": profile.theme_palette or {},
        "posLiquidGlass": profile.pos_liquid_glass,
        "requireGuestOrderApproval": profile.require_guest_order_approval,
        "requireCardRequestDetails": profile.require_card_request_details,
    }


def _validated_theme_palette(value):
    modes = ("light", "dark")
    colors = (
        "accent",
        "background",
        "surface",
        "elevatedSurface",
        "text",
        "mutedText",
        "border",
        "success",
        "warning",
        "danger",
    )
    if not isinstance(value, dict) or set(value) != set(modes):
        raise ValueError("La paleta debe incluir los modos claro y oscuro.")

    palette = {}
    for mode in modes:
        mode_colors = value[mode]
        if not isinstance(mode_colors, dict) or set(mode_colors) != set(colors):
            raise ValueError(f"La paleta del modo {mode} está incompleta.")
        palette[mode] = {}
        for color in colors:
            color_value = mode_colors[color]
            if not isinstance(color_value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color_value):
                raise ValueError("Cada color debe usar el formato HEX #RRGGBB.")
            palette[mode][color] = color_value.upper()
    return palette


def _validated_logo(upload):
    if upload is None:
        raise ValueError("Selecciona una imagen para el logo.")
    if upload.size > MAX_LOGO_BYTES:
        raise ValueError("El logo debe pesar 5 MB o menos.")
    try:
        with Image.open(upload) as image:
            if image.format not in ALLOWED_LOGO_FORMATS:
                raise ValueError("El logo debe ser una imagen PNG, JPEG o WEBP.")
            if image.width > 5000 or image.height > 5000 or image.width * image.height > 20_000_000:
                raise ValueError("El logo tiene dimensiones demasiado grandes.")
            image.load()
            normalized = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            output = io.BytesIO()
            normalized.save(output, format="WEBP", quality=90, method=6)
    except ValueError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise ValueError("No se pudo leer el logo. Selecciona una imagen válida.") from None
    content = output.getvalue()
    if not content or len(content) > MAX_LOGO_BYTES:
        raise ValueError("El logo procesado supera el límite permitido.")
    return ContentFile(content, name=f"logo-{uuid.uuid4().hex}.webp")


@require_GET
@ensure_csrf_cookie
def dashboard_status(request):
    authenticated = bool(request.user.is_authenticated and request.user.is_staff and request.user.is_active)
    return JsonResponse({
        "configured": User.objects.filter(is_staff=True).exists(),
        "authenticated": authenticated,
        "isOwner": bool(authenticated and request.user.is_superuser),
        "csrfToken": get_token(request),
        "lanEnabled": os.getenv("MESA_LAN_ENABLED", "false").lower() == "true",
        "lanUrl": os.getenv("MESA_PUBLIC_URL", "") if os.getenv("MESA_LAN_ENABLED") == "true" else "",
        "https": request.is_secure(),
        "shutdownEnabled": (
            os.getenv("MESA_SHUTDOWN_ENABLED") == "true"
            and request.META.get("REMOTE_ADDR") in {"127.0.0.1", "::1"}
        ),
        "username": request.user.get_username() if authenticated else "",
        "permissions": sorted({
            permission.rsplit(".", 1)[-1]
            for permission in request.user.get_all_permissions()
            if permission.startswith("restaurants.")
        }) if authenticated and not request.user.is_superuser else list(CAPABILITY_CODENAMES) if authenticated else [],
    })


@require_POST
@csrf_protect
def shutdown_desktop_app(request):
    if request.META.get("REMOTE_ADDR") not in {"127.0.0.1", "::1"}:
        return JsonResponse({"error": "Mesa solo se puede apagar desde la computadora anfitriona."}, status=403)
    if os.getenv("MESA_SHUTDOWN_ENABLED") != "true":
        return JsonResponse({"error": "El apagado desde el panel solo está disponible en el autoejecutable."}, status=503)
    if not request.user.is_authenticated or not request.user.is_staff or not request.user.is_active:
        return _auth_error(request)
    if not request.user.is_superuser:
        return JsonResponse({"error": "Solo la cuenta propietaria puede apagar Mesa."}, status=403)

    from config.runtime import shutdown_requested

    shutdown_timer = threading.Timer(0.75, shutdown_requested.set)
    shutdown_timer.daemon = True
    shutdown_timer.start()
    return JsonResponse({"shuttingDown": True})


@require_GET
@ensure_csrf_cookie
def guest_csrf_token(request):
    return JsonResponse({"csrfToken": get_token(request)})


@require_POST
@csrf_protect
def setup_dashboard(request):
    if request.META.get("REMOTE_ADDR") not in {"127.0.0.1", "::1"}:
        return JsonResponse({"error": "La contraseña inicial solo se puede configurar desde esta computadora."}, status=403)
    if User.objects.filter(is_staff=True).exists():
        return JsonResponse({"error": "El dashboard ya está configurado."}, status=409)

    data = _json_body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    password = data.get("password", "")
    confirmation = data.get("confirmation", "")
    if not isinstance(password, str) or len(password) < PASSWORD_MIN_LENGTH:
        return JsonResponse({"error": f"La contraseña debe tener al menos {PASSWORD_MIN_LENGTH} caracteres."}, status=400)
    if password != confirmation:
        return JsonResponse({"error": "Las contraseñas no coinciden."}, status=400)

    try:
        with transaction.atomic():
            if User.objects.filter(is_staff=True).exists():
                return JsonResponse({"error": "El dashboard ya está configurado."}, status=409)
            user = User.objects.create_user(username="admin", password=password, is_staff=True, is_superuser=True)
    except IntegrityError:
        return JsonResponse({"error": "El dashboard ya está configurado."}, status=409)
    login(request, user)
    return JsonResponse({"authenticated": True}, status=201)


@require_POST
@csrf_protect
def login_dashboard(request):
    data = _json_body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    password = data.get("password", "")
    if not isinstance(password, str):
        return JsonResponse({"error": "Contraseña incorrecta."}, status=401)

    key = _login_cache_key(request)
    attempts = cache.get(key, 0)
    if attempts >= MAX_LOGIN_ATTEMPTS:
        return JsonResponse({"error": "Demasiados intentos. Espera 15 minutos e inténtalo de nuevo."}, status=429)

    username = data.get("username", "admin")
    if not isinstance(username, str) or not username.strip():
        return JsonResponse({"error": "Escribe un nombre de usuario válido."}, status=400)
    user = authenticate(request, username=username.strip(), password=password)
    if not user or not user.is_staff:
        cache.set(key, attempts + 1, LOCKOUT_SECONDS)
        return JsonResponse({"error": "Contraseña incorrecta."}, status=401)

    cache.delete(key)
    login(request, user)
    return JsonResponse({"authenticated": True})


@require_POST
@csrf_protect
def logout_dashboard(request):
    if request.user.is_authenticated:
        logout(request)
    return JsonResponse({"authenticated": False})


@require_http_methods(["GET", "PATCH"])
@csrf_protect
def dashboard_business(request):
    auth_error = _auth_error(request)
    if auth_error:
        return auth_error

    profile = BusinessProfile.get_current()
    if request.method == "GET":
        if not request.user.is_superuser and not request.user.has_perm("restaurants.view_business"):
            return JsonResponse({"error": "No tienes permiso para consultar los datos del negocio."}, status=403)
        return JsonResponse(_business_profile_json(profile))

    if not request.user.is_superuser and not request.user.has_perm("restaurants.manage_business"):
        return JsonResponse({"error": "No tienes permiso para modificar los datos del negocio."}, status=403)

    data = _json_body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    allowed_fields = {
        "name", "cedulaJuridica", "address", "phone", "email",
        "taxEnabled", "taxRate", "serviceChargeEnabled", "serviceChargeRate",
        "receiptPaperWidth", "receiptFooter",
        "themePalette",
        "posLiquidGlass",
        "requireGuestOrderApproval",
        "requireCardRequestDetails",
    }
    if set(data) - allowed_fields:
        return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)

    fields = {"name": 100, "address": 240, "phone": 32, "email": 254}
    for field, max_length in fields.items():
        value = data.get(field, getattr(profile, field))
        if not isinstance(value, str) or len(value) > max_length:
            return JsonResponse({"error": f"El campo {field} no es válido."}, status=400)
        setattr(profile, field, value.strip())
    if not profile.name:
        return JsonResponse({"error": "El nombre del negocio es obligatorio."}, status=400)
    if profile.email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", profile.email):
        return JsonResponse({"error": "Escribe un correo electrónico válido."}, status=400)
    cedula_juridica = data.get("cedulaJuridica", profile.cedula_juridica)
    if not isinstance(cedula_juridica, str) or len(cedula_juridica) > 20:
        return JsonResponse({"error": "La cédula jurídica no es válida."}, status=400)
    normalized_cedula = cedula_juridica.strip().replace("-", "").replace(" ", "")
    if normalized_cedula and not re.fullmatch(r"\d{10}", normalized_cedula):
        return JsonResponse({"error": "La cédula jurídica debe contener 10 dígitos."}, status=400)
    profile.cedula_juridica = normalized_cedula
    for field, model_field in (
        ("taxEnabled", "tax_enabled"),
        ("serviceChargeEnabled", "service_charge_enabled"),
        ("requireGuestOrderApproval", "require_guest_order_approval"),
        ("requireCardRequestDetails", "require_card_request_details"),
        ("posLiquidGlass", "pos_liquid_glass"),
    ):
        value = data.get(field, getattr(profile, model_field))
        if not isinstance(value, bool):
            return JsonResponse({"error": f"El campo {field} no es válido."}, status=400)
        setattr(profile, model_field, value)
    for field, model_field in (
        ("taxRate", "tax_rate"),
        ("serviceChargeRate", "service_charge_rate"),
    ):
        try:
            rate = Decimal(str(data.get(field, getattr(profile, model_field))))
        except (InvalidOperation, TypeError, ValueError):
            return JsonResponse({"error": f"El campo {field} debe ser un porcentaje válido."}, status=400)
        if not rate.is_finite() or not Decimal("0") <= rate <= Decimal("100"):
            return JsonResponse({"error": f"El campo {field} debe estar entre 0 y 100."}, status=400)
        setattr(profile, model_field, rate.quantize(Decimal("0.01")))

    paper_width = data.get("receiptPaperWidth", profile.receipt_paper_width)
    if paper_width not in {"58", "80", "a4"}:
        return JsonResponse({"error": "Selecciona un ancho de impresión válido."}, status=400)
    receipt_footer = data.get("receiptFooter", profile.receipt_footer)
    if not isinstance(receipt_footer, str) or len(receipt_footer) > 240:
        return JsonResponse({"error": "El mensaje al pie debe tener 240 caracteres o menos."}, status=400)
    profile.receipt_paper_width = paper_width
    profile.receipt_footer = receipt_footer.strip()
    if "themePalette" in data:
        try:
            profile.theme_palette = _validated_theme_palette(data["themePalette"])
        except ValueError as error:
            return JsonResponse({"error": str(error)}, status=400)

    profile.save()
    return JsonResponse(_business_profile_json(profile))


@require_GET
def dashboard_business_branding(request):
    profile = BusinessProfile.get_current()
    return JsonResponse({
        "name": profile.name,
        "logoUrl": profile.logo.url if profile.logo else "",
        "receiptPaperWidth": profile.receipt_paper_width,
        "themePalette": profile.theme_palette or {},
        "posLiquidGlass": profile.pos_liquid_glass,
    })


@require_http_methods(["POST", "DELETE"])
@csrf_protect
def dashboard_business_logo(request):
    auth_error = _auth_error(request)
    if auth_error:
        return auth_error
    if not request.user.is_superuser and not request.user.has_perm("restaurants.manage_business"):
        return JsonResponse({"error": "No tienes permiso para modificar el logo del negocio."}, status=403)
    profile = BusinessProfile.get_current()
    if request.method == "DELETE":
        profile.logo = ""
        profile.save(update_fields=["logo", "updated_at"])
        return JsonResponse({"logoUrl": ""})
    try:
        logo = _validated_logo(request.FILES.get("logo"))
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    profile.logo.save(logo.name, logo, save=False)
    profile.save(update_fields=["logo", "updated_at"])
    return JsonResponse({"logoUrl": profile.logo.url, "name": profile.name}, status=201)


@require_GET
@csrf_protect
def financial_audit(request):
    if not request.user.is_authenticated or not request.user.is_superuser:
        status = 401 if not request.user.is_authenticated else 403
        return JsonResponse({"error": "Solo la cuenta propietaria puede consultar el historial de cambios."}, status=status)
    entity_type = request.GET.get("entityType", "")
    entity_id = request.GET.get("entityId", "")
    if entity_type not in FinancialAuditEvent.EntityType.values or not entity_id or len(entity_id) > 64:
        return JsonResponse({"error": "Selecciona un registro válido para consultar su historial."}, status=400)
    events = FinancialAuditEvent.objects.filter(entity_type=entity_type, entity_id=entity_id)[:100]
    return JsonResponse({
        "events": [
            {
                "id": event.pk,
                "action": event.action,
                "actor": event.actor_name,
                "reason": event.reason,
                "createdAt": event.created_at.isoformat(),
                "before": event.before_data,
                "after": event.after_data,
            }
            for event in events
        ],
    })


@require_http_methods(["GET", "PATCH", "POST"])
@csrf_protect
def currency_settings(request):
    profile = BusinessProfile.get_current()
    exchange_error = ""
    if request.method == "GET":
        if rate_needs_refresh(profile):
            try:
                update_exchange_rate(profile)
            except ExchangeRateError as error:
                exchange_error = str(error)
        return JsonResponse(currency_settings_json(profile, exchange_error))

    auth_error = _auth_error(request)
    if auth_error:
        return auth_error
    if not request.user.is_superuser and not request.user.has_perm("restaurants.manage_business"):
        return JsonResponse({"error": "No tienes permiso para modificar la moneda y el tipo de cambio."}, status=403)
    if request.method == "POST":
        try:
            update_exchange_rate(profile)
        except ExchangeRateError as error:
            return JsonResponse({"error": str(error)}, status=502)
        return JsonResponse(currency_settings_json(profile))

    data = _json_body(request)
    if data is None or set(data) != {"showUsdEquivalent", "exchangeRateSource", "manualRate"}:
        return JsonResponse({"error": "Completa las opciones de conversión de moneda."}, status=400)
    if not isinstance(data["showUsdEquivalent"], bool):
        return JsonResponse({"error": "La opción de equivalencia en dólares no es válida."}, status=400)
    source = data["exchangeRateSource"]
    if source not in {"bank", "manual"}:
        return JsonResponse({"error": "Selecciona un origen válido para el tipo de cambio."}, status=400)

    profile.show_usd_equivalent = data["showUsdEquivalent"]
    profile.exchange_rate_source = source
    if source == "manual":
        try:
            rate = Decimal(str(data["manualRate"]))
        except (InvalidOperation, TypeError, ValueError):
            return JsonResponse({"error": "Escribe un tipo de cambio manual válido."}, status=400)
        if not rate.is_finite() or not Decimal("0") < rate <= Decimal("100000"):
            return JsonResponse({"error": "El tipo de cambio debe ser mayor que cero y no superar 100 000 CRC por USD."}, status=400)
        profile.usd_exchange_rate = rate.quantize(Decimal("0.0001"))
        profile.exchange_rate_updated_at = timezone.now()
    else:
        profile.exchange_rate_updated_at = None
    profile.save()

    if source == "bank":
        try:
            update_exchange_rate(profile)
        except ExchangeRateError as error:
            exchange_error = str(error)
    return JsonResponse(currency_settings_json(profile, exchange_error))


@require_POST
@csrf_protect
def change_dashboard_password(request):
    auth_error = _auth_error(request)
    if auth_error:
        return auth_error

    data = _json_body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    current_password = data.get("currentPassword", "")
    new_password = data.get("newPassword", "")
    confirmation = data.get("confirmation", "")
    if not isinstance(current_password, str) or not request.user.check_password(current_password):
        return JsonResponse({"error": "La contraseña actual es incorrecta."}, status=400)
    if not isinstance(new_password, str) or len(new_password) < PASSWORD_MIN_LENGTH:
        return JsonResponse({"error": f"La contraseña nueva debe tener al menos {PASSWORD_MIN_LENGTH} caracteres."}, status=400)
    if new_password != confirmation:
        return JsonResponse({"error": "Las contraseñas nuevas no coinciden."}, status=400)

    request.user.set_password(new_password)
    request.user.save(update_fields=["password"])
    update_session_auth_hash(request, request.user)
    return JsonResponse({"updated": True})
