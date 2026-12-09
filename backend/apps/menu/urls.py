from django.urls import path

from .views import create_category, create_product, menu_catalog, product_detail, product_discount

urlpatterns = [
    path("", menu_catalog, name="menu-catalog"),
    path("categories/", create_category, name="menu-category-create"),
    path("products/", create_product, name="menu-product-create"),
    path("products/<int:product_id>/", product_detail, name="menu-product-detail"),
    path("products/<int:product_id>/discount/", product_discount, name="menu-product-discount"),
]
