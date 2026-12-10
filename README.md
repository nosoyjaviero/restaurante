# Mesa

Base de una aplicación de gestión para restaurantes:

- `backend/`: API Django/REST, organizada por dominios del negocio.
- `frontend/`: aplicación React + TypeScript + Vite, preparada como PWA instalable.
- El perfil, plano, catálogo, pedidos y pagos manuales se guardan en la base SQLite del restaurante. La sincronización entre equipos conectados usa consultas periódicas a la API.

## Empezar

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

### Instalar como aplicación

La PWA funciona en navegadores compatibles de escritorio y móvil. En desarrollo se puede
usar `localhost`; para instalarla desde otros dispositivos de la red, el sitio debe
publicarse con HTTPS. El modo sin conexión conserva la interfaz estática, pero no envía
pedidos ni sincroniza cambios mientras no haya conexión.

### Instalar en cualquier PC (Windows, macOS y Linux)

Los instaladores listos para usar se generan automáticamente en **GitHub Releases** al publicar una etiqueta de versión (por ejemplo `v1.0.0`):

- **Windows (sin código fuente ni dependencias previas)**:
  - `Mesa-Setup-<version>.exe` — Asistente de instalación clásico (accesos directos en escritorio y menú inicio, desinstalador, inicio automático opcional y regla de firewall opcional para red Wi‑Fi privada).
  - `Mesa-Portable-<version>.exe` — Ejecutable portable de un solo archivo sin instalación.
- **Autoejecutable de requisitos + código fuente (instala Python, Node.js, Git, dependencias y arranca Mesa automáticamente)**:
  - **Windows**: `Instalar-Mesa-Entorno-<version>.exe` (funciona solo en cualquier PC vacía clonando desde GitHub o usando la carpeta local) o doble clic en `Instalar-Mesa.bat` dentro del repositorio.
  - **macOS / Linux**: `./packaging/bootstrap/instalar_y_ejecutar.sh` (o doble clic en `Instalar-Mesa.command` en macOS).
- **macOS**:
  - `Mesa-macOS-<arch>-<version>.dmg` (o `.zip`) — Abre el archivo y arrastra `Mesa.app` a `Aplicaciones`.
- **Linux**:
  - `mesa_<version>_<arch>.deb` — Para Debian, Ubuntu y Linux Mint (`sudo apt install ./mesa_*.deb`).
  - `Mesa-linux-<arch>-<version>.tar.gz` — Paquete universal para cualquier distribución; descomprime y ejecuta `./install.sh` (sin root instala en `~/.local`, con `sudo` instala en `/opt/mesa`).

Al abrir Mesa, funciona en segundo plano desde el ícono en la bandeja del sistema (sin ventana de consola negra) y abre automáticamente el panel en el navegador predeterminado. La cuenta propietaria también puede apagar el autoejecutable con el botón **Apagar Mesa** del panel; la acción pide confirmación y cierra el panel y el acceso Wi‑Fi. Desde el ícono de la bandeja puedes abrir el panel, el menú QR, la app de mesera, copiar el enlace Wi‑Fi, abrir la carpeta de datos o salir de Mesa. Si vuelves a abrir Mesa cuando ya está activa, abrirá la pestaña del navegador sin duplicar procesos.

Los datos del restaurante (base SQLite, imágenes del menú, comprobantes, puerto guardado, registros de diagnóstico y clave local) se conservan fuera de la carpeta del programa, por lo que actualizar o desinstalar no borra tu información:

- Windows: `%LOCALAPPDATA%\Mesa`
- macOS: `~/Library/Application Support/Mesa`
- Linux: `~/.local/share/Mesa`

Windows puede mostrar una advertencia de SmartScreen o macOS de Gatekeeper porque los binarios comunitarios no están firmados comercialmente.

Al iniciar, Mesa detecta una IP privada activa y habilita los QR automáticamente en esa interfaz
y en `127.0.0.1`; no se enlaza a todas las interfaces. Mesa genera y conserva un certificado HTTPS
local para que los teléfonos puedan usar la cámara al escanear QR. Los teléfonos deben estar
conectados a la misma Wi‑Fi. La primera vez, el sistema muestra el aviso de certificado no confiable
hasta instalar y confiar en la autoridad certificadora local de Mesa en cada dispositivo. Después
de actualizar Mesa, reiníciala para que genere la CA y el nuevo certificado:

- Windows: `%LOCALAPPDATA%\Mesa\tls\ca-certificate.cer`. Ábrelo, selecciona **Instalar certificado**,
  elige **Usuario actual** y almacénalo en **Entidades de certificación raíz de confianza**.
