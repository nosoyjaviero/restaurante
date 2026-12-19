from django.urls import path

from .views import (
    create_category,
    create_product,
    expiry_promotion,
    inventory,
    inventory_batch_detail,
    inventory_ingredient_detail,
    inventory_purchase,
    menu_catalog,
    product_detail,
    product_discount,
    product_reviews,
    suppliers,
    supplier_detail,
)

urlpatterns = [
    path("", menu_catalog, name="menu-catalog"),
    path("categories/", create_category, name="menu-category-create"),
    path("products/", create_product, name="menu-product-create"),
    path("products/<int:product_id>/", product_detail, name="menu-product-detail"),
    path("products/<int:product_id>/discount/", product_discount, name="menu-product-discount"),
    path("products/<int:product_id>/expiry-promotion/", expiry_promotion, name="menu-expiry-promotion"),
    path("products/<int:product_id>/reviews/", product_reviews, name="menu-product-reviews"),
    path("inventory/", inventory, name="menu-inventory"),
    path("inventory/batches/<int:batch_id>/", inventory_batch_detail, name="menu-inventory-batch"),
    path("inventory/<int:ingredient_id>/", inventory_ingredient_detail, name="menu-inventory-ingredient"),
    path("inventory/<int:ingredient_id>/purchases/", inventory_purchase, name="menu-inventory-purchase"),
    path("suppliers/", suppliers, name="menu-suppliers"),
    path("suppliers/<int:supplier_id>/", supplier_detail, name="menu-supplier-detail"),
]
