from django.contrib import admin
from django.conf import settings
from django.urls import include, path, re_path
from django.views.static import serve

from .frontend import frontend_asset, frontend_index
from apps.common.dashboard_views import (
    change_dashboard_password,
    dashboard_business,
    dashboard_business_branding,
    dashboard_business_logo,
    dashboard_status,
    currency_settings,
    guest_csrf_token,
    login_dashboard,
    logout_dashboard,
    shutdown_desktop_app,
    setup_dashboard,
)
from apps.common.staff_views import (
    create_staff_role,
    create_staff_user,
    staff_access,
    update_staff_role,
    update_staff_user,
)
from apps.floorplan.views import floor_plan, floor_plan_tables


def media_asset(request, path):
    return serve(request, path, document_root=settings.MEDIA_ROOT)


urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/status/", dashboard_status, name="dashboard-status"),
    path("api/guest/csrf/", guest_csrf_token, name="guest-csrf-token"),
    path("api/auth/setup/", setup_dashboard, name="dashboard-setup"),
    path("api/auth/login/", login_dashboard, name="dashboard-login"),
    path("api/auth/logout/", logout_dashboard, name="dashboard-logout"),
    path("api/auth/password/", change_dashboard_password, name="dashboard-password"),
    path("api/system/shutdown/", shutdown_desktop_app, name="desktop-shutdown"),
    path("api/business/", dashboard_business, name="dashboard-business"),
    path("api/business/branding/", dashboard_business_branding, name="business-branding"),
    path("api/business/logo/", dashboard_business_logo, name="business-logo"),
    path("api/currency/", currency_settings, name="currency-settings"),
    path("api/floorplan/", floor_plan, name="floor-plan"),
    path("api/floorplan/tables/", floor_plan_tables, name="floor-plan-tables"),
    path("api/menu/", include("apps.menu.urls")),
    path("api/orders/", include("apps.orders.urls")),
    path("api/delivery/", include("apps.delivery.urls")),
    path("api/expenses/", include("apps.expenses.urls")),
    path("api/staff/", staff_access, name="staff-access"),
    path("api/staff/users/", create_staff_user, name="staff-user-create"),
    path("api/staff/users/<int:user_id>/", update_staff_user, name="staff-user-update"),
    path("api/staff/roles/", create_staff_role, name="staff-role-create"),
    path("api/staff/roles/<int:role_id>/", update_staff_role, name="staff-role-update"),
    path("", frontend_index, name="frontend-index"),
    path("menu", frontend_index, name="public-menu-index"),
    path("menu/", frontend_index, name="public-menu"),
    path("waiter", frontend_index, name="waiter-app-index"),
    path("waiter/", frontend_index, name="waiter-app"),
    path("kitchen", frontend_index, name="kitchen-app-index"),
    path("kitchen/", frontend_index, name="kitchen-app"),
    path("tienda", frontend_index, name="delivery-store-index"),
    path("tienda/", frontend_index, name="delivery-store"),
    path("repartidor", frontend_index, name="delivery-driver-index"),
    path("repartidor/", frontend_index, name="delivery-driver"),
    re_path(
        r"^(?P<asset_path>assets/.+|icons/.+|manifest\.webmanifest|sw\.js)$",
        frontend_asset,
        name="frontend-asset",
    ),
    re_path(r"^media/(?P<path>.+)$", media_asset),
    path("api/", include("apps.common.urls")),
]