- Android: transfiere ese archivo al teléfono y, en Seguridad, usa **Instalar certificado** >
  **Certificado de CA**. El nombre exacto de los menús puede variar según el fabricante.
- iPhone/iPad: transfiere e instala el perfil del certificado; luego ve a **Ajustes > General >
  Información > Ajustes de confianza de los certificados** y habilita la confianza total para Mesa.

La ruta del archivo es `~/Library/Application Support/Mesa/tls/ca-certificate.cer` en macOS y
`~/.local/share/Mesa/tls/ca-certificate.cer` en Linux. Reinicia el navegador después de confiar en
la CA. Transfiere únicamente `ca-certificate.cer`: **nunca compartas `ca-private-key.pem` ni
`private-key.pem`**. La CA local permite validar HTTPS en la red privada; confíala solo en tus
dispositivos y no la instales en equipos públicos. El panel de administración solo
se permite desde la computadora anfitriona; por la Wi‑Fi se expone el menú QR y la app de mesera
en `/waiter`. Esa app permite consultar pisos, buscar productos y crear pedidos con una cuenta
que tenga permisos de pedidos. Caja, usuarios y ajustes del negocio siguen restringidos a la
computadora anfitriona. Si Windows pregunta por el firewall, permite acceso solo en redes privadas
de confianza. La contraseña inicial se configura desde el navegador de esa computadora.

El puerto LAN se conserva entre inicios. Tras actualizar desde una versión que cambiaba el puerto,
genera de nuevo los QR impresos una sola vez; los anteriores apuntan al puerto que usaba esa versión.

Para instalar la PWA en otros dispositivos, publica Mesa detrás de HTTPS con un dominio y un
certificado público confiable. No expongas directamente el panel a Internet.

El catálogo, los pedidos y los cobros se comparten entre los equipos conectados a la instancia.

### Compilar instaladores desde el código fuente

Con Python 3.10+ y Node.js 20+ instalados:

