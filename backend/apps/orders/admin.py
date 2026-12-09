from django.contrib import admin

from .models import Order, OrderItem, Payment


class OrderItemInline(admin.TabularInline):
    model = OrderItem
    extra = 0


@admin.register(Order)
class OrderAdmin(admin.ModelAdmin):
    list_display = ["table_name", "customer", "created_at"]
    list_filter = ["floor_id", "created_at"]
    search_fields = ["table_name", "customer"]
    inlines = [OrderItemInline]


@admin.register(Payment)
class PaymentAdmin(admin.ModelAdmin):
    list_display = ["table_id", "amount", "method", "customer", "created_at"]
    list_filter = ["method", "created_at"]
