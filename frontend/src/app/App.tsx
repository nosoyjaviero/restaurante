import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Boxes,
  ChevronDown,
  ChefHat,
  CircleHelp,
  History,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Maximize2,
  Minimize2,
  Menu as MenuIcon,
  Moon,
  Power,
  ReceiptText,
  Settings,
  Sun,
  ShoppingBag,
  Store,
  Table2,
  Truck,
  BarChart3,
  Eye,
  Users,
} from "lucide-react";
import Dashboard from "../features/Dashboard";
import FloorPlan from "../features/FloorPlan";
import Orders from "../features/Orders";
import CustomerMenu from "../features/CustomerMenu";
import MenuManagement from "../features/MenuManagement";
import InstallAppButton from "./InstallAppButton";
import BrandLogo from "./BrandLogo";
import type { CartLine, FeeSettings, FloorOrderCount, GuestOrder, GuestPaymentReceipt, GuestPaymentRequestStatus, InventoryIngredient, MenuCategory, MenuProduct, OrderItemStatus, OrderTarget, PaymentRequestMethod, PaymentRequestRecord, PaymentRequestScope, RestaurantFloor, WaiterCallInfo } from "../features/models";
import DashboardAccess from "../features/DashboardAccess";
import BusinessSettings from "../features/BusinessSettings";
import StaffManagement from "../features/StaffManagement";
import PaymentDashboard from "../features/PaymentDashboard";
import CounterCheckout from "../features/CounterCheckout";
import TablePaymentModal from "../features/TablePaymentModal";
import ExpensesDashboard from "../features/ExpensesDashboard";
import KitchenDashboard from "../features/KitchenDashboard";
import ReceiptsArchive from "../features/ReceiptsArchive";
import OrderHistory from "../features/OrderHistory";
import InventoryDashboard from "../features/InventoryDashboard";
import { validateInventoryIngredients } from "../features/inventoryAlerts";
import SuppliersDashboard from "../features/SuppliersDashboard";
import NotificationsBell from "../features/NotificationsBell";
import AnalyticsDashboard from "../features/AnalyticsDashboard";
import { CurrencyProvider, useCurrency } from "./currency";
import { DashboardRequestError, dashboardRequest, dashboardUpload, fetchAuthStatus, type DashboardAuthStatus } from "./api";
import { applyThemePalette, DEFAULT_THEME_PALETTE, normalizeThemePalette, type ThemePalette } from "./themePalette";

const DeliveryStore = lazy(() => import("../features/DeliveryStore"));
const DeliveryRider = lazy(() => import("../features/DeliveryRider"));
const DeliveryDashboard = lazy(() => import("../features/DeliveryDashboard"));

export type Section = "inicio" | "salon" | "pedidos" | "pos" | "delivery" | "historial" | "cocina" | "menu" | "inventario" | "proveedores" | "qr" | "cobros" | "facturas" | "gastos" | "costos" | "negocio" | "usuarios" | "analisis-productos" | "analisis-ingresos" | "cliente";

type GuestSessionStatus = "loading" | "not_started" | "requesting" | "awaiting_approval" | "rejected" | "open" | "closed" | "unavailable";
type GuestTableSession = {
  id: string;
  floorId: string;
  floorName: string;
  tableId: number;
  tableName: string;
  seatIndex: number | null;
  status: "open" | "closed";
  approvalStatus: "pending" | "approved" | "rejected";
  customerName: string;
};
type GuestSessionResponse = {
  status: "not_started" | "open" | "closed";
  session: GuestTableSession | null;
  acceptingGuests?: boolean;
  closedForClient?: boolean;
  finalReceipt?: GuestPaymentReceipt | null;
  receipts?: GuestPaymentReceipt[];
  requireOrderApproval: boolean;
};

function getGuestClientId(): string {
  try {
    const stored = window.localStorage.getItem("mesa-guest-client-id");
    if (stored && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stored)) {
      return stored;
    }
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const clientId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    window.localStorage.setItem("mesa-guest-client-id", clientId);
    return clientId;
  } catch {
    return "";
  }
}

const navigation = [
  { id: "pos", label: "POS", description: "Ventas de mostrador", icon: Store, group: "TRABAJO DIARIO", permission: "view_payments" },
  { id: "inicio", label: "Resumen", description: "Ventas y actividad", icon: LayoutDashboard, group: "TRABAJO DIARIO", permission: "view_dashboard" },
  { id: "salon", label: "Plano del salón", description: "Mesas y distribución", icon: Table2, group: "TRABAJO DIARIO", permission: "view_floorplan" },
  { id: "pedidos", label: "Pedidos", description: "Órdenes y entregas", icon: ShoppingBag, badge: "4", group: "TRABAJO DIARIO", permission: "view_orders" },
  { id: "delivery", label: "Delivery", description: "Repartidores y pedidos web", icon: Truck, group: "TRABAJO DIARIO", permission: "manage_orders" },
  { id: "cocina", label: "Cocina", description: "Comandas y preparación", icon: ChefHat, group: "TRABAJO DIARIO", permission: "view_kitchen" },
  { id: "historial", label: "Historial de pedidos", description: "Buscar, editar y anular", icon: History, group: "TRABAJO DIARIO", permission: "view_orders" },
  { id: "facturas", label: "Comprobantes", description: "Ventas guardadas", icon: ReceiptText, group: "CAJA Y FINANZAS", permission: "view_payments" },
  { id: "gastos", label: "Gastos", description: "Pagos del negocio", icon: ReceiptText, group: "CAJA Y FINANZAS", permission: "view_expenses" },
  { id: "costos", label: "Costos", description: "Producción y operación", icon: ReceiptText, group: "CAJA Y FINANZAS", permission: "view_expenses" },
  { id: "menu", label: "Menú", description: "Productos y categorías", icon: MenuIcon, group: "CATÁLOGO", permission: "view_menu" },
  { id: "inventario", label: "Insumos", description: "Inventario, compras y recetas", icon: Boxes, group: "CATÁLOGO", permission: "view_inventory" },
  { id: "proveedores", label: "Proveedores", description: "Contactos para compras", icon: Truck, group: "CATÁLOGO", permission: "view_purchasing" },
  { id: "analisis-productos", label: "Análisis de productos", description: "Más vendidos y observados", icon: Eye, group: "REPORTES", permission: "view_dashboard" },
  { id: "analisis-ingresos", label: "Análisis de ingresos", description: "Ingresos por período", icon: BarChart3, group: "REPORTES", permission: "view_dashboard" },
  { id: "negocio", label: "Datos del negocio", description: "Perfil y preferencias", icon: Settings, group: "CONFIGURACIÓN", permission: "view_business" },
  { id: "usuarios", label: "Gestión de usuarios", description: "Personal y permisos", icon: Users, group: "CONFIGURACIÓN", permission: "view_staff" },
] as const;

const titles: Record<Section, string> = {
  inicio: "Resumen",
  salon: "Plano del salón",
  pedidos: "Pedidos",
  pos: "POS",
  delivery: "Delivery",
  historial: "Historial de pedidos",
  cocina: "Comanda de cocina",
  cobros: "Panel de cobro",
  facturas: "Comprobantes guardados",
  gastos: "Gastos",
  costos: "Costos",
  menu: "Menú",
  "analisis-productos": "Análisis de productos",
  "analisis-ingresos": "Análisis de ingresos",
  inventario: "Insumos",
  proveedores: "Proveedores",
  qr: "Plano del salón",
  negocio: "Datos del negocio",
  usuarios: "Gestión de usuarios",
  cliente: "Vista del cliente",
};

