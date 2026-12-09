from django.contrib import admin

from .models import BusinessProfile


@admin.register(BusinessProfile)
class BusinessProfileAdmin(admin.ModelAdmin):
    list_display = ("name", "phone", "email", "updated_at")

    def has_add_permission(self, request):
        return not BusinessProfile.objects.exists()
