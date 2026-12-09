CAPABILITY_GROUPS = (
    {
        "key": "dashboard",
        "label": "Resumen",
        "permissions": (
            ("view_dashboard", "Ver el resumen del negocio"),
        ),
    },
    {
        "key": "floorplan",
        "label": "Pisos y mesas",
        "permissions": (
            ("view_floorplan", "Ver pisos, mesas, sillas y áreas"),
            ("manage_floorplan", "Crear y modificar pisos, mesas, sillas y áreas"),
        ),
    },
    {
        "key": "menu",
        "label": "Menú",
        "permissions": (
            ("view_menu", "Ver el menú"),
            ("manage_menu", "Administrar categorías y productos"),
        ),
    },
    {
        "key": "orders",
        "label": "Pedidos",
        "permissions": (
            ("view_orders", "Ver pedidos"),
            ("manage_orders", "Administrar pedidos"),
            ("deliver_orders", "Confirmar la entrega de productos asignados al mesero"),
        ),
    },
    {
        "key": "kitchen",
        "label": "Cocina",
        "permissions": (
            ("view_kitchen", "Ver la comanda de cocina"),
            ("manage_kitchen", "Actualizar el estado de productos de cocina"),
        ),
    },
    {
        "key": "payments",
        "label": "Caja y pagos",
        "permissions": (
            ("view_payments", "Ver caja y pagos"),
            ("manage_payments", "Administrar cobros y pagos"),
        ),
    },
    {
        "key": "inventory",
        "label": "Inventario",
        "permissions": (
            ("view_inventory", "Ver inventario e ingredientes"),
            ("manage_inventory", "Administrar inventario e ingredientes"),
        ),
    },
    {
        "key": "staff",
        "label": "Personal",
        "permissions": (
            ("view_staff", "Ver el personal"),
            ("manage_staff", "Administrar usuarios y roles"),
        ),
    },
    {
        "key": "branches",
        "label": "Sucursales",
        "permissions": (
            ("view_branches", "Ver sucursales y áreas del restaurante"),
            ("manage_branches", "Administrar sucursales y áreas"),
        ),
    },
    {
        "key": "reservations",
        "label": "Reservaciones",
        "permissions": (
            ("view_reservations", "Ver reservaciones"),
            ("manage_reservations", "Administrar reservaciones"),
        ),
    },
    {
        "key": "customers",
        "label": "Clientes",
        "permissions": (
            ("view_customers", "Ver clientes"),
            ("manage_customers", "Administrar clientes"),
        ),
    },
    {
        "key": "purchasing",
        "label": "Compras y proveedores",
        "permissions": (
            ("view_purchasing", "Ver compras y proveedores"),
            ("manage_purchasing", "Administrar compras y proveedores"),
        ),
    },
    {
        "key": "expenses",
        "label": "Gastos y costos",
        "permissions": (
            ("view_expenses", "Ver gastos y costos del negocio"),
            ("manage_expenses", "Registrar y administrar gastos y costos"),
        ),
    },
    {
        "key": "business",
        "label": "Negocio y ajustes",
        "permissions": (
            ("view_business", "Ver datos y ajustes del negocio"),
            ("manage_business", "Modificar datos y ajustes del negocio"),
        ),
    },
    {
        "key": "reports",
        "label": "Reportes",
        "permissions": (
            ("view_reports", "Ver reportes"),
        ),
    },
)

CAPABILITY_CODENAMES = tuple(
    codename
    for group in CAPABILITY_GROUPS
    for codename, _label in group["permissions"]
)

CAPABILITY_IMPLICATIONS = {
    "manage_floorplan": ("view_floorplan",),
    "manage_menu": ("view_menu",),
    "deliver_orders": ("view_orders",),
    "manage_orders": ("view_orders", "deliver_orders"),
    "manage_kitchen": ("view_kitchen",),
    "manage_payments": ("view_payments",),
    "manage_inventory": ("view_inventory",),
    "manage_staff": ("view_staff",),
    "manage_branches": ("view_branches",),
    "manage_reservations": ("view_reservations",),
    "manage_customers": ("view_customers",),
    "manage_purchasing": ("view_purchasing",),
    "manage_expenses": ("view_expenses",),
    "manage_business": ("view_business",),
}
