import html
import secrets
from datetime import datetime, time, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group, Permission
from django.core.files.base import ContentFile
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone
from django.utils.text import slugify

from apps.menu.models import DemoSale, MenuCategory, MenuProduct
from apps.restaurants.capabilities import CAPABILITY_IMPLICATIONS


MENU = (
    {
        "category": "Desayunos",
        "products": (
            ("Gallo pinto con natilla", "Arroz y frijoles con natilla y plátano maduro.", "3200", "🍳", "#d99b42"),
            ("Pinto con huevo y queso", "Gallo pinto acompañado de huevo, queso y tortilla.", "3900", "🍳", "#a86636"),
            ("Chorreadas con natilla", "Tortillas dulces de maíz tierno con natilla.", "2800", "🌽", "#e7bb55"),
        ),
    },
    {
        "category": "Platos típicos",
        "products": (
            ("Casado con pollo", "Pollo, arroz, frijoles, ensalada, picadillo y plátano.", "5200", "🍗", "#5b874c"),
            ("Casado con pescado", "Pescado del día con arroz, frijoles y acompañamientos.", "6500", "🐟", "#588c9a"),
            ("Olla de carne", "Sopa casera de res con verduras de temporada.", "6200", "🍲", "#a85239"),
            ("Chifrijo tico", "Arroz, frijoles, chicharrón, pico de gallo y aguacate.", "4800", "🥑", "#6f8d3c"),
        ),
    },
    {
        "category": "Bocadillos",
        "products": (
            ("Empanada arreglada", "Empanada de maíz rellena de frijoles y queso.", "1800", "🥟", "#cb7d3b"),
            ("Patacones con frijol", "Patacones crujientes con frijoles molidos y pico de gallo.", "2500", "🍌", "#b58b3e"),
        ),
    },
    {
        "category": "Bebidas",
        "products": (
            ("Agua dulce con leche", "Bebida caliente tradicional de tapa de dulce.", "1500", "☕", "#986143"),
            ("Fresco natural de cas", "Fresco frío preparado con cas costarricense.", "1800", "🥤", "#8d9f4b"),
            ("Café chorreado", "Café de Costa Rica preparado al estilo tradicional.", "1400", "☕", "#704b37"),
            ("Horchata casera", "Bebida fría de arroz, canela y leche.", "1700", "🥛", "#bd9b71"),
        ),
    },
    {
        "category": "Postres",
        "products": (
            ("Tres leches", "Queque bañado en tres leches y cubierto con crema.", "2600", "🍰", "#d28f73"),
            ("Arroz con leche", "Arroz con leche, canela y un toque de vainilla.", "1900", "🍚", "#c5a36d"),
            ("Churchill puntarenense", "Granizado con sirope, leche en polvo y helado.", "3500", "🍧", "#548eaa"),
        ),
    },
)

STAFF = (
    {
        "username": "demo_mesera",
        "first_name": "Ana María",
        "last_name": "Vargas",
        "email": "ana.vargas@example.test",
        "role": "Demo Mesero",
        "permissions": ("view_floorplan", "manage_orders"),
    },
    {
        "username": "demo_cocina",
        "first_name": "Carlos",
        "last_name": "Jiménez",
        "email": "carlos.jimenez@example.test",
        "role": "Demo Cocina",
        "permissions": ("manage_kitchen",),
    },
    {
        "username": "demo_caja",
        "first_name": "Sofía",
        "last_name": "Alvarado",
        "email": "sofia.alvarado@example.test",
        "role": "Demo Caja",
        "permissions": ("manage_payments",),
    },
)


def _image_svg(name, emoji, accent):
    safe_name = html.escape(name)
    safe_emoji = html.escape(emoji)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="{accent}"/>
    <stop offset="1" stop-color="#273b30"/>
  </linearGradient>
  <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
    <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#14221a" flood-opacity=".35"/>
  </filter>
</defs>
<rect width="640" height="480" rx="36" fill="url(#bg)"/>
<circle cx="320" cy="210" r="132" fill="#fff8e9" filter="url(#shadow)"/>
<circle cx="320" cy="210" r="110" fill="#f3e8d2"/>
<text x="320" y="250" text-anchor="middle" font-size="118">{safe_emoji}</text>
<text x="320" y="395" text-anchor="middle" fill="#fffaf0" font-family="Arial,sans-serif"
      font-size="26" font-weight="700">{safe_name}</text>
<text x="320" y="435" text-anchor="middle" fill="#e7d8bd" font-family="Arial,sans-serif"
      font-size="15" letter-spacing="4">SABOR TICO</text>
