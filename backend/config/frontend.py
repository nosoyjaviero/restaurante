import mimetypes
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404
from django.views.decorators.http import require_GET


def _serve_file(relative_path: str) -> FileResponse:
    root = Path(settings.FRONTEND_DIST_DIR).resolve()
    file_path = (root / relative_path).resolve()
    if not file_path.is_relative_to(root) or not file_path.is_file():
        raise Http404("Archivo del frontend no encontrado.")

    content_type, _ = mimetypes.guess_type(file_path.name)
    return FileResponse(open(file_path, "rb"), content_type=content_type or "application/octet-stream")


@require_GET
def frontend_index(request):
    return _serve_file("index.html")


@require_GET
def frontend_asset(request, asset_path):
    return _serve_file(asset_path)
