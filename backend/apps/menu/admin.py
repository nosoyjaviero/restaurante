from django.contrib import admin

from .models import Ingredient, InventoryMovement, MenuCategory, MenuProduct, ProductDiscount, ProductIngredient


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


@admin.register(Ingredient)
class IngredientAdmin(admin.ModelAdmin):
    list_display = ["name", "base_unit", "low_stock_threshold", "average_unit_cost"]
    search_fields = ["name"]


@admin.register(ProductIngredient)
class ProductIngredientAdmin(admin.ModelAdmin):
    list_display = ["product", "ingredient", "quantity_per_item"]
    search_fields = ["product__name", "ingredient__name"]


@admin.register(InventoryMovement)
class InventoryMovementAdmin(admin.ModelAdmin):
    list_display = ["ingredient", "kind", "quantity_change", "total_cost", "created_at"]
    list_filter = ["kind"]
    search_fields = ["ingredient__name", "note"]
    readonly_fields = ["ingredient", "kind", "quantity_change", "total_cost", "note", "order_item_id", "created_at"]