</svg>"""


class Command(BaseCommand):
    help = "Agrega un menú de demostración costarricense y personal ficticio. No cambia datos existentes."

    def add_arguments(self, parser):
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Guarda los datos de demostración. Sin esta opción solo muestra un resumen.",
        )
        parser.add_argument(
            "--products-only",
            action="store_true",
            help="Agrega productos sin crear cuentas de personal demo.",
        )
        parser.add_argument(
            "--include-sales",
            action="store_true",
            help="Agrega ventas ficticias aisladas para los análisis; no crea pedidos ni pagos.",
        )

    def handle(self, *args, **options):
        if not options["apply"]:
            self.stdout.write(self.style.WARNING("Vista previa; no se modificó la base de datos."))
            staff_count = 0 if options["products_only"] else len(STAFF)
            sales_count = 144 if options["include_sales"] else 0
            self.stdout.write(
                f"Se agregarían hasta {sum(len(group['products']) for group in MENU)} productos, "
                f"{staff_count} cuentas activas y {sales_count} ventas demo aisladas."
            )
            self.stdout.write("Para aplicar: python manage.py seed_cr_demo --apply")
            return

        User = get_user_model()
        role_permissions = {} if options["products_only"] else self._get_role_permissions()
        created_products = []
        created_categories = 0
        created_users = []
        created_sales = 0

        with transaction.atomic():
            groups = {}
            if not options["products_only"]:
                for member in STAFF:
                    group, created = Group.objects.get_or_create(name=member["role"])
                    expected = role_permissions[member["role"]]
                    if created:
                        group.permissions.set(expected)
                    elif set(group.permissions.values_list("pk", flat=True)) != {
                        permission.pk for permission in expected
                    }:
                        raise CommandError(
                            f"El rol '{member['role']}' ya existe con permisos distintos; no se modificó la base de datos."
                        )
                    groups[member["role"]] = group

            for section in MENU:
                category, category_created = MenuCategory.objects.get_or_create(name=section["category"])
                created_categories += int(category_created)
                for name, description, price, emoji, accent in section["products"]:
                    product, created = MenuProduct.objects.get_or_create(
                        category=category,
                        name=name,
                        defaults={
                            "description": description,
                            "price": Decimal(price),
                            "emoji": emoji,
                        },
                    )
                    if created:
                        product.image.save(
                            f"{slugify(name)}.svg",
                            ContentFile(_image_svg(name, emoji, accent).encode("utf-8")),
                            save=True,
                        )
                        created_products.append(product.name)

            if not options["products_only"]:
                for member in STAFF:
                    if User.objects.filter(username=member["username"]).exists():
                        continue
                    password = secrets.token_urlsafe(18)
                    user = User.objects.create_user(
                        username=member["username"],
                        email=member["email"],
                        first_name=member["first_name"],
                        last_name=member["last_name"],
                        password=password,
                        is_active=True,
                        is_staff=True,
                    )
                    user.groups.add(groups[member["role"]])
                    created_users.append((member["username"], member["role"], password))

            if options["include_sales"]:
                products_by_name = {
                    (product.category.name, product.name): product
                    for product in MenuProduct.objects.filter(
                        name__in=[
                            product[0]
                            for section in MENU
                            for product in section["products"]
                        ],
                    ).select_related("category")
                }
                demo_products = [
                    products_by_name[(section["category"], product[0])]
                    for section in MENU
                    for product in section["products"]
                    if (section["category"], product[0]) in products_by_name
                ]
                first_day = timezone.localdate() - timedelta(days=364)
                for index in range(144):
                    product = demo_products[index % len(demo_products)]
                    sale_date = first_day + timedelta(days=index * 364 // 143)
                    seed_key = f"cr-demo-sales-v1:{index:03d}"
                    _, created = DemoSale.objects.get_or_create(
                        seed_key=seed_key,
                        defaults={
                            "transaction_key": seed_key,
                            "product": product,
                            "product_name": product.name,
                            "category_name": product.category.name,
                            "quantity": index % 5 + 1,
                            "unit_price": product.price,
                            "created_at": timezone.make_aware(
                                datetime.combine(sale_date, time(hour=11 + index % 8)),
                            ),
                        },
                    )
                    created_sales += int(created)

        self.stdout.write(self.style.SUCCESS(
            f"Listo: {created_categories} categorías, {len(created_products)} productos y "
            f"{len(created_users)} cuentas nuevas y {created_sales} ventas demo."
        ))
        if created_products:
            self.stdout.write("Cada producto nuevo incluye una imagen SVG original guardada localmente.")
        if created_users:
            self.stdout.write(self.style.WARNING(
                "Guarda estas contraseñas iniciales ahora; no se mostrarán de nuevo:"
            ))
            for username, role, password in created_users:
                self.stdout.write(f"  {username} ({role}): {password}")
        elif not options["products_only"]:
            self.stdout.write("Las cuentas demo ya existían; no se cambiaron sus contraseñas ni sus datos.")
        if created_sales:
            self.stdout.write(
                "Las ventas ficticias quedan separadas: no crean pedidos, pagos ni movimientos de inventario."
            )

    def _get_role_permissions(self):
        role_codes = {
            member["role"]: set(member["permissions"])
            for member in STAFF
        }
        expanded_codes = {
            role: codes.union(
                implied
                for code in codes
                for implied in CAPABILITY_IMPLICATIONS.get(code, ())
            )
            for role, codes in role_codes.items()
        }
        available = {
            (permission.content_type.app_label, permission.codename): permission
            for permission in Permission.objects.filter(
                content_type__app_label="restaurants",
                codename__in={code for codes in expanded_codes.values() for code in codes},
            ).select_related("content_type")
        }
        result = {}
        for role, codes in expanded_codes.items():
            missing = codes - {
                codename
                for app_label, codename in available
                if app_label == "restaurants"
            }
            if missing:
                raise CommandError(
                    "Faltan permisos del sistema; aplica las migraciones antes de cargar el menú demo: "
                    + ", ".join(sorted(missing))
                )
            result[role] = {
                permission
                for (app_label, codename), permission in available.items()
                if app_label == "restaurants" and codename in codes
            }
        return result
