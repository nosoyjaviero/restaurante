import json
import math

from django.db.models import F
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_http_methods

from .models import FloorPlanConfiguration

MAX_LAYOUT_BYTES = 1_000_000
MAX_FLOORS = 30
MAX_TABLES_PER_FLOOR = 100
MAX_LOOSE_CHAIRS_PER_FLOOR = 200
MAX_BAR_CHAIRS = 30


def _error(request, codename):
    if not request.user.is_authenticated or not request.user.is_active or not request.user.is_staff:
        return JsonResponse({"error": "Inicia sesión para continuar."}, status=401)
    if not request.user.is_superuser and not request.user.has_perm(f"restaurants.{codename}"):
        return JsonResponse({"error": "No tienes permiso para modificar la distribución."}, status=403)
    return None


def _finite_number(value, label, minimum=0, maximum=100):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"El valor de {label} no es válido.")
    if not minimum <= value <= maximum:
        raise ValueError(f"El valor de {label} debe estar entre {minimum} y {maximum}.")
    return value


def _name(value, label):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 100:
        raise ValueError(f"Escribe un nombre válido para {label}.")
    return value.strip()


def _validate_bar(bar):
    if bar is None:
        return None
    required = {"name", "x", "y", "width", "height"}
    if not isinstance(bar, dict) or not required <= set(bar) or set(bar) - required - {"chairs"}:
        raise ValueError("La configuración del bar no es válida.")
    chairs = bar.get("chairs", [])
    if not isinstance(chairs, list) or len(chairs) > MAX_BAR_CHAIRS:
        raise ValueError(f"El bar puede tener hasta {MAX_BAR_CHAIRS} sillas.")
    validated_chairs = []
    for chair in chairs:
        if not isinstance(chair, dict) or set(chair) != {"id", "x", "y", "angle", "qrEnabled"}:
            raise ValueError("La configuración de una silla del bar no es válida.")
        if type(chair["id"]) is not int or chair["id"] < 1:
            raise ValueError("El identificador de una silla del bar no es válido.")
        if type(chair["qrEnabled"]) is not bool:
            raise ValueError("La configuración de QR de una silla del bar no es válida.")
        validated_chairs.append({
            "id": chair["id"],
            "x": _finite_number(chair["x"], "la posición horizontal de una silla del bar"),
            "y": _finite_number(chair["y"], "la posición vertical de una silla del bar"),
            "angle": _finite_number(chair["angle"], "el ángulo de una silla del bar", 0, 360),
            "qrEnabled": chair["qrEnabled"],
        })
    if len({chair["id"] for chair in validated_chairs}) != len(validated_chairs):
        raise ValueError("No puede repetirse el identificador de una silla del bar.")
    return {
        "name": _name(bar["name"], "el área"),
        "x": _finite_number(bar["x"], "la posición horizontal"),
        "y": _finite_number(bar["y"], "la posición vertical"),
        "width": _finite_number(bar["width"], "el ancho", 1, 60),
        "height": _finite_number(bar["height"], "el alto", 1, 60),
        "chairs": validated_chairs,
    }


def _validate_entrance(entrance):
    if entrance is None:
        return None
    if not isinstance(entrance, dict) or set(entrance) != {"x", "y", "angle"}:
        raise ValueError("La configuración de la entrada no es válida.")
    return {
        "x": _finite_number(entrance["x"], "la posición horizontal de la entrada"),
        "y": _finite_number(entrance["y"], "la posición vertical de la entrada"),
        "angle": _finite_number(entrance["angle"], "la orientación de la entrada", 0, 360),
    }


