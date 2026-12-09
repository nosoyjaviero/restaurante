from decimal import Decimal

from django.db import migrations


STARTER_CATALOG = (
    ("Entradas", (
        ("Tostada de aguacate", "Masa madre, aguacate y huevo pochado.", "145.00", "🥑"),
        ("Ensalada de temporada", "Hojas frescas, fruta y vinagreta cítrica.", "155.00", "🥗"),
    )),
    ("Principales", (
        ("Pasta al pomodoro", "Tomates frescos, albahaca y parmesano.", "189.00", "🍝"),
        ("Pollo al limón", "Pollo a la plancha con verduras y salsa de limón.", "215.00", "🍗"),
    )),
    ("Bebidas", (
        ("Limonada de la casa", "Limón natural, hierbabuena y hielo.", "68.00", "🍋"),
        ("Agua fresca de jamaica", "Jamaica natural servida fría.", "55.00", "🧃"),
    )),
    ("Postres", (
        ("Croissant de almendra", "Hojaldre de mantequilla, recién horneado.", "95.00", "🥐"),
        ("Tarta de limón", "Crema de limón y base crujiente.", "88.00", "🍰"),
    )),
)


def seed_starter_catalog(apps, schema_editor):
    MenuCategory = apps.get_model("menu", "MenuCategory")
    MenuProduct = apps.get_model("menu", "MenuProduct")
    for category_name, products in STARTER_CATALOG:
        category, _ = MenuCategory.objects.get_or_create(name=category_name)
        for name, description, price, emoji in products:
            MenuProduct.objects.get_or_create(
                category=category,
                name=name,
                defaults={
                    "description": description,
                    "price": Decimal(price),
                    "emoji": emoji,
                    "available": True,
                },
            )


class Migration(migrations.Migration):

    dependencies = [
        ("menu", "0001_initial"),
    ]

    operations = [
        migrations.RunPython(seed_starter_catalog, migrations.RunPython.noop),
    ]
