import json
from decimal import Decimal, InvalidOperation
from urllib.error import URLError
from urllib.request import Request, urlopen

from django.utils import timezone

from apps.restaurants.models import BusinessProfile

BCCR_RATE_URL = "https://api.hacienda.go.cr/indicadores/tc/dolar"
MAX_RATE_RESPONSE_BYTES = 16 * 1024


class ExchangeRateError(Exception):
    pass


def rate_needs_refresh(profile):
    if profile.exchange_rate_source != "bank":
        return False
    if not profile.exchange_rate_updated_at:
        return True
    return timezone.localtime(profile.exchange_rate_updated_at).date() < timezone.localdate()


def update_exchange_rate(profile):
    request = Request(
        BCCR_RATE_URL,
        headers={"Accept": "application/json", "User-Agent": "MesaRestaurant/1.0"},
    )
    try:
        with urlopen(request, timeout=5) as response:
            body = response.read(MAX_RATE_RESPONSE_BYTES + 1)
    except (URLError, TimeoutError, OSError) as error:
        raise ExchangeRateError("No se pudo consultar el tipo de cambio oficial. Puedes ingresar uno manualmente.") from error
    if len(body) > MAX_RATE_RESPONSE_BYTES:
        raise ExchangeRateError("La respuesta del tipo de cambio superó el tamaño permitido.")
    try:
        payload = json.loads(body.decode("utf-8"))
        raw_rate = payload["compra"]["valor"]
        rate = Decimal(str(raw_rate))
    except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError, InvalidOperation, ValueError) as error:
        raise ExchangeRateError("El servicio del tipo de cambio devolvió una respuesta inválida.") from error
    if not rate.is_finite() or not Decimal("0") < rate <= Decimal("100000"):
        raise ExchangeRateError("El servicio devolvió un tipo de cambio fuera del rango permitido.")

    profile.exchange_rate_source = "bank"
    profile.usd_exchange_rate = rate.quantize(Decimal("0.0001"))
    profile.exchange_rate_updated_at = timezone.now()
    profile.save(update_fields=("exchange_rate_source", "usd_exchange_rate", "exchange_rate_updated_at", "updated_at"))
    return profile


def currency_settings_json(profile, error=""):
    return {
        "currency": "CRC",
        "usdExchangeRate": float(profile.usd_exchange_rate) if profile.usd_exchange_rate is not None else None,
        "exchangeRateSource": profile.exchange_rate_source,
        "exchangeRateUpdatedAt": profile.exchange_rate_updated_at.isoformat() if profile.exchange_rate_updated_at else None,
        "showUsdEquivalent": profile.show_usd_equivalent,
        "exchangeRateError": error,
    }
