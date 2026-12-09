from django.urls import path

from .views import expense_categories, expense_detail, expenses, financial_summary

urlpatterns = [
    path("financial-summary/", financial_summary, name="financial-summary"),
    path("", expenses, name="expenses"),
    path("categories/", expense_categories, name="expense-categories"),
    path("categories/<int:category_id>/", expense_categories, name="expense-category-detail"),
    path("<int:expense_id>/", expense_detail, name="expense-detail"),
]
