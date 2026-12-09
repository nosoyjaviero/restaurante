from django.urls import path

from .dashboard_views import financial_audit
from .views import health_check

urlpatterns = [
    path("health/", health_check, name="health-check"),
    path("financial-audit/", financial_audit, name="financial-audit"),
]
