from django.urls import path

from .views import (
    create_delivery_order,
    delivery_admin,
    delivery_order_tracking,
    delivery_quote,
    delivery_settings_public,
    driver_location,
    driver_login,
    driver_logout,
    driver_offer_action,
    driver_order_action,
    driver_presence,
    driver_status,
    register_driver,
)

urlpatterns = [
    path("public-settings/", delivery_settings_public, name="delivery-public-settings"),
    path("quote/", delivery_quote, name="delivery-quote"),
    path("orders/", create_delivery_order, name="delivery-order-create"),
    path("orders/track/<uuid:tracking_token>/", delivery_order_tracking, name="delivery-order-track"),
    path("admin/", delivery_admin, name="delivery-admin"),
    path("drivers/register/", register_driver, name="delivery-driver-register"),
    path("drivers/login/", driver_login, name="delivery-driver-login"),
    path("drivers/status/", driver_status, name="delivery-driver-status"),
    path("drivers/logout/", driver_logout, name="delivery-driver-logout"),
    path("drivers/presence/", driver_presence, name="delivery-driver-presence"),
    path("drivers/location/", driver_location, name="delivery-driver-location"),
    path("drivers/offers/<int:offer_id>/", driver_offer_action, name="delivery-driver-offer"),
    path("drivers/orders/<uuid:order_id>/", driver_order_action, name="delivery-driver-order"),
]