def _validate_table(table):
    required = {"id", "x", "y", "seats", "chairAngles", "shape", "name"}
    if not isinstance(table, dict) or not required <= set(table) or set(table) - required - {"scale"}:
        raise ValueError("La configuración de una mesa no es válida.")
    table_id = table["id"]
    if type(table_id) is not int or table_id < 1:
        raise ValueError("El identificador de una mesa no es válido.")
    seats = table["seats"]
    angles = table["chairAngles"]
    if type(seats) is not int or not 1 <= seats <= 10:
        raise ValueError("Cada mesa debe tener entre 1 y 10 sillas.")
    if not isinstance(angles, list) or len(angles) != seats:
        raise ValueError("Acomoda una posición para cada silla de la mesa.")
    if not isinstance(table["shape"], str) or table["shape"] not in {"round", "square"}:
        raise ValueError("La forma de la mesa no es válida.")
    return {
        "id": table_id,
        "x": _finite_number(table["x"], "la posición horizontal"),
        "y": _finite_number(table["y"], "la posición vertical"),
        "seats": seats,
        "chairAngles": [_finite_number(angle, "el ángulo de una silla", 0, 360) for angle in angles],
        "shape": table["shape"],
        "name": _name(table["name"], "la mesa"),
        "scale": _finite_number(table.get("scale", 1), "el tamaño de la mesa", 0.6, 2),
    }


def _validate_loose_chair(chair):
    expected = {"id", "x", "y", "angle", "pairId"}
    allowed = expected | {"qrEnabled"}
    if not isinstance(chair, dict) or not expected.issubset(chair) or set(chair) - allowed:
        raise ValueError("La configuración de una silla sin mesa no es válida.")
    chair_id = chair["id"]
    pair_id = chair["pairId"]
    if type(chair_id) is not int or chair_id < 1:
        raise ValueError("El identificador de una silla no es válido.")
    if pair_id is not None and (not isinstance(pair_id, str) or not pair_id.strip() or len(pair_id) > 40):
        raise ValueError("El identificador de la pareja de sillas no es válido.")
    qr_enabled = chair.get("qrEnabled", True)
    if not isinstance(qr_enabled, bool):
        raise ValueError("El estado del código QR de la silla no es válido.")
    return {
        "id": chair_id,
        "x": _finite_number(chair["x"], "la posición horizontal de una silla"),
        "y": _finite_number(chair["y"], "la posición vertical de una silla"),
        "angle": _finite_number(chair["angle"], "el ángulo de una silla", 0, 360),
        "pairId": pair_id,
        "qrEnabled": qr_enabled,
    }


def _validate_floors(floors):
    if not isinstance(floors, list) or not 1 <= len(floors) <= MAX_FLOORS:
        raise ValueError(f"El plano debe tener entre 1 y {MAX_FLOORS} pisos.")
    validated = []
    floor_ids = set()
    for floor in floors:
        required = {"id", "name", "tables", "bar"}
        if not isinstance(floor, dict) or not required <= set(floor) or set(floor) - required - {"entrance", "looseChairs"}:
            raise ValueError("La configuración de un piso no es válida.")
        floor_id = floor["id"]
        if not isinstance(floor_id, str) or not floor_id.strip() or len(floor_id) > 64 or floor_id in floor_ids:
            raise ValueError("El identificador de un piso no es válido.")
        floor_ids.add(floor_id)
        tables = floor["tables"]
        if not isinstance(tables, list) or len(tables) > MAX_TABLES_PER_FLOOR:
            raise ValueError(f"Cada piso puede tener hasta {MAX_TABLES_PER_FLOOR} mesas.")
        validated_tables = [_validate_table(table) for table in tables]
        if len({table["id"] for table in validated_tables}) != len(validated_tables):
            raise ValueError("No puede repetirse el identificador de una mesa en el mismo piso.")
        bar = _validate_bar(floor["bar"])
        if bar and {table["id"] for table in validated_tables}.intersection(chair["id"] for chair in bar["chairs"]):
            raise ValueError("Los identificadores de las sillas del bar deben ser distintos a los de las mesas.")
        loose_chairs = floor.get("looseChairs", [])
        if not isinstance(loose_chairs, list) or len(loose_chairs) > MAX_LOOSE_CHAIRS_PER_FLOOR:
            raise ValueError(f"Cada piso puede tener hasta {MAX_LOOSE_CHAIRS_PER_FLOOR} sillas sin mesa.")
        validated_chairs = [_validate_loose_chair(chair) for chair in loose_chairs]
        if len({chair["id"] for chair in validated_chairs}) != len(validated_chairs):
            raise ValueError("No puede repetirse el identificador de una silla en el mismo piso.")
        orderable_ids = {table["id"] for table in validated_tables}
        orderable_ids.update(chair["id"] for chair in (bar or {}).get("chairs", []))
        if orderable_ids.intersection(chair["id"] for chair in validated_chairs):
            raise ValueError("Los identificadores de las sillas independientes deben ser únicos.")
        pair_counts = {}
        for chair in validated_chairs:
            if chair["pairId"]:
                pair_counts[chair["pairId"]] = pair_counts.get(chair["pairId"], 0) + 1
        if any(count != 2 for count in pair_counts.values()):
            raise ValueError("Cada pareja debe contener exactamente dos sillas.")
        validated.append({
            "id": floor_id,
            "name": _name(floor["name"], "el piso"),
            "tables": validated_tables,
            "bar": bar,
            "entrance": _validate_entrance(floor.get("entrance")),
            "looseChairs": validated_chairs,
        })
    return validated


