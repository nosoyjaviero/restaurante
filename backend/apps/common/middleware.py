from django.conf import settings
from django.http import JsonResponse


class LanGuestAccessMiddleware:
    guest_paths = {"/menu", "/menu/", "/waiter", "/waiter/", "/kitchen", "/kitchen/"}
    static_prefixes = ("/assets/", "/icons/", "/media/")

    def __init__(self, get_response):
        self.get_response = get_response

    @classmethod
    def _allowed_from_lan(cls, request):
        path = request.path
        method = request.method
        if path in cls.guest_paths or path in {"/sw.js", "/manifest.webmanifest"}:
            return method in {"GET", "HEAD"}
        if path.startswith(cls.static_prefixes):
            return method in {"GET", "HEAD"}
        if path == "/api/auth/status/":
            return method in {"GET", "HEAD"}
        if path == "/api/guest/csrf/":
            return method in {"GET", "HEAD"}
        if path == "/api/business/branding/":
            return method in {"GET", "HEAD"}
        if path in {"/api/auth/login/", "/api/auth/logout/", "/api/auth/password/"}:
            return method == "POST"
        if path == "/api/floorplan/tables/":
            return method in {"GET", "HEAD"}
        if path.startswith("/api/menu/"):
            return method in {"GET", "HEAD"}
        if path == "/api/orders/":
            return method in {"GET", "POST"}
        if path.startswith("/api/orders/items/"):
            return method == "PATCH"
        if path == "/api/orders/sessions/":
            return method in {"GET", "HEAD"}
        if path.startswith("/api/orders/guest/"):
            return method in {"GET", "HEAD", "POST"}
        if path == "/api/health/":
            return method in {"GET", "HEAD"}
        return False

    def __call__(self, request):
        if settings.LAN_GUEST_ONLY:
            remote_address = request.META.get("REMOTE_ADDR", "")
            is_local = remote_address in {"127.0.0.1", "::1"}
            if not is_local and not self._allowed_from_lan(request):
                return JsonResponse(
                    {"error": "Esta ruta no está disponible por la red local."},
                    status=403,
                )
        return self.get_response(request)