- **Windows** (opcional [Inno Setup 6](https://jrsoftware.org/isinfo.php) para generar `Mesa-Setup`):
  ```powershell
  .\packaging\build_windows.ps1
  ```
- **macOS**:
  ```bash
  ./packaging/build_macos.sh
  ```
- **Linux**:
  ```bash
  ./packaging/build_linux.sh
  ```

### Publicar una nueva versión (GitHub Releases)

```bash
# Actualiza el número en VERSION y crea la etiqueta
git tag v1.0.0
git push origin v1.0.0
```

GitHub Actions ejecutará las pruebas y compilará automáticamente los instaladores de Windows, macOS y Linux adjuntándolos al Release.

### Backend

```powershell
cd backend
Copy-Item .env.example .env
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```

La comprobación inicial de la API está disponible en `http://127.0.0.1:8000/api/health/`.
Antes de publicar, reemplaza `DJANGO_SECRET_KEY` y desactiva `DJANGO_DEBUG`.
Con `DJANGO_DEBUG=true`, el backend confía en `localhost:5173` y `127.0.0.1:5173` para el
frontend Vite local; en producción define los orígenes CSRF de confianza explícitamente.

Para cargar productos ficticios costarricenses con imágenes, empleados demo y 144 ventas
históricas aisladas de pedidos, pagos e inventario, ejecuta desde `backend`:

```powershell
python manage.py seed_cr_demo --apply --include-sales
```

Las contraseñas de las cuentas demo se muestran una sola vez. Para cargar productos y ventas
sin crear cuentas, agrega `--products-only`. Las ventas demo se muestran en Análisis solo al activar
«Incluir ventas ficticias de evaluación».
El menú público oculta productos desactivados y el plano nuevo incluye cuatro sillas de bar con QR.
La paleta de negocio ofrece diez colores semánticos por modo, con vista previa en vivo.

## Flujos diseñados

- El menú persistente incluye ocho productos iniciales. El negocio puede crear categorías,
  agregar, editar, desactivar o eliminar productos, cargar imágenes PNG/JPEG/GIF/WEBP de hasta
  5 MB y programar descuentos porcentuales o fijos con fechas, horarios y repetición diaria o
  semanal. Cada producto puede tener un límite opcional de unidades por día. Mesa reserva las
  unidades al registrar el pedido, las devuelve si se anula o rechaza y reinicia el cupo con la
  fecha local de Costa Rica. Al agotarse, el menú lo marca «Agotado hoy» y el servidor impide
  agregarlo a nuevos pedidos. El precio aplicado se guarda en cada pedido para conservar el historial.
- La tienda de delivery está separada del menú QR en `/tienda`; el portal de repartidores está en
  `/repartidor` y la administración en Delivery. Los pedidos calculan la tarifa por ruta con
  OpenRouteService, reservan el cupo diario y se pagan al recibir en efectivo o SINPE, con
  confirmación manual. Para habilitarla se requiere configurar en el servidor
  `OPENROUTESERVICE_API_KEY`, la ubicación y las tarifas desde el panel. No publiques esa clave.
  Los repartidores requieren backend público con HTTPS; la configuración actual del proyecto usa
  SQLite local, por lo que todavía necesita preparación de base de datos y alojamiento antes de
  operar públicamente.
- Desde el menú móvil o el punto de venta de la computadora se puede ordenar por piso, mesa,
  comensal y silla. El carrito móvil muestra sus productos aunque la sesión todavía no esté abierta;
  para enviar el pedido se necesita escanear el QR válido de la mesa. Todos los pedidos se registran
  en el panel administrativo para confirmar su entrega. El cobro de mostrador permite buscar
  productos y registrar efectivo, SINPE Móvil o tarjeta junto con el pedido en una operación
  atómica. Los agotados se muestran como no disponibles y el servidor rechaza pedidos que intenten
  agregarlos.
- IVA y servicio se pueden configurar por separado en Datos del negocio. Se calculan sobre el
  subtotal, se muestran antes de confirmar, aplican a mesas y mostrador, y las tasas vigentes se
  guardan en cada pedido nuevo; los pedidos anteriores conservan sus totales. Una sesión se cierra
  automáticamente cuando todos sus pedidos quedan pagados y solo después de confirmar el pago.
- La app responsive de mesera está en `/waiter`; usa cuentas individuales con permisos de pedidos.
  En el ejecutable, la app y las APIs indispensables para pedidos se sirven por HTTPS en la Wi‑Fi
  privada. Acepta la advertencia del certificado local la primera vez en cada teléfono; no debe
  usarse en redes públicas o compartidas.
- El panel de pedidos permite buscar por mesa, comensal, producto o folio, y confirmar la entrega
  de artículos asignados al equipo de servicio. El mesero también puede marcar como listo un
  producto de cocina sin escanear el QR; queda guardado quién lo indicó y cuándo. Los pedidos y
  estados se actualizan cada tres segundos.
- Al tocar una mesa o silla del plano se abre un modal con los pedidos: la mesa reúne a sus
  comensales y cada silla muestra solo los pedidos de esa persona. Los pedidos enviados desde QR
  esperan aprobación del mesero; cada pedido pendiente puede aprobarse o rechazarse con un motivo,
  y solo los aprobados aparecen en la comanda de cocina. En modo editable, tocar una mesa o silla
  abre su modal y arrastrarla conserva la configuración del plano. El menú QR permite
  avisar al personal con el alias del cliente; la llamada aparece junto a la silla exacta y en la
  lista del canvas hasta que el personal la marque atendida. El plano permite mover, quitar y volver
  a agregar la entrada por piso; el botón de ampliar lleva a pantalla grande únicamente
  `floor-canvas-wrap`.
- Cocina incluye una pestaña de QR de prueba con códigos firmados de los productos aprobados:
  muestra los códigos de iniciar y listo y cuál corresponde al estado actual. El escaneo sigue
  validando el estado y la aprobación del pedido.
- El panel de cobro muestra cuentas por mesa y permite registrar pagos totales o parciales para
  un comensal o para toda la mesa. Efectivo guarda recibido y cambio; SINPE guarda referencia y
  teléfono del pagador; tarjeta guarda referencia del datáfono, marca y opcionalmente los últimos
  cuatro dígitos. Al tocar «Cobrar» desde una mesa o pedido se abre una caja modal con teclado
  táctil, resumen de cuenta y cálculo inmediato del vuelto en efectivo. Desde el menú QR, cada
  persona puede pedir que le cobren su consumo o solicitar
  el pago de todo el saldo de la mesa por efectivo, datáfono o SINPE. La solicitud queda pendiente
  hasta que caja confirme el efectivo, procese la tarjeta en el datáfono o verifique manualmente
  el SINPE. Las capturas SINPE (PNG/JPEG/WEBP, máximo 5 MB) se normalizan y guardan en una carpeta
  privada local, separada de las imágenes públicas del menú; solo personal con permiso de caja
  puede consultarlas. El comprobante por sí solo no confirma el pago.
- Cada mesa y silla del bar puede tener un QR de acceso no predecible. En la primera visita se
  inicia una sesión de mesa; solo personal autorizado puede cerrarla o abrir una nueva. Al cerrar,
  los pedidos dejan de aparecer en las vistas activas del panel y del cliente, y los teléfonos
  conectados no pueden enviar otros hasta la reapertura. Los pedidos y comprobantes se conservan
  para consulta histórica; no se borran al cerrar una sesión. El mismo navegador no puede abrir
  otra mesa mientras su sesión siga activa; si se cierra, el cliente ve el mensaje final y puede
  descargar el comprobante final cuando el pago quedó confirmado.
  Las sillas del bar permiten desactivar su QR individualmente. El menú público de la mesa no ofrece
  un botón de regreso al panel y bloquea el retroceso del navegador hacia la administración.
- La navegación lateral agrupa el trabajo diario, caja y finanzas, catálogo, reportes y configuración;
  la topbar también ofrece las áreas permitidas con iconos y descripciones. Ambas respetan los permisos
  de la cuenta y la topbar cambia a vidrio oscuro en el tema oscuro.
- Los datos del negocio y la contraseña de dashboard se guardan localmente en SQLite; el acceso
  al panel requiere contraseña, sesión protegida contra CSRF y bloqueo temporal por intentos.
- El administrador puede crear, editar y desactivar cuentas del equipo, asignarles roles y
  personalizar permisos por área (pisos, menú, pedidos, caja, gastos, inventario,
  personal, sucursales, reservaciones, clientes, compras, ajustes y reportes). Los usuarios entran con su
  propio nombre de usuario y contraseña; no pueden conceder permisos que ellos mismos no tienen.
- El plano permite agregar pisos, cambiar el tamaño de mesas y bar, acomodar sillas de mesa,
  agregar sillas libres o parejas que se mueven juntas, y mover o quitar el bar y la entrada por
  piso. Se guarda automáticamente en SQLite y queda disponible para los equipos conectados a la misma
  instancia del restaurante. La migración solo reubica el bar si conserva la posición inicial que
  se superponía con la primera mesa; las distribuciones personalizadas se conservan. Si otro equipo
  guarda primero, se muestra un conflicto y se evita sobrescribir silenciosamente su distribución.
- La pantalla completa se activa desde el botón de ampliar del dashboard; se sale con Escape o
  con el mismo botón.
- El modo oscuro/claro se puede alternar y queda guardado en el navegador.
- En el plano puedes agregar o quitar sillas individualmente; el mínimo por mesa es una silla.
- El módulo de gastos incluye categorías iniciales editables desde el panel, registro de fecha,
  proveedor, referencia y método de pago, búsqueda, filtros por periodo y resumen por categoría.
  Es un registro operativo; no sustituye un sistema contable, nómina o inventario.
- Análisis de productos registra el tiempo que cada dispositivo identificado pasa en la ficha
  de un producto, relaciona esa consulta con pedidos totalmente pagados y muestra la conversión
  por usuario. El menú público muestra reseñas; después del cierre de sesión, cada dispositivo
  puede calificar con estrellas y comentar solo los productos de sus compras pagadas.

El registro de pagos no procesa tarjetas ni se conecta con una terminal o proveedor de pagos.
Los QR locales se habilitan automáticamente al iniciar en una Wi‑Fi privada. El acceso está
protegido por HTTPS, un token QR y una sesión de mesa; utiliza únicamente redes privadas de
confianza.

Los permisos ya incluyen áreas para módulos todavía no implementados (por ejemplo, inventario,
compras y reservaciones); la pantalla de gestión de usuarios configura esos accesos, pero no
sustituye la creación de sus modelos, pantallas y APIs.

## Estructura

```text
backend/
  config/                 # Configuración, URL raíz y ASGI/WSGI
  apps/
    common/               # Infraestructura compartida (health check)
    restaurants/          # Restaurante, sucursales y configuración
    floorplan/            # Salones, mesas y distribución de sillas
    menu/                 # Categorías y productos
    orders/               # Órdenes y estados de preparación
    expenses/             # Registro de gastos y costos
frontend/
  src/
    app/                  # Aplicación y navegación
    components/           # Componentes compartidos
    features/             # Pantallas por capacidad del producto
    styles/               # Tokens y estilos globales
```

Cada dominio Django es una app independiente. Las futuras entidades pueden vincularse
al restaurante y sucursal, mientras que React consume la API mediante servicios tipados
por funcionalidad. Los QR identifican el destino con un token público no predecible, y cada
sesión de mesa mantiene separado el historial de pedidos de las sesiones anteriores.