@require_http_methods(["GET", "PATCH"])
@csrf_protect
def floor_plan(request):
    access_error = _error(request, "view_floorplan")
    if access_error:
        return access_error
    configuration = FloorPlanConfiguration.get_current()
    if request.method == "GET":
        return JsonResponse({"floors": configuration.floors, "revision": configuration.revision})

    if not request.user.is_superuser and not request.user.has_perm("restaurants.manage_floorplan"):
        return JsonResponse({"error": "No tienes permiso para cambiar la distribución."}, status=403)
    if len(request.body) > MAX_LAYOUT_BYTES:
        return JsonResponse({"error": "El plano enviado es demasiado grande."}, status=413)
    try:
        payload = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    if not isinstance(payload, dict) or set(payload) != {"floors", "revision"}:
        return JsonResponse({"error": "La solicitud debe contener los pisos y su versión."}, status=400)
    revision = payload["revision"]
    if type(revision) is not int or revision < 0:
        return JsonResponse({"error": "La versión del plano no es válida."}, status=400)
    try:
        floors = _validate_floors(payload["floors"])
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)
    updated = FloorPlanConfiguration.objects.filter(pk=configuration.pk, revision=revision).update(
        floors=floors,
        revision=F("revision") + 1,
        updated_at=timezone.now(),
    )
    if not updated:
        current = FloorPlanConfiguration.objects.get(pk=configuration.pk)
        return JsonResponse({
            "error": "El plano cambió en otro equipo. Recarga el plano antes de volver a guardar.",
            "revision": current.revision,
        }, status=409)
    return JsonResponse({"floors": floors, "revision": revision + 1})


@require_http_methods(["GET"])
@csrf_protect
def floor_plan_tables(request):
    user = request.user
    if not user.is_authenticated or not user.is_active or not user.is_staff:
        return JsonResponse({"error": "Inicia sesión para continuar."}, status=401)
    if not user.is_superuser and not any(
        user.has_perm(f"restaurants.{permission}")
        for permission in ("view_floorplan", "view_orders", "manage_orders", "view_payments")
    ):
        return JsonResponse({"error": "No tienes permiso para consultar las mesas."}, status=403)
    configuration = FloorPlanConfiguration.get_current()
    return JsonResponse({
        "floors": [
            {
                "id": floor["id"],
                "name": floor["name"],
                "tables": [
                    {"id": table["id"], "name": table["name"], "seats": table["seats"]}
                    for table in floor["tables"]
                ] + [
                    {
                        "id": chair["id"],
                        "name": f'{floor["bar"]["name"]} · Silla {index + 1}',
                        "seats": 0,
                        "isBarChair": True,
                        "qrEnabled": chair["qrEnabled"],
                    }
                    for index, chair in enumerate((floor["bar"] or {}).get("chairs", []))
                ] + [
                    {
                        "id": chair["id"],
                        "name": f'Silla independiente {index + 1}',
                        "seats": 0,
                        "isIndependentChair": True,
                        "qrEnabled": chair["qrEnabled"],
                    }
                    for index, chair in enumerate(floor.get("looseChairs", []))
                ],
            }
            for floor in configuration.floors
        ],
    })
