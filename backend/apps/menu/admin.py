from django.contrib import admin

from .models import MenuCategory, MenuProduct, ProductDiscount


@admin.register(MenuCategory)
class MenuCategoryAdmin(admin.ModelAdmin):
    search_fields = ["name"]


@admin.register(MenuProduct)
class MenuProductAdmin(admin.ModelAdmin):
    list_display = ["name", "category", "price", "available"]
    list_filter = ["category", "available"]
    exclude = ["fulfillment"]
    search_fields = ["name", "description"]


@admin.register(ProductDiscount)
class ProductDiscountAdmin(admin.ModelAdmin):
    list_display = ["product", "kind", "value", "recurrence", "starts_on", "ends_on", "active"]
    list_filter = ["kind", "recurrence", "active"]
    search_fields = ["product__name"]