function AppContent() {
  const { setSettings: setCurrencySettings } = useCurrency();
  const [section, setSection] = useState<Section>("inicio");
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");
  const [shutdownError, setShutdownError] = useState("");
  const [shutdownPending, setShutdownPending] = useState(false);
  const [shutdownComplete, setShutdownComplete] = useState(false);
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [products, setProducts] = useState<MenuProduct[]>([]);
  const [catalogReady, setCatalogReady] = useState(false);
  const [inventoryIngredients, setInventoryIngredients] = useState<InventoryIngredient[]>([]);
  const [inventoryReady, setInventoryReady] = useState(false);
  const [inventorySyncError, setInventorySyncError] = useState("");
  const [pricing, setPricing] = useState<FeeSettings>({
    taxEnabled: false,
    taxRate: 13,
    serviceChargeEnabled: false,
    serviceChargeRate: 10,
  });
  const [orders, setOrders] = useState<GuestOrder[]>([]);
  const [floorOrderCounts, setFloorOrderCounts] = useState<FloorOrderCount[]>([]);
  const [restaurantFloors, setRestaurantFloors] = useState<RestaurantFloor[]>([]);
  const [notificationOrdersReady, setNotificationOrdersReady] = useState(false);
  const [notificationFloorsReady, setNotificationFloorsReady] = useState(false);
  const [notificationSyncError, setNotificationSyncError] = useState("");
  const [notificationFloorError, setNotificationFloorError] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [ordersError, setOrdersError] = useState("");
  const [publicCsrfToken, setPublicCsrfToken] = useState("");
  const [customerRouteKey, setCustomerRouteKey] = useState(
    () => `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
  const [customerTable, setCustomerTable] = useState<{
    floorId: string;
    floorName: string;
    tableId: number;
    tableName: string;
    seats: number;
    seatIndex?: number | null;
    sessionId?: string;
  }>({ floorId: "salon-principal", floorName: "Salón principal", tableId: 4, tableName: "Mesa 04", seats: 6 });
  const [customerSessionId, setCustomerSessionId] = useState("");
  const [customerAccessName, setCustomerAccessName] = useState("");
  const [customerLocationEnabled, setCustomerLocationEnabled] = useState(true);
  const [guestClientId] = useState(getGuestClientId);
  const [customerReceipts, setCustomerReceipts] = useState<GuestPaymentReceipt[]>([]);
  const [customerOrders, setCustomerOrders] = useState<GuestOrder[]>([]);
  const [customerMembers, setCustomerMembers] = useState<string[]>([]);
  const [customerError, setCustomerError] = useState("");
  const [customerSessionStatus, setCustomerSessionStatus] = useState<GuestSessionStatus>("loading");
  const [customerWaiterCall, setCustomerWaiterCall] = useState<WaiterCallInfo | null>(null);
  const [customerRequiresOrderApproval, setCustomerRequiresOrderApproval] = useState(true);
  const [orderTarget, setOrderTarget] = useState<OrderTarget | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<OrderTarget | null>(null);
  const [paymentModalTarget, setPaymentModalTarget] = useState<OrderTarget | null>(null);
  const [authStatus, setAuthStatus] = useState<DashboardAuthStatus | null>(null);
  const [authError, setAuthError] = useState("");
  const [businessName, setBusinessName] = useState("Casa Oliva");
  const [businessLogoUrl, setBusinessLogoUrl] = useState("");
  const [receiptPaperWidth, setReceiptPaperWidth] = useState<"58" | "80" | "a4">("80");
  const [themePalette, setThemePalette] = useState<ThemePalette>(DEFAULT_THEME_PALETTE);
  const [posLiquidGlass, setPosLiquidGlass] = useState(true);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      return localStorage.getItem("mesa-theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const appShellRef = useRef<HTMLDivElement>(null);
  const navigationMenuRef = useRef<HTMLDivElement>(null);
  const customerRouteRef = useRef("");
  const guestCsrfPromise = useRef<Promise<{ csrfToken: string }> | null>(null);
  const customerAccessRequestInFlight = useRef(false);
  const customerAccessRequestVersion = useRef(0);
  const guardedMenuUrlRef = useRef("");
  const publicMenu = window.location.pathname === "/menu" || window.location.pathname.startsWith("/menu/");
  const publicDeliveryStore = window.location.pathname === "/tienda" || window.location.pathname.startsWith("/tienda/");
  const deliveryRiderMode = window.location.pathname === "/repartidor" || window.location.pathname.startsWith("/repartidor/");
  const waiterMode = window.location.pathname === "/waiter" || window.location.pathname.startsWith("/waiter/");
  const kitchenMode = window.location.pathname === "/kitchen" || window.location.pathname.startsWith("/kitchen/");
  const visibleNavigation = authStatus?.authenticated
    ? navigation.filter((item) => authStatus.permissions.includes(item.permission) && (item.id !== "historial" || authStatus.isOwner))
    : [];
  const allowedSections: Section[] = visibleNavigation.map((item) => item.id);
  if (authStatus?.permissions.includes("view_payments")) allowedSections.push("cobros");
  if (authStatus?.permissions.includes("view_floorplan")) allowedSections.push("qr");
  const hasPermission = (codename: string) => authStatus?.permissions.includes(codename) ?? false;
  const canManageTableSessions = ["manage_floorplan", "manage_orders", "deliver_orders", "manage_payments"].some(hasPermission);
  const permissionsKey = authStatus?.permissions.join(",") ?? "";

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(document.fullscreenElement === appShellRef.current);
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  useEffect(() => {
    if (!publicMenu) return;
    const menuUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    guardedMenuUrlRef.current = menuUrl;
    if (window.history.state?.publicMenuGuard !== true) {
      window.history.pushState({ publicMenuGuard: true }, "", menuUrl);
    }
    const keepMenuOpen = () => window.history.pushState({ publicMenuGuard: true }, "", guardedMenuUrlRef.current);
    window.addEventListener("popstate", keepMenuOpen);
    return () => window.removeEventListener("popstate", keepMenuOpen);
  }, [publicMenu]);

  useEffect(() => {
    const syncCustomerRoute = (updateGuardedUrl: boolean) => {
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (updateGuardedUrl && (window.location.pathname === "/menu" || window.location.pathname.startsWith("/menu/"))) {
        guardedMenuUrlRef.current = currentUrl;
      }
      setCustomerRouteKey(currentUrl);
    };
    const syncAfterNavigation = () => syncCustomerRoute(true);
    const syncAfterHistoryChange = () => syncCustomerRoute(false);
    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") syncCustomerRoute(true);
    };
    window.addEventListener("pageshow", syncAfterNavigation);
    window.addEventListener("focus", syncAfterNavigation);
    window.addEventListener("popstate", syncAfterHistoryChange);
    document.addEventListener("visibilitychange", syncWhenVisible);
    return () => {
      window.removeEventListener("pageshow", syncAfterNavigation);
      window.removeEventListener("focus", syncAfterNavigation);
      window.removeEventListener("popstate", syncAfterHistoryChange);
      document.removeEventListener("visibilitychange", syncWhenVisible);
    };
  }, []);

  useEffect(() => {
    if (!navigationOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!navigationMenuRef.current?.contains(event.target as Node)) setNavigationOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, [navigationOpen]);

  const toggleFullscreen = async () => {
    setFullscreenError("");
    try {
      if (document.fullscreenElement === appShellRef.current) {
        await document.exitFullscreen();
      } else {
        await appShellRef.current?.requestFullscreen();
      }
    } catch (error) {
      console.error("No se pudo cambiar el modo de pantalla completa.", error);
      setFullscreenError("Tu navegador no permitió abrir pantalla completa.");
    }
  };

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    applyThemePalette(themePalette, theme);
    try {
      localStorage.setItem("mesa-theme", theme);
    } catch {
      // Theme selection still works for the current page when storage is disabled.
    }
  }, [theme, themePalette]);

  const refreshAuthStatus = async () => {
    try {
      setAuthStatus(await fetchAuthStatus());
      setAuthError("");
    } catch (requestError) {
      setAuthError(requestError instanceof Error ? requestError.message : "No se pudo conectar con el servidor.");
    }
  };

  useEffect(() => {
    if (!publicMenu) void refreshAuthStatus();
  }, [publicMenu]);

  useEffect(() => {
    let active = true;
    const loadBranding = (initial: boolean) => fetch("/api/business/branding/")
      .then(async (response) => {
        if (!response.ok) throw new Error("No se pudo cargar la marca del restaurante.");
        return response.json() as Promise<{ name: string; logoUrl: string; receiptPaperWidth: "58" | "80" | "a4"; themePalette?: unknown; posLiquidGlass: boolean }>;
      })
      .then((branding) => {
        if (!active) return;
        if (typeof branding.posLiquidGlass !== "boolean") throw new Error("No se pudo leer la apariencia del POS. Actualiza y reinicia Mesa.");
        setPosLiquidGlass(branding.posLiquidGlass);
        if (initial) {
          setBusinessName(branding.name);
          setBusinessLogoUrl(branding.logoUrl);
          setReceiptPaperWidth(branding.receiptPaperWidth);
          setThemePalette(normalizeThemePalette(branding.themePalette));
          document.title = branding.name;
        }
      })
      .catch((error: unknown) => console.error("No se pudo cargar la marca del restaurante.", error));
    void loadBranding(true);
    const timer = window.setInterval(() => void loadBranding(false), 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!authStatus?.authenticated) return;
    if (section !== "cliente" && allowedSections.length && !allowedSections.includes(section as typeof allowedSections[number])) {
      setSection(allowedSections[0]);
    }
  }, [authStatus, section, allowedSections.join(",")]);

  useEffect(() => {
    if (!authStatus?.authenticated || publicMenu || !authStatus.permissions.includes("view_business")) return;
    fetch("/api/business/", { credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error("No se pudieron leer los datos del negocio.");
        const profile = await response.json() as { name: string };
        setBusinessName(profile.name);
      })
      .catch((requestError: unknown) => {
        console.error("No se pudo cargar el nombre del negocio.", requestError);
      });
  }, [authStatus, publicMenu]);

  useEffect(() => {
    if (!authStatus?.authenticated || !authStatus.permissions.includes("view_inventory")) {
      setInventoryIngredients([]);
      setInventoryReady(false);
      return;
    }
    let active = true;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await dashboardRequest<{ ingredients: InventoryIngredient[] }>("/api/menu/inventory/", "GET", authStatus.csrfToken);
        validateInventoryIngredients(result.ingredients);
        if (active) {
          setInventoryIngredients(result.ingredients);
          setInventoryReady(true);
          setInventorySyncError("");
        }
      } catch (error) {
        if (active) {
          setInventorySyncError(error instanceof Error ? error.message : "No se pudieron actualizar los avisos de inventario.");
          console.error("No se pudieron cargar los insumos para las recetas.", error);
        }
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [authStatus]);

  useEffect(() => {
    if (!authStatus?.authenticated || publicMenu) return;
    let active = true;
    setCatalogReady(false);
    setNotificationOrdersReady(false);
    setNotificationFloorsReady(false);
    const loadCatalog = async () => {
      if (!authStatus.permissions.some((permission) => ["view_menu", "view_orders"].includes(permission))) return;
      try {
        const catalog = await dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/?dashboard=1", "GET", authStatus.csrfToken);
        if (active) {
          setCategories(catalog.categories);
          setProducts(catalog.products);
          setCatalogReady(true);
          setPricing(catalog.pricing);
          setCatalogError("");
        }
      } catch (error) {
        if (active) setCatalogError(error instanceof Error ? error.message : "No se pudo cargar el catálogo.");
      }
    };
    const loadOrders = async () => {
      if (!authStatus.permissions.some((permission) => ["view_orders", "view_kitchen"].includes(permission))) return;
      try {
        const result = await dashboardRequest<{ orders: GuestOrder[]; floorOrderCounts?: FloorOrderCount[] }>("/api/orders/", "GET", authStatus.csrfToken);
        if (active) {
          setOrders(result.orders);
          setFloorOrderCounts(result.floorOrderCounts ?? []);
          setNotificationOrdersReady(true);
          setNotificationSyncError("");
        }
      } catch (error) {
        if (active) {
          setNotificationSyncError("No se pudieron actualizar los avisos de pedidos.");
          console.error("No se pudieron sincronizar los pedidos.", error);
        }
      }
    };
    const loadTables = async () => {
      if (!authStatus.permissions.some((permission) => ["view_floorplan", "view_orders", "manage_orders", "view_payments"].includes(permission))) return;
      try {
        const result = await dashboardRequest<{ floors: RestaurantFloor[] }>("/api/floorplan/tables/", "GET", authStatus.csrfToken);
        if (active) {
          setRestaurantFloors(result.floors);
          setNotificationFloorsReady(true);
          setNotificationFloorError("");
        }
      } catch (error) {
        if (active) {
          setNotificationFloorsReady(false);
          setNotificationFloorError("No se pudieron cargar los pisos para actualizar llamadas y accesos.");
          console.error("No se pudieron cargar las mesas para pedidos y cobros.", error);
        }
      }
    };
    void loadCatalog();
    void loadOrders();
    void loadTables();
    const catalogTimer = authStatus.permissions.some((permission) => ["view_menu", "view_orders"].includes(permission))
      ? window.setInterval(() => void loadCatalog(), 60_000)
      : undefined;
    const timer = window.setInterval(() => {
      void loadOrders();
      void loadTables();
    }, 3000);
    return () => {
      active = false;
      if (catalogTimer) window.clearInterval(catalogTimer);
      window.clearInterval(timer);
    };
  }, [authStatus?.authenticated, authStatus?.csrfToken, permissionsKey, publicMenu]);

  useEffect(() => {
    if (!publicMenu && section !== "cliente") return;
    let active = true;
    const route = new URL(customerRouteKey, window.location.origin);
    const params = route.searchParams;
    const floorId = params.get("floorId") || "salon-principal";
    const rawTableId = Number(params.get("tableId") || 4);
    const tableId = Number.isInteger(rawTableId) && rawTableId > 0 ? rawTableId : 4;
    const qrToken = params.get("qrToken") || "";
    const routeChanged = customerRouteRef.current !== customerRouteKey;
    customerRouteRef.current = customerRouteKey;
    if (routeChanged) {
      setCustomerSessionId("");
      setCustomerOrders([]);
      setCustomerMembers([]);
      setCustomerWaiterCall(null);
      setCustomerAccessName("");
      setCustomerRequiresOrderApproval(true);
      setCustomerError("");
      setCustomerReceipts([]);
      setCustomerSessionStatus("loading");
      customerAccessRequestInFlight.current = false;
      if (qrToken) {
        setCustomerTable({
          floorId,
          floorName: "",
          tableId,
          tableName: "Conectando con la mesa…",
          seats: 0,
        });
      }
    }
    const csrfPromise = guestCsrfPromise.current ?? dashboardRequest<{ csrfToken: string }>("/api/guest/csrf/", "GET", "");
    guestCsrfPromise.current = csrfPromise;
    const clearCsrfPromise = () => {
      if (guestCsrfPromise.current === csrfPromise) guestCsrfPromise.current = null;
    };
    void csrfPromise.then(clearCsrfPromise, clearCsrfPromise);
    if (routeChanged && qrToken) {
      void csrfPromise
        .then((csrf) => dashboardRequest("/api/orders/guest/qr-scan/", "POST", csrf.csrfToken, { qrToken }))
        .catch((error: unknown) => {
          console.error("No se pudo notificar la lectura del QR.", error);
          if (customerRouteRef.current === customerRouteKey) setCustomerError("No se pudo avisar al personal de la lectura del QR. Solicita ayuda al mesero.");
        });
    }
    if (qrToken && !guestClientId) {
      setCustomerSessionStatus("unavailable");
      setCustomerError("Este navegador no permite guardar la identificación necesaria para proteger tu mesa. Habilita el almacenamiento del sitio e inténtalo de nuevo.");
      return () => { active = false; };
    }
    const loadCustomerMenu = async () => {
      try {
        const [catalog, csrf] = await Promise.all([
          dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/", "GET", ""),
          csrfPromise,
        ]);
        if (active) {
          setCategories(catalog.categories);
          setProducts(catalog.products);
          setPricing(catalog.pricing);
          setPublicCsrfToken(csrf.csrfToken);
        }
      } catch (error) {
        if (active) setCustomerError(error instanceof Error ? error.message : "No se pudo cargar el menú.");
      }
    };
    const loadTableOrders = async () => {
      const requestVersion = customerAccessRequestVersion.current;
      if (!qrToken) {
        if (active) {
          setCustomerSessionId("");
          setCustomerSessionStatus("unavailable");
          setCustomerWaiterCall(null);
        }
        return;
      }
      try {
        const sessionQuery = new URLSearchParams({ qrToken, clientId: guestClientId });
        const session = await dashboardRequest<GuestSessionResponse>(`/api/orders/guest/session/?${sessionQuery}`, "GET", "");
        if (!active || customerAccessRequestInFlight.current || requestVersion !== customerAccessRequestVersion.current) return;
        if (typeof session.acceptingGuests !== "boolean") {
          throw new Error("El servidor no coincide con esta versión. Pide al personal que actualice y reinicie Mesa.");
        }
        setCustomerLocationEnabled(session.acceptingGuests);
        if (active) setCustomerRequiresOrderApproval(session.requireOrderApproval);
        setCustomerReceipts(session.status === "closed" ? session.receipts ?? [] : []);
        if (active && session.session) {
          setCustomerSessionId(session.session.id);
          setCustomerAccessName(session.session.customerName);
          setCustomerTable({
            floorId: session.session.floorId,
            floorName: session.session.floorName,
            tableId: session.session.tableId,
            tableName: session.session.tableName,
            seats: 0,
            seatIndex: session.session.seatIndex,
          });
        }
        if (!session.acceptingGuests && (!session.closedForClient || session.session?.approvalStatus !== "approved")) {
          setCustomerSessionStatus("unavailable");
          setCustomerOrders([]);
          setCustomerMembers([]);
          setCustomerWaiterCall(null);
          setCustomerError("Esta mesa o silla no está habilitada. Pide al personal que la habilite o escanea el QR de otra ubicación.");
          return;
        }
        if (session.session?.approvalStatus === "rejected") {
          if (active) {
            setCustomerSessionStatus("rejected");
            setCustomerOrders([]);
            setCustomerMembers([]);
            setCustomerWaiterCall(null);
            setCustomerError("");
          }
          return;
        }
        if (session.session?.approvalStatus !== "approved" && session.session) {
          if (active) {
            setCustomerSessionStatus(session.status === "closed" ? "closed" : "awaiting_approval");
            setCustomerOrders([]);
            setCustomerMembers([]);
            setCustomerWaiterCall(null);
            setCustomerError("");
          }
          return;
        }
        if (session.status === "not_started") {
          if (active) {
            setCustomerSessionId("");
            setCustomerAccessName("");
            setCustomerSessionStatus("not_started");
            setCustomerOrders([]);
            setCustomerMembers([]);
            setCustomerWaiterCall(null);
            setCustomerError("");
          }
          return;
        }
        if (session.status === "closed") {
          if (active) {
            setCustomerSessionStatus("closed");
            setCustomerOrders([]);
            setCustomerMembers([]);
            setCustomerWaiterCall(null);
            setCustomerError("");
          }
          return;
        }
        if (session.status !== "open") {
          if (active) {
            setCustomerSessionStatus("unavailable");
            setCustomerOrders([]);
            setCustomerMembers([]);
            setCustomerWaiterCall(null);
          }
          return;
        }
        if (!session.session) throw new Error("No se pudo identificar la mesa de este código QR.");
        const query = new URLSearchParams({
          floorId: session.session.floorId,
          tableId: String(session.session.tableId),
          qrToken,
        });
        const result = await dashboardRequest<{ table: typeof customerTable; orders: GuestOrder[]; members: string[]; waiterCall: WaiterCallInfo | null; requireOrderApproval: boolean }>(`/api/orders/guest/?${query}`, "GET", "");
        if (active && !customerAccessRequestInFlight.current && requestVersion === customerAccessRequestVersion.current) {
          setCustomerRequiresOrderApproval(result.requireOrderApproval);
          setCustomerSessionId(result.table.sessionId ?? session.session.id);
          setCustomerTable(result.table);
          setCustomerOrders(result.orders);
          setCustomerMembers(result.members);
          setCustomerWaiterCall(result.waiterCall);
          setCustomerSessionStatus("open");
          setCustomerError("");
        }
      } catch (error) {
        if (active && !customerAccessRequestInFlight.current && requestVersion === customerAccessRequestVersion.current) {
          const sessionClosed = error instanceof DashboardRequestError && error.status === 410;
          const accessPending = error instanceof DashboardRequestError && error.status === 403;
          setCustomerSessionStatus(sessionClosed ? "closed" : accessPending ? "awaiting_approval" : "unavailable");
          setCustomerOrders([]);
          setCustomerMembers([]);
          setCustomerWaiterCall(null);
          setCustomerError(sessionClosed ? "" : error instanceof Error ? error.message : "No se pudo cargar la cuenta de esta mesa.");
        }
      }
    };
    const refreshCustomerCatalog = async () => {
      try {
        const catalog = await dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/", "GET", "");
        if (active) {
          setCategories(catalog.categories);
          setProducts(catalog.products);
          setPricing(catalog.pricing);
        }
      } catch (error) {
        if (active) setCustomerError(error instanceof Error ? error.message : "No se pudo actualizar el menú.");
      }
    };
    void loadCustomerMenu().then(() => { if (active) void loadTableOrders(); });
    const timer = window.setInterval(() => void loadTableOrders(), 3000);
    const catalogTimer = window.setInterval(() => void refreshCustomerCatalog(), 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearInterval(catalogTimer);
    };
  }, [customerRouteKey, guestClientId, publicMenu, section]);

  const requestCustomerAccess = async (customerName: string) => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    if (!qrToken) throw new Error("Escanea el código QR asignado a tu mesa para solicitar acceso.");
    if (!customerName.trim()) throw new Error("Escribe tu nombre para solicitar acceso al menú.");
    const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
    if (!csrfToken) throw new Error("No se pudo preparar la sesión segura. Recarga el código QR e inténtalo de nuevo.");

    const previousStatus = customerSessionStatus;
    customerAccessRequestVersion.current += 1;
    customerAccessRequestInFlight.current = true;
    setCustomerSessionStatus("requesting");
    setCustomerError("");
    try {
      const result = await dashboardRequest<GuestSessionResponse>(
        "/api/orders/guest/session/",
        "POST",
        csrfToken,
        { qrToken, customerName: customerName.trim(), clientId: guestClientId },
      );
      setCustomerRequiresOrderApproval(result.requireOrderApproval);
      if (result.session) {
        setCustomerSessionId(result.session.id);
        setCustomerAccessName(result.session.customerName);
        setCustomerTable({
          floorId: result.session.floorId,
          floorName: result.session.floorName,
          tableId: result.session.tableId,
          tableName: result.session.tableName,
          seats: 0,
          seatIndex: result.session.seatIndex,
        });
        setCustomerSessionStatus(
          result.session.approvalStatus === "pending"
            ? "awaiting_approval"
            : result.session.approvalStatus === "rejected"
              ? "rejected"
              : result.session.status === "open" ? "open" : "closed",
        );
      } else {
        setCustomerSessionStatus(result.status === "not_started" ? "not_started" : result.status);
      }
      setCustomerError("");
    } catch (error) {
      setCustomerSessionStatus(previousStatus === "closed" ? "closed" : error instanceof DashboardRequestError && error.status === 409 ? "unavailable" : "not_started");
      setCustomerError(error instanceof Error ? error.message : "No se pudo enviar la solicitud de acceso.");
      throw error;
    } finally {
      customerAccessRequestInFlight.current = false;
    }
  };

  const cancelCustomerAccess = async () => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
    if (!qrToken || !guestClientId || !csrfToken) throw new Error("No se pudo identificar tu solicitud. Recarga el código QR.");
    customerAccessRequestVersion.current += 1;
    customerAccessRequestInFlight.current = true;
    try {
      await dashboardRequest("/api/orders/guest/session/cancel/", "POST", csrfToken, { qrToken, clientId: guestClientId });
      setCustomerSessionId("");
      setCustomerAccessName("");
      setCustomerSessionStatus("not_started");
      setCustomerError("");
    } finally {
      customerAccessRequestInFlight.current = false;
    }
  };

  const loadCatalog = async () => {
    if (!authStatus) return;
    const result = await dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/?dashboard=1", "GET", authStatus.csrfToken);
    setCategories(result.categories);
    setProducts(result.products);
    setCatalogReady(true);
    setPricing(result.pricing);
    setCatalogError("");
  };

  const addCategory = async (name: string) => {
    if (!authStatus) return;
    await dashboardRequest("/api/menu/categories/", "POST", authStatus.csrfToken, { name });
    await loadCatalog();
  };

  type ProductInput = { name: string; code: string; description: string; categoryId: string; price: number; dailyLimit: number | null; emoji: string; fulfillment: "kitchen" | "waiter"; recipe?: { ingredientId: string; quantity: number }[]; images?: File[]; removeImages?: boolean };
  type DiscountInput = {
    kind: "percent" | "amount";
    value: number;
    reason: string;
    startsOn: string;
    endsOn: string;
    startsAt: string;
    endsAt: string;
    recurrence: "once" | "daily" | "weekly";
    weekdays: number[];
    active: boolean;
  };
  const productPayload = (product: ProductInput) => {
    const form = new FormData();
    form.set("name", product.name);
    form.set("code", product.code);
    form.set("description", product.description);
    form.set("categoryId", product.categoryId);
    form.set("price", String(product.price));
    form.set("dailyLimit", product.dailyLimit === null ? "" : String(product.dailyLimit));
    form.set("emoji", product.emoji);
    form.set("fulfillment", product.fulfillment);
    if (product.recipe) form.set("recipe", JSON.stringify(product.recipe));
    product.images?.forEach((image) => form.append("images", image));
    if (product.removeImages) form.set("removeImages", "true");
    return form;
  };

  const addProduct = async (product: ProductInput) => {
    if (!authStatus) return;
    if (product.images?.length || product.removeImages) {
      await dashboardUpload("/api/menu/products/", "POST", authStatus.csrfToken, productPayload(product));
    } else {
      await dashboardRequest("/api/menu/products/", "POST", authStatus.csrfToken, {
        name: product.name, code: product.code, description: product.description, categoryId: product.categoryId, price: product.price, dailyLimit: product.dailyLimit, emoji: product.emoji, fulfillment: product.fulfillment, recipe: product.recipe,
      });
    }
    await loadCatalog();
  };

  const editProduct = async (productId: string, product: ProductInput) => {
    if (!authStatus) return;
    if (product.images?.length || product.removeImages) {
      await dashboardUpload(`/api/menu/products/${productId}/`, "POST", authStatus.csrfToken, productPayload(product));
    } else {
      await dashboardRequest(`/api/menu/products/${productId}/`, "PATCH", authStatus.csrfToken, {
        name: product.name, code: product.code, description: product.description, categoryId: product.categoryId, price: product.price, dailyLimit: product.dailyLimit, emoji: product.emoji, fulfillment: product.fulfillment, recipe: product.recipe,
      });
    }
    await loadCatalog();
  };

  const deleteProduct = async (productId: string) => {
    if (!authStatus) return;
    await dashboardRequest(`/api/menu/products/${productId}/`, "DELETE", authStatus.csrfToken);
    await loadCatalog();
  };

  const toggleProductAvailability = async (productId: string) => {
    if (!authStatus) return;
    const product = products.find((item) => item.id === productId);
    if (!product) return;
    await dashboardRequest(`/api/menu/products/${productId}/`, "PATCH", authStatus.csrfToken, { available: !product.available });
    await loadCatalog();
  };

  const saveProductDiscount = async (productId: string, discount: DiscountInput) => {
    if (!authStatus) return;
    await dashboardRequest(`/api/menu/products/${productId}/discount/`, "PATCH", authStatus.csrfToken, discount);
    await loadCatalog();
  };

  const createExpiryPromotion = async (productId: string, promotion: { batchId: number; percentage: number; endsOn: string; endsAt: string }) => {
    if (!authStatus) throw new Error("Inicia sesión para crear la promoción.");
    const result = await dashboardRequest<{ product: MenuProduct }>(`/api/menu/products/${productId}/expiry-promotion/`, "POST", authStatus.csrfToken, promotion);
    setProducts((current) => current.map((product) => product.id === productId ? result.product : product));
  };

  const deleteProductDiscount = async (productId: string) => {
    if (!authStatus) return;
    await dashboardRequest(`/api/menu/products/${productId}/discount/`, "DELETE", authStatus.csrfToken);
    await loadCatalog();
  };

  const createOrder = async (target: OrderTarget, customer: string, lines: CartLine[]) => {
    if (!authStatus) return;
    await dashboardRequest("/api/orders/", "POST", authStatus.csrfToken, { ...target, customer, items: lines });
    const result = await dashboardRequest<{ orders: GuestOrder[]; floorOrderCounts?: FloorOrderCount[] }>("/api/orders/", "GET", authStatus.csrfToken);
    setOrders(result.orders);
    setFloorOrderCounts(result.floorOrderCounts ?? []);
  };

  const createGuestOrder = async (target: OrderTarget, customer: string, lines: CartLine[]) => {
    try {
      const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
      const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
      if (!qrToken) throw new Error("Este menú es solo una vista previa. Escanea el código QR asignado a tu mesa para ordenar.");
      if (!csrfToken) throw new Error("No se pudo preparar la sesión segura. Recarga el menú e inténtalo de nuevo.");
      const created = await dashboardRequest<{ order: GuestOrder }>("/api/orders/guest/", "POST", csrfToken, {
        ...target,
        customer,
        items: lines,
        qrToken,
        clientId: guestClientId,
      });
      if (typeof created.order.isApproved !== "boolean") throw new Error("No se pudo confirmar el estado de aprobación de tu pedido.");
      const query = new URLSearchParams({ floorId: target.floorId, tableId: String(target.tableId), qrToken });
      const result = await dashboardRequest<{ table: typeof customerTable; orders: GuestOrder[]; members: string[]; requireOrderApproval: boolean }>(`/api/orders/guest/?${query}`, "GET", csrfToken);
      setCustomerOrders(result.orders);
      setCustomerMembers(result.members);
      setCustomerTable(result.table);
      setCustomerRequiresOrderApproval(result.requireOrderApproval);
      setCustomerError("");
      return created.order.isApproved;
    } catch (error) {
      setCustomerError(error instanceof Error ? error.message : "No se pudo enviar el pedido.");
      throw error;
    }
  };

  const callWaiter = async (callerName: string, seatIndex: number | null) => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
    if (!qrToken) throw new Error("Escanea el código QR asignado a tu mesa para llamar al mesero.");
    if (!csrfToken) throw new Error("No se pudo preparar la sesión segura. Recarga el menú e inténtalo de nuevo.");
    const result = await dashboardRequest<{ waiterCall: WaiterCallInfo }>(
      "/api/orders/guest/waiter-call/",
      "POST",
      csrfToken,
      { qrToken, callerName, seatIndex },
    );
    setCustomerWaiterCall(result.waiterCall);
  };

  const createGuestPaymentRequest = async (input: {
    customer: string;
    scope: PaymentRequestScope;
    method: PaymentRequestMethod;
    reference?: string;
    payerPhone?: string;
    proof?: File;
  }) => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
    if (!qrToken) throw new Error("Escanea el código QR asignado a tu mesa para solicitar el pago.");
    if (!csrfToken) throw new Error("No se pudo preparar la sesión segura. Recarga el menú e inténtalo de nuevo.");
    const form = new FormData();
    form.set("qrToken", qrToken);
    form.set("customer", input.customer);
    form.set("scope", input.scope);
    form.set("method", input.method);
    if (input.reference) form.set("reference", input.reference);
    if (input.payerPhone) form.set("payerPhone", input.payerPhone);
    if (input.proof) form.set("proof", input.proof);
    try {
      const result = await dashboardUpload<{ paymentRequest: PaymentRequestRecord }>(
        "/api/orders/guest/payment-requests/",
        "POST",
        csrfToken,
        form,
      );
      setCustomerError("");
      return result;
    } catch (error) {
      setCustomerError(error instanceof Error ? error.message : "No se pudo solicitar el cobro.");
      throw error;
    }
  };

  const getGuestPaymentRequest = async (requestId: string): Promise<GuestPaymentRequestStatus> => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    const query = new URLSearchParams({ qrToken });
    return dashboardRequest<GuestPaymentRequestStatus>(
      `/api/orders/guest/payment-requests/${requestId}/?${query}`,
      "GET",
      "",
    );
  };

  const recordGuestProductView = async (
    productId: string,
    action: "start" | "heartbeat" | "stop",
    customerName: string,
  ) => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
    const numericProductId = Number(productId);
    if (!qrToken || !csrfToken || !guestClientId || !Number.isInteger(numericProductId) || numericProductId < 1) {
      throw new Error("No se pudo identificar la sesión QR o el producto.");
    }
    await dashboardRequest("/api/orders/guest/product-view/", "POST", csrfToken, {
      qrToken,
      productId: numericProductId,
      clientId: guestClientId,
      customerName,
      action,
    });
  };

  const getPublicProductReviews = async (productId: string) => {
    return dashboardRequest<{
      averageRating: number;
      reviewCount: number;
      reviews: { rating: number; comment: string; displayName: string; createdAt: string }[];
    }>(`/api/menu/products/${productId}/reviews/`, "GET", "");
  };

  const getGuestProductReviews = async () => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    if (!qrToken || !guestClientId) throw new Error("No se pudo identificar tu sesión de mesa.");
    const query = new URLSearchParams({ qrToken, clientId: guestClientId });
    return dashboardRequest<{
      products: { productId: string; productName: string; customerName: string; rating: number | null; comment: string; displayName: string }[];
    }>(`/api/orders/guest/product-reviews/?${query}`, "GET", "");
  };

  const submitGuestProductReview = async (productId: string, customerName: string, rating: number, comment: string, displayName: string) => {
    const qrToken = new URLSearchParams(window.location.search).get("qrToken") || "";
    const csrfToken = publicCsrfToken || authStatus?.csrfToken || "";
    if (!qrToken || !csrfToken || !guestClientId) throw new Error("No se pudo identificar tu sesión de mesa.");
    return dashboardRequest<{ review: { productId: string; rating: number; comment: string } }>(
      "/api/orders/guest/product-reviews/",
      "POST",
      csrfToken,
      { qrToken, clientId: guestClientId, productId: Number(productId), customerName, rating, comment, displayName },
    );
  };

  const changeOrderItemStatus = async (_orderId: string, itemId: string, status: OrderItemStatus) => {
    if (!authStatus) return;
    try {
      await dashboardRequest(`/api/orders/items/${itemId}/`, "PATCH", authStatus.csrfToken, { status });
      const result = await dashboardRequest<{ orders: GuestOrder[]; floorOrderCounts?: FloorOrderCount[] }>("/api/orders/", "GET", authStatus.csrfToken);
      setOrders(result.orders);
      setFloorOrderCounts(result.floorOrderCounts ?? []);
      setOrdersError("");
    } catch (error) {
      setOrdersError(error instanceof Error ? error.message : "No se pudo actualizar el estado del producto.");
    }
  };

  const refreshOrders = async () => {
    if (!authStatus || !authStatus.permissions.some((permission) => ["view_orders", "view_kitchen"].includes(permission))) return;
    const result = await dashboardRequest<{ orders: GuestOrder[]; floorOrderCounts?: FloorOrderCount[] }>("/api/orders/", "GET", authStatus.csrfToken);
    setOrders(result.orders);
    setFloorOrderCounts(result.floorOrderCounts ?? []);
  };

  const resolveWaiterQr = async (qrToken: string) => {
    if (!authStatus) throw new Error("Inicia sesión para leer el QR de la mesa.");
    const result = await dashboardRequest<{ target: OrderTarget }>(
      "/api/orders/waiter/resolve-qr/",
      "POST",
      authStatus.csrfToken,
      { qrToken },
    );
    return result.target;
  };

  const createAssistedOrder = async (
    _target: OrderTarget,
    customer: string,
    lines: CartLine[],
    password: string,
    qrToken: string,
  ) => {
    if (!authStatus) throw new Error("Inicia sesión para registrar el pedido.");
    await dashboardRequest("/api/orders/waiter/orders/", "POST", authStatus.csrfToken, {
      qrToken,
      customer,
      items: lines,
      password,
    });
    await refreshOrders();
  };

  const approveOrder = async (orderId: string) => {
    if (!authStatus) throw new Error("Inicia sesión para administrar pedidos.");
    await dashboardRequest(`/api/orders/${orderId}/action/`, "POST", authStatus.csrfToken, { action: "approve" });
    await refreshOrders();
  };

  const reviewOrderItem = async (orderId: string, itemId: string, action: "approve" | "reject", reason: string) => {
    if (!authStatus) throw new Error("Inicia sesión para administrar pedidos.");
    await dashboardRequest(`/api/orders/${orderId}/action/`, "POST", authStatus.csrfToken, {
      action: action === "approve" ? "approve_item" : "reject_item",
      itemId,
      ...(action === "reject" ? { reason } : {}),
    });
    await refreshOrders();
  };

  const voidOrder = async (orderId: string, reason: string) => {
    if (!authStatus) throw new Error("Inicia sesión para administrar pedidos.");
    await dashboardRequest(`/api/orders/${orderId}/action/`, "POST", authStatus.csrfToken, { action: "void", reason });
    await refreshOrders();
  };

  const closeTableSession = async (target: OrderTarget) => {
    if (!authStatus) throw new Error("Inicia sesión para cerrar la sesión de la mesa.");
    await dashboardRequest("/api/orders/sessions/", "POST", authStatus.csrfToken, {
      floorId: target.floorId,
      tableId: target.tableId,
      action: "close",
    });
    await refreshOrders();
  };

  const scanOrderItemQr = async (token: string) => {
    if (!authStatus) throw new Error("Inicia sesión para escanear comandas.");
    await dashboardRequest("/api/orders/items/scan/", "POST", authStatus.csrfToken, { token });
    await refreshOrders();
  };

  const openCustomerMenu = () => {
    const firstFloor = restaurantFloors[0];
    const firstTable = firstFloor?.tables[0];
    const floorId = firstFloor?.id ?? "salon-principal";
    const tableId = firstTable?.id ?? 4;
    window.history.pushState({}, "", `/?floorId=${encodeURIComponent(floorId)}&tableId=${tableId}`);
    setCustomerTable({
      floorId,
      floorName: firstFloor?.name ?? "Salón principal",
      tableId,
      tableName: firstTable?.name ?? "Mesa 04",
      seats: firstTable?.seats ?? 0,
    });
    setSection("cliente");
  };

  const openPaymentPanel = (target: OrderTarget | null) => {
    if (target) {
      setPaymentTarget(target);
      setPaymentModalTarget(target);
      return;
    }
    setPaymentTarget(null);
    setSection("cobros");
  };

  const openOrderComposer = (target: OrderTarget) => {
    setOrderTarget(target);
    setSection("pedidos");
  };

  const logoutDashboard = async () => {
    try {
      await dashboardRequest("/api/auth/logout/", "POST", authStatus?.csrfToken ?? "");
      await refreshAuthStatus();
    } catch (requestError) {
      setAuthError(requestError instanceof Error ? requestError.message : "No se pudo cerrar sesión.");
    }
  };

  const shutdownMesa = async () => {
    if (!authStatus?.isOwner || !authStatus.shutdownEnabled || shutdownPending) return;
    if (!window.confirm("¿Apagar Mesa? Se cerrarán el panel y el acceso desde otros dispositivos hasta que vuelvas a abrir el autoejecutable.")) return;

    setShutdownError("");
    setShutdownPending(true);
    try {
      await dashboardRequest("/api/system/shutdown/", "POST", authStatus.csrfToken);
      setShutdownComplete(true);
      window.close();
    } catch (requestError) {
      setShutdownError(requestError instanceof Error ? requestError.message : "No se pudo apagar Mesa.");
      setShutdownPending(false);
    }
  };

  if (shutdownComplete) {
    return <main className="access-page"><section className="access-card"><h1>Mesa se está cerrando</h1><p>El servidor se apagará. Si tu navegador no cierra esta pestaña automáticamente, puedes cerrarla ahora.</p></section></main>;
  }
  if (publicMenu || section === "cliente") {
    return <CustomerMenu categories={categories} products={products} pricing={pricing} orders={customerOrders} members={customerMembers} table={customerTable} sessionId={customerSessionId} qrToken={new URLSearchParams(window.location.search).get("qrToken") || ""} sessionStatus={customerSessionStatus} locationEnabled={customerLocationEnabled} accessRequestName={customerAccessName} receipts={customerReceipts} requireOrderApproval={customerRequiresOrderApproval} waiterCall={customerWaiterCall} businessName={businessName} logoUrl={businessLogoUrl} onPlaceOrder={createGuestOrder} onRequestAccess={requestCustomerAccess} onCancelAccess={cancelCustomerAccess} onCallWaiter={callWaiter} onRequestPayment={createGuestPaymentRequest} onGetPaymentRequest={getGuestPaymentRequest} onRecordProductView={recordGuestProductView} onGetProductReviews={getPublicProductReviews} onGetEligibleReviews={getGuestProductReviews} onSubmitProductReview={submitGuestProductReview} orderError={customerError} theme={theme} showBack={!publicMenu} onToggleTheme={() => setTheme((current) => current === "dark" ? "light" : "dark")} onClose={() => {
      window.history.replaceState({}, "", "/");
      if (authStatus?.permissions.some((permission) => ["view_menu", "view_orders"].includes(permission))) {
        setCatalogReady(false);
        void loadCatalog().catch((error: unknown) => setCatalogError(error instanceof Error ? error.message : "No se pudo cargar el catálogo."));
      }
      setSection("inicio");
    }} />;
  }
  if (publicDeliveryStore) return <Suspense fallback={<main className="delivery-loading">Cargando tienda…</main>}><DeliveryStore /></Suspense>;
  if (deliveryRiderMode) return <Suspense fallback={<main className="delivery-loading">Cargando portal…</main>}><DeliveryRider /></Suspense>;

  if (!authStatus) {
    return <main className="access-page"><section className="access-card"><BrandLogo logoUrl={businessLogoUrl} businessName={businessName} /><h1>Conectando con {businessName}…</h1><p>{authError || "Comprobando la sesión segura del dashboard."}</p>{authError && <button className="button button-dark" onClick={() => void refreshAuthStatus()}>Reintentar</button>}</section></main>;
  }

  if (!authStatus.authenticated) {
    if (waiterMode && !authStatus.configured) {
      return <main className="access-page"><section className="access-card"><BrandLogo logoUrl={businessLogoUrl} businessName={businessName} /><h1>Configura {businessName} primero</h1><p>La contraseña inicial y la cuenta de mesera deben configurarse desde la computadora del restaurante.</p></section></main>;
    }
    return <DashboardAccess status={authStatus} mode={kitchenMode ? "kitchen" : waiterMode ? "waiter" : "dashboard"} businessName={businessName} logoUrl={businessLogoUrl} onAuthenticated={() => void refreshAuthStatus()} />;
  }
  if (waiterMode) {
    if (!hasPermission("view_orders")) {
      return <main className="access-page"><section className="access-card"><h1>Acceso no autorizado</h1><p>Solicita al administrador permiso para ver y administrar pedidos. No se habilita caja ni configuración en esta app.</p><button className="button button-dark" onClick={() => void logoutDashboard()}>Cerrar sesión</button></section></main>;
    }
    return <div className="waiter-app-shell">
      <header className="waiter-app-header"><a className="brand" href="/waiter"><BrandLogo logoUrl={businessLogoUrl} businessName={businessName} />{!businessLogoUrl && <span className="brand-name">mesa<span>.</span></span>}</a><span>{businessName}</span><button className="button button-light" onClick={() => void logoutDashboard()}><LogOut size={15} /> Salir</button></header>
      <p className="waiter-network-warning" role="note">Acceso móvil por Wi‑Fi privada. HTTP no cifra la contraseña ni la sesión; no uses redes públicas o compartidas.</p>
      {ordersError && <p className="page-content form-error" role="alert">{ordersError}</p>}
      <Orders csrfToken={authStatus.csrfToken} orders={orders} floors={restaurantFloors} categories={categories} products={products} pricing={pricing} initialTarget={orderTarget} onTargetUsed={() => setOrderTarget(null)} canManage={hasPermission("manage_orders")} canDeliver={hasPermission("deliver_orders")} canManageSessions={canManageTableSessions} canViewPayments={false} isWaiterApp onChangeStatus={changeOrderItemStatus} onCreateOrder={createOrder} onOpenPayments={() => undefined} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} onCloseSession={closeTableSession} onPaymentReviewed={refreshOrders} onResolveQr={resolveWaiterQr} onCreateAssistedOrder={createAssistedOrder} />
    </div>;
  }
  if (kitchenMode) {
    if (!hasPermission("view_kitchen")) {
      return <main className="access-page"><section className="access-card"><h1>Acceso de cocina no autorizado</h1><p>Solicita al administrador que asigne el permiso de cocina a tu usuario.</p><button className="button button-dark" onClick={() => void logoutDashboard()}>Cerrar sesión</button></section></main>;
    }
    return <div className="kitchen-app-shell">
      <header className="kitchen-app-header"><a className="brand" href="/kitchen"><BrandLogo logoUrl={businessLogoUrl} businessName={businessName} />{!businessLogoUrl && <span className="brand-name">mesa<span>.</span></span>}</a><span>{businessName} · Comanda de cocina</span><button className="button button-light" onClick={() => void logoutDashboard()}><LogOut size={15} /> Salir</button></header>
      {ordersError && <p className="page-content form-error" role="alert">{ordersError}</p>}
      <KitchenDashboard orders={orders} onChangeStatus={changeOrderItemStatus} canUpdate={hasPermission("manage_kitchen")} onScanCode={scanOrderItemQr} showPrices={false} businessName={businessName} logoUrl={businessLogoUrl} paperWidth={receiptPaperWidth} />
    </div>;
  }
  if (!allowedSections.length) {
    return <main className="access-page"><section className="access-card"><h1>Sin permisos asignados</h1><p>Solicita al administrador que habilite las áreas necesarias para tu usuario.</p><button className="button button-dark" onClick={() => void logoutDashboard()}>Cerrar sesión</button></section></main>;
  }

  return (
    <div className="app-shell" ref={appShellRef}>
      <aside className="sidebar">
        <a className="brand" href="#" onClick={() => setSection("inicio")}>
          <BrandLogo logoUrl={businessLogoUrl} businessName={businessName} />
          {!businessLogoUrl && <span className="brand-name">mesa<span>.</span></span>}
        </a>

        <button className="restaurant-switcher" onClick={() => setSection("negocio")}>
          <span className="restaurant-avatar"><Store size={17} /></span>
          <span className="restaurant-copy">
            <strong>{businessName}</strong>
            <small>Restaurante</small>
          </span>
          <ChevronDown size={15} />
        </button>

        <nav className="side-nav" aria-label="Navegación principal">
          {visibleNavigation.map((item, index) => {
            const Icon = item.icon;
            const previousGroup = visibleNavigation[index - 1]?.group;
            return (
              <div key={item.id}>
                {item.group !== previousGroup && <div className="nav-caption">{item.group}</div>}
                <button
                  className={`nav-link ${section === item.id || (section === "qr" && item.id === "salon") ? "active" : ""}`}
                  onClick={() => setSection(item.id)}
                >
                  <Icon size={18} strokeWidth={1.8} />
                  <span>{item.label}</span>
                  {"badge" in item && <span className="nav-badge">{orders.length}</span>}
                </button>
              </div>
            );
          })}
        </nav>

        <div className="sidebar-bottom">
          <button className="nav-link" onClick={() => setSection("cliente")}>
            <ArrowUpRight size={18} strokeWidth={1.8} />
            <span>Ver menú cliente</span>
          </button>
          <InstallAppButton />
          <button className="nav-link sidebar-logout" onClick={() => void logoutDashboard()}><LogOut size={18} strokeWidth={1.8} /><span>Cerrar sesión</span></button>
          <div className="sidebar-help">
            <div className="help-icon"><CircleHelp size={17} /></div>
            <div><strong>¿Necesitas ayuda?</strong><span>Estamos para ayudarte</span></div>
            <ArrowUpRight size={15} />
          </div>
          <div className="profile-row">
            <div className="profile-avatar">LM</div>
            <div className="profile-copy"><strong>Lucía Martínez</strong><span>Administradora</span></div>
            <Settings size={17} />
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><span>{businessName}</span><span className="crumb-slash">/</span><strong>{titles[section]}</strong></div>
          <div className="topbar-actions">
            <div className="topbar-navigation-menu" ref={navigationMenuRef} onKeyDown={(event) => {
              if (event.key === "Escape") setNavigationOpen(false);
            }}>
              <button
                type="button"
                className="topbar-navigation-trigger"
                aria-expanded={navigationOpen}
                aria-controls="dashboard-section-menu"
                aria-label="Abrir menú de áreas"
                onClick={() => setNavigationOpen((open) => !open)}
              >
                <LayoutGrid size={16} /><span>Áreas</span><ChevronDown size={13} />
              </button>
              <nav className="topbar-navigation-panel" id="dashboard-section-menu" aria-label="Áreas disponibles" hidden={!navigationOpen}>
                {visibleNavigation.map((item) => {
                  const Icon = item.icon;
                  return <button
                    type="button"
                    key={item.id}
                    className={`topbar-navigation-item ${section === item.id || (section === "qr" && item.id === "salon") ? "active" : ""}`}
                    aria-current={section === item.id || (section === "qr" && item.id === "salon") ? "page" : undefined}
                    onClick={() => {
                      setSection(item.id);
                      setNavigationOpen(false);
                    }}
                  >
                    <span className="topbar-navigation-icon"><Icon size={16} /></span>
                    <span className="topbar-navigation-copy"><strong>{item.label}</strong><small>{item.description}</small></span>
                  </button>;
                })}
              </nav>
            </div>
            <span className="open-status"><i /> Abierto</span>
            {authStatus.isOwner && authStatus.shutdownEnabled && <button type="button" className="button button-danger shutdown-button" onClick={() => void shutdownMesa()} disabled={shutdownPending}>
              <Power size={15} />{shutdownPending ? "Apagando..." : "Apagar Mesa"}
            </button>}
            <button className="icon-button fullscreen-toggle" aria-label={isFullscreen ? "Salir de pantalla completa" : "Abrir panel en pantalla completa"} title={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"} onClick={() => void toggleFullscreen()}>
              {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
            <button className="icon-button theme-toggle" aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"} title={theme === "dark" ? "Modo claro" : "Modo oscuro"} onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}>
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <NotificationsBell csrfToken={authStatus.csrfToken} permissions={authStatus.permissions} orders={orders} ordersReady={notificationOrdersReady} floors={restaurantFloors} floorsReady={notificationFloorsReady} syncError={notificationSyncError} floorError={notificationFloorError} ingredients={inventoryIngredients} inventoryReady={inventoryReady} inventoryError={inventorySyncError} onNavigate={setSection} />
            <div className="topbar-divider" />
            <div className="date-label">{new Date().toLocaleDateString("es-MX", { day: "numeric", month: "long" })} <ChevronDown size={14} /></div>
          </div>
        </header>
        {fullscreenError && <p className="fullscreen-error" role="status">{fullscreenError}</p>}
        {shutdownError && <p className="fullscreen-error" role="alert">{shutdownError}</p>}
        {["menu", "pos", "cobros"].includes(section) && catalogError && <p className="page-content form-error" role="alert">{catalogError}</p>}
        {ordersError && ["pedidos", "salon", "qr"].includes(section) && <p className="page-content form-error" role="alert">{ordersError}</p>}

        {section === "inicio" && <Dashboard setSection={setSection} orders={orders} floors={restaurantFloors} ingredients={inventoryIngredients} inventoryReady={inventoryReady} inventoryError={inventorySyncError} canViewInventory={hasPermission("view_inventory")} products={products} catalogReady={catalogReady} catalogError={catalogError} canViewCatalog={hasPermission("view_menu") || hasPermission("view_orders")} canManageMenu={hasPermission("manage_menu")} onCreateExpiryPromotion={createExpiryPromotion} />}
        {section === "salon" && <FloorPlan csrfToken={authStatus.csrfToken} editable={hasPermission("manage_floorplan")} orders={orders} floorOrderCounts={floorOrderCounts} canViewOrders={hasPermission("view_orders")} canManageOrders={hasPermission("manage_orders")} canDeliver={hasPermission("deliver_orders")} canManageSessions={canManageTableSessions} canViewPayments={hasPermission("view_payments")} canManagePayments={hasPermission("manage_payments")} onOpenPayments={openPaymentPanel} onPaymentReviewed={refreshOrders} onCreateOrder={openOrderComposer} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} onChangeOrderItemStatus={changeOrderItemStatus} />}
        {section === "pedidos" && <Orders csrfToken={authStatus.csrfToken} orders={orders} floors={restaurantFloors} categories={categories} products={products} pricing={pricing} initialTarget={orderTarget} onTargetUsed={() => setOrderTarget(null)} canManage={hasPermission("manage_orders")} canDeliver={hasPermission("deliver_orders")} canManageSessions={canManageTableSessions} onChangeStatus={changeOrderItemStatus} canViewPayments={hasPermission("view_payments")} onCreateOrder={createOrder} onOpenPayments={openPaymentPanel} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} onCloseSession={closeTableSession} onPaymentReviewed={refreshOrders} />}
        {section === "pos" && <div className={`page-content pos-page${posLiquidGlass ? " pos-glass" : ""}`}><CounterCheckout csrfToken={authStatus.csrfToken} canCheckout={hasPermission("manage_payments") && hasPermission("manage_orders")} canManageCash={hasPermission("manage_payments")} categories={categories} products={products} pricing={pricing} onInventoryChanged={loadCatalog} /></div>}
        {section === "delivery" && <Suspense fallback={<section className="page-content delivery-loading">Cargando delivery…</section>}><DeliveryDashboard csrfToken={authStatus.csrfToken} /></Suspense>}
        {section === "historial" && <OrderHistory csrfToken={authStatus.csrfToken} />}
        {section === "cocina" && <KitchenDashboard orders={orders} onChangeStatus={changeOrderItemStatus} canUpdate={hasPermission("manage_kitchen")} onScanCode={scanOrderItemQr} businessName={businessName} logoUrl={businessLogoUrl} paperWidth={receiptPaperWidth} />}
        {section === "cobros" && <PaymentDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_payments")} canManageOrders={hasPermission("manage_orders")} categories={categories} products={products} pricing={pricing} initialTarget={paymentTarget} onInventoryChanged={loadCatalog} />}
        {section === "facturas" && <ReceiptsArchive csrfToken={authStatus.csrfToken} />}
        {section === "menu" && <MenuManagement categories={categories} products={products} ingredients={inventoryIngredients} onAddCategory={addCategory} onAddProduct={addProduct} onEditProduct={editProduct} onDeleteProduct={deleteProduct} onToggleAvailability={toggleProductAvailability} onSaveDiscount={saveProductDiscount} onDeleteDiscount={deleteProductDiscount} onPreview={openCustomerMenu} canManage={hasPermission("manage_menu")} canManageRecipes={hasPermission("manage_inventory")} />}
        {section === "analisis-productos" && <AnalyticsDashboard csrfToken={authStatus.csrfToken} kind="products" />}
        {section === "analisis-ingresos" && <AnalyticsDashboard csrfToken={authStatus.csrfToken} kind="income" />}
        {section === "inventario" && <InventoryDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_inventory")} canViewSuppliers={hasPermission("view_purchasing")} onInventoryChange={(ingredients) => { setInventoryIngredients(ingredients); void loadCatalog().catch((error) => console.error("No se pudo actualizar el costo y la disponibilidad de los productos.", error)); }} />}
        {section === "proveedores" && <SuppliersDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_purchasing")} />}
        {section === "gastos" && <ExpensesDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_expenses")} isOwner={authStatus.isOwner} kind="expense" />}
        {section === "costos" && <ExpensesDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_expenses")} isOwner={authStatus.isOwner} kind="cost" />}
        {section === "qr" && <FloorPlan csrfToken={authStatus.csrfToken} qrMode editable={hasPermission("manage_floorplan")} orders={orders} floorOrderCounts={floorOrderCounts} canViewOrders={hasPermission("view_orders")} canManageOrders={hasPermission("manage_orders")} canDeliver={hasPermission("deliver_orders")} canManageSessions={canManageTableSessions} canViewPayments={hasPermission("view_payments")} canManagePayments={hasPermission("manage_payments")} onOpenPayments={openPaymentPanel} onPaymentReviewed={refreshOrders} onCreateOrder={openOrderComposer} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} onChangeOrderItemStatus={changeOrderItemStatus} />}
        {section === "negocio" && <BusinessSettings csrfToken={authStatus.csrfToken} lanEnabled={authStatus.lanEnabled} lanUrl={authStatus.lanUrl} httpsEnabled={authStatus.https} canEditBusiness={hasPermission("manage_business")} onCurrencySettingsChange={setCurrencySettings} onBusinessNameChange={setBusinessName} onBusinessLogoChange={setBusinessLogoUrl} onPrintSettingsChange={setReceiptPaperWidth} onThemePaletteChange={setThemePalette} onPosLiquidGlassChange={setPosLiquidGlass} onLogout={async () => {
          try {
            await dashboardRequest("/api/auth/logout/", "POST", authStatus.csrfToken);
            await refreshAuthStatus();
          } catch (requestError) {
            setAuthError(requestError instanceof Error ? requestError.message : "No se pudo cerrar sesión.");
          }
        }} />}
        {section === "usuarios" && <StaffManagement csrfToken={authStatus.csrfToken} />}
        {!allowedSections.includes(section as typeof allowedSections[number]) && <section className="page-content"><h1>No tienes permiso para esta área</h1><p>Solicita al administrador que ajuste los permisos de tu rol.</p></section>}
      </main>
      {paymentModalTarget && <TablePaymentModal
        key={`${paymentModalTarget.floorId}:${paymentModalTarget.tableId}`}
        target={paymentModalTarget}
        csrfToken={authStatus.csrfToken}
        canManage={hasPermission("manage_payments")}
        onClose={() => setPaymentModalTarget(null)}
      />}
    </div>
  );
}

function App() {
  return <CurrencyProvider><AppContent /></CurrencyProvider>;
}

export default App;
