import json

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, transaction
from django.http import JsonResponse
from django.views.decorators.csrf import csrf_protect
from django.views.decorators.http import require_http_methods

from apps.restaurants.capabilities import CAPABILITY_CODENAMES, CAPABILITY_GROUPS, CAPABILITY_IMPLICATIONS

User = get_user_model()
MIN_PASSWORD_LENGTH = 12


def _body(request):
    try:
        payload = json.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


def _access_error(request, permission):
    if not request.user.is_authenticated or not request.user.is_staff or not request.user.is_active:
        return JsonResponse({"error": "Inicia sesión para continuar."}, status=401)
    if not request.user.is_superuser and not request.user.has_perm(f"restaurants.{permission}"):
        return JsonResponse({"error": "No tienes permiso para realizar esta acción."}, status=403)
    return None


def _actor_codenames(user):
    if user.is_superuser:
        return set(CAPABILITY_CODENAMES)
    granted = {
        permission.rsplit(".", 1)[-1]
        for permission in user.get_all_permissions()
        if permission.startswith("restaurants.")
    }.intersection(CAPABILITY_CODENAMES)
    for codename in tuple(granted):
        granted.update(CAPABILITY_IMPLICATIONS.get(codename, ()))
    return granted


def _selected_permissions(codenames, actor):
    if not isinstance(codenames, list) or any(not isinstance(code, str) for code in codenames):
        raise ValueError("Selecciona permisos válidos para el rol.")
    selected = set(codenames)
    if selected - set(CAPABILITY_CODENAMES):
        raise ValueError("El rol contiene permisos desconocidos.")
    if selected - _actor_codenames(actor):
        raise PermissionError("No puedes asignar permisos que tu cuenta no tiene.")
    for codename in tuple(selected):
        selected.update(CAPABILITY_IMPLICATIONS.get(codename, ()))
    permissions = list(Permission.objects.filter(
        content_type__app_label="restaurants",
        codename__in=selected,
    ))
    if {permission.codename for permission in permissions} != selected:
        raise RuntimeError("Faltan permisos del restaurante en la base de datos.")
    return permissions


def _selected_groups(role_ids, actor):
    if not isinstance(role_ids, list) or any(type(role_id) is not int for role_id in role_ids):
        raise ValueError("Selecciona roles válidos.")
    groups = list(Group.objects.filter(id__in=set(role_ids)).prefetch_related("permissions"))
    if len(groups) != len(set(role_ids)):
        raise ValueError("Uno o más roles ya no existen.")
    allowed = _actor_codenames(actor)
    for group in groups:
        group_permissions = list(group.permissions.all())
        if any(
            permission.content_type.app_label != "restaurants"
            or permission.codename not in CAPABILITY_CODENAMES
            for permission in group_permissions
        ):
            raise PermissionError(f"No se puede asignar el rol «{group.name}» porque contiene permisos externos al panel.")
        granted = {permission.codename for permission in group_permissions}
        if granted - allowed:
            raise PermissionError(f"No puedes asignar el rol «{group.name}» porque incluye permisos que tu cuenta no tiene.")
    return groups


def _serialize_group(group):
    return {
        "id": group.id,
        "name": group.name,
        "permissions": sorted(
            permission.codename
            for permission in group.permissions.all()
            if permission.content_type.app_label == "restaurants" and permission.codename in CAPABILITY_CODENAMES
        ),
    }


def _serialize_user(user, actor):
    return {
        "id": user.id,
        "username": user.get_username(),
        "email": user.email,
        "firstName": user.first_name,
        "lastName": user.last_name,
        "isActive": user.is_active,
        "isSuperuser": user.is_superuser,
        "isCurrentUser": user.id == actor.id,
        "roles": list(user.groups.values_list("name", flat=True)),
    }


def _capabilities_payload():
    return [
        {
            "key": group["key"],
            "label": group["label"],
            "permissions": [
                {"codename": code, "label": label}
                for code, label in group["permissions"]
            ],
        }
        for group in CAPABILITY_GROUPS
    ]


def _validate_username(username):
    if not isinstance(username, str) or not username.strip() or len(username.strip()) > 150:
        raise ValueError("Escribe un nombre de usuario válido.")
    return username.strip()


def _validate_name(value, label, maximum=150):
    if not isinstance(value, str) or len(value.strip()) > maximum:
        raise ValueError(f"El campo {label} no es válido.")
    return value.strip()


def _validate_password(password):
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"La contraseña debe tener al menos {MIN_PASSWORD_LENGTH} caracteres.")
    return password


def _validate_email(value):
    email = _validate_name(value, "correo", 254)
    if email:
        try:
            validate_email(email)
        except ValidationError as error:
            raise ValueError("Escribe un correo electrónico válido.") from error
    return email


@require_http_methods(["GET"])
@csrf_protect
def staff_access(request):
    access_error = _access_error(request, "view_staff")
    if access_error:
        return access_error
    users = User.objects.filter(is_staff=True).prefetch_related("groups").order_by("username")
    groups = Group.objects.prefetch_related("permissions").order_by("name")
    return JsonResponse({
        "users": [_serialize_user(user, request.user) for user in users],
        "roles": [_serialize_group(group) for group in groups],
        "capabilities": _capabilities_payload(),
        "assignablePermissions": sorted(_actor_codenames(request.user)),
        "canManage": request.user.is_superuser or request.user.has_perm("restaurants.manage_staff"),
    })


@require_http_methods(["POST"])
@csrf_protect
def create_staff_user(request):
    access_error = _access_error(request, "manage_staff")
    if access_error:
        return access_error
    data = _body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    if set(data) - {"username", "password", "email", "firstName", "lastName", "roleIds", "isActive"}:
        return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
    try:
        username = _validate_username(data.get("username"))
        password = _validate_password(data.get("password"))
        is_active = data.get("isActive", True)
        if not isinstance(is_active, bool):
            raise ValueError("El estado del usuario no es válido.")
        roles = _selected_groups(data.get("roleIds", []), request.user)
        with transaction.atomic():
            user = User.objects.create_user(
                username=username,
                password=password,
                email=_validate_email(data.get("email", "")),
                first_name=_validate_name(data.get("firstName", ""), "nombre"),
                last_name=_validate_name(data.get("lastName", ""), "apellido"),
                is_staff=True,
                is_active=is_active,
            )
            user.groups.set(roles)
    except (ValueError, PermissionError, ValidationError) as error:
        return JsonResponse({"error": str(error)}, status=400 if not isinstance(error, PermissionError) else 403)
    except IntegrityError:
        return JsonResponse({"error": "Ese nombre de usuario ya está registrado."}, status=409)
    return JsonResponse({"user": _serialize_user(user, request.user)}, status=201)


@require_http_methods(["PATCH"])
@csrf_protect
def update_staff_user(request, user_id):
    access_error = _access_error(request, "manage_staff")
    if access_error:
        return access_error
    data = _body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    if set(data) - {"username", "email", "firstName", "lastName", "password", "isActive", "roleIds"}:
        return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
    try:
        user = User.objects.get(pk=user_id, is_staff=True)
    except User.DoesNotExist:
        return JsonResponse({"error": "No se encontró el usuario."}, status=404)
    if user.is_superuser and user.id != request.user.id:
        return JsonResponse({"error": "No puedes modificar la cuenta del administrador principal."}, status=403)
    if user.id == request.user.id and "isActive" in data and data["isActive"] is False:
        return JsonResponse({"error": "No puedes desactivar tu propia cuenta."}, status=400)

    try:
        with transaction.atomic():
            if "username" in data:
                user.username = _validate_username(data["username"])
            if "email" in data:
                user.email = _validate_email(data["email"])
            if "firstName" in data:
                user.first_name = _validate_name(data["firstName"], "nombre")
            if "lastName" in data:
                user.last_name = _validate_name(data["lastName"], "apellido")
            if "isActive" in data:
                if not isinstance(data["isActive"], bool):
                    raise ValueError("El estado del usuario no es válido.")
                user.is_active = data["isActive"]
            if "password" in data and data["password"]:
                user.set_password(_validate_password(data["password"]))
            if "roleIds" in data and not user.is_superuser:
                user.groups.set(_selected_groups(data["roleIds"], request.user))
            user.save()
    except (ValueError, PermissionError, ValidationError) as error:
        return JsonResponse({"error": str(error)}, status=400 if not isinstance(error, PermissionError) else 403)
    except IntegrityError:
        return JsonResponse({"error": "Ese nombre de usuario ya está registrado."}, status=409)
    return JsonResponse({"user": _serialize_user(user, request.user)})


@require_http_methods(["POST"])
@csrf_protect
def create_staff_role(request):
    access_error = _access_error(request, "manage_staff")
    if access_error:
        return access_error
    data = _body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    if set(data) - {"name", "permissions"}:
        return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
    try:
        name = _validate_name(data.get("name"), "nombre del rol")
        if not name:
            raise ValueError("Escribe un nombre para el rol.")
        permissions = _selected_permissions(data.get("permissions", []), request.user)
        with transaction.atomic():
            group = Group.objects.create(name=name)
            group.permissions.set(permissions)
    except (ValueError, PermissionError) as error:
        return JsonResponse({"error": str(error)}, status=400 if not isinstance(error, PermissionError) else 403)
    except IntegrityError:
        return JsonResponse({"error": "Ya existe un rol con ese nombre."}, status=409)
    return JsonResponse({"role": _serialize_group(group)}, status=201)


@require_http_methods(["PATCH", "DELETE"])
@csrf_protect
def update_staff_role(request, role_id):
    access_error = _access_error(request, "manage_staff")
    if access_error:
        return access_error
    try:
        group = Group.objects.get(pk=role_id)
    except Group.DoesNotExist:
        return JsonResponse({"error": "No se encontró el rol."}, status=404)
    if request.method == "DELETE":
        if group.user_set.exists():
            return JsonResponse({"error": "Quita este rol de los usuarios antes de eliminarlo."}, status=409)
        group.delete()
        return JsonResponse({"deleted": True})

    data = _body(request)
    if data is None:
        return JsonResponse({"error": "La solicitud no tiene un formato válido."}, status=400)
    if set(data) - {"name", "permissions"}:
        return JsonResponse({"error": "La solicitud contiene campos no permitidos."}, status=400)
    try:
        name = None
        permissions = None
        if "name" in data:
            name = _validate_name(data["name"], "nombre del rol")
            if not name:
                raise ValueError("Escribe un nombre para el rol.")
        if "permissions" in data:
            permissions = _selected_permissions(data["permissions"], request.user)
        with transaction.atomic():
            if name is not None:
                group.name = name
            group.save()
            if permissions is not None:
                group.permissions.set(permissions)
    except (ValueError, PermissionError) as error:
        return JsonResponse({"error": str(error)}, status=400 if not isinstance(error, PermissionError) else 403)
    except IntegrityError:
        return JsonResponse({"error": "Ya existe un rol con ese nombre."}, status=409)
    return JsonResponse({"role": _serialize_group(group)})
