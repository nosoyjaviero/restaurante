import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bell,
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
  QrCode,
  ReceiptText,
  Settings,
  Sun,
  ShoppingBag,
  Store,
  Table2,
  Users,
} from "lucide-react";
import Dashboard from "../features/Dashboard";
import FloorPlan from "../features/FloorPlan";
import Orders from "../features/Orders";
import CustomerMenu from "../features/CustomerMenu";
import MenuManagement from "../features/MenuManagement";
import InstallAppButton from "./InstallAppButton";
import BrandLogo from "./BrandLogo";
import type { CartLine, FeeSettings, FloorOrderCount, GuestOrder, GuestPaymentRequestStatus, MenuCategory, MenuProduct, OrderItemStatus, OrderTarget, PaymentRequestMethod, PaymentRequestRecord, PaymentRequestScope, RestaurantFloor, WaiterCallInfo } from "../features/models";
import DashboardAccess from "../features/DashboardAccess";
import BusinessSettings from "../features/BusinessSettings";
import StaffManagement from "../features/StaffManagement";
import PaymentDashboard from "../features/PaymentDashboard";
import TablePaymentModal from "../features/TablePaymentModal";
import ExpensesDashboard from "../features/ExpensesDashboard";
import KitchenDashboard from "../features/KitchenDashboard";
import ReceiptsArchive from "../features/ReceiptsArchive";
import OrderHistory from "../features/OrderHistory";
import { CurrencyProvider, useCurrency } from "./currency";
import { DashboardRequestError, dashboardRequest, dashboardUpload, fetchAuthStatus, type DashboardAuthStatus } from "./api";

export type Section = "inicio" | "salon" | "pedidos" | "historial" | "cocina" | "menu" | "qr" | "cobros" | "facturas" | "gastos" | "costos" | "negocio" | "usuarios" | "cliente";

const navigation = [
  { id: "inicio", label: "Resumen", description: "Ventas y actividad", icon: LayoutDashboard, group: "GESTIÓN", permission: "view_dashboard" },
  { id: "salon", label: "Plano del salón", description: "Mesas y distribución", icon: Table2, permission: "view_floorplan" },
  { id: "pedidos", label: "Pedidos", description: "Órdenes y entregas", icon: ShoppingBag, badge: "4", permission: "view_orders" },
  { id: "historial", label: "Historial de pedidos", description: "Buscar, editar y anular", icon: History, group: "GESTIÓN", permission: "view_orders" },
  { id: "cocina", label: "Cocina", description: "Comandas y preparación", icon: ChefHat, permission: "view_kitchen" },
  { id: "cobros", label: "Cobros", description: "Cuentas y pagos", icon: ReceiptText, group: "GESTIÓN", permission: "view_payments" },
  { id: "facturas", label: "Comprobantes", description: "Ventas guardadas", icon: ReceiptText, permission: "view_payments" },
  { id: "gastos", label: "Gastos", description: "Pagos del negocio", icon: ReceiptText, permission: "view_expenses" },
  { id: "costos", label: "Costos", description: "Producción y operación", icon: ReceiptText, permission: "view_expenses" },
  { id: "menu", label: "Menú digital", description: "Productos y categorías", icon: MenuIcon, permission: "view_menu" },
  { id: "qr", label: "Mesas y QR", description: "Accesos de las mesas", icon: QrCode, group: "CONFIGURACIÓN", permission: "view_floorplan" },
  { id: "negocio", label: "Datos del negocio", description: "Perfil y preferencias", icon: Settings, permission: "view_business" },
  { id: "usuarios", label: "Gestión de usuarios", description: "Personal y permisos", icon: Users, group: "EQUIPO", permission: "view_staff" },
] as const;

const titles: Record<Section, string> = {
  inicio: "Resumen",
  salon: "Plano del salón",
  pedidos: "Pedidos",
  historial: "Historial de pedidos",
  cocina: "Comanda de cocina",
  cobros: "Panel de cobro",
  facturas: "Comprobantes guardados",
  gastos: "Gastos",
  costos: "Costos",
  menu: "Menú digital",
  qr: "Mesas y QR",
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
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [products, setProducts] = useState<MenuProduct[]>([]);
  const [pricing, setPricing] = useState<FeeSettings>({
    taxEnabled: false,
    taxRate: 13,
    serviceChargeEnabled: false,
    serviceChargeRate: 10,
  });
  const [orders, setOrders] = useState<GuestOrder[]>([]);
  const [floorOrderCounts, setFloorOrderCounts] = useState<FloorOrderCount[]>([]);
  const [restaurantFloors, setRestaurantFloors] = useState<RestaurantFloor[]>([]);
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
    sessionId?: string;
  }>({ floorId: "salon-principal", floorName: "Salón principal", tableId: 4, tableName: "Mesa 04", seats: 6 });
  const [customerSessionId, setCustomerSessionId] = useState("");
  const [customerOrders, setCustomerOrders] = useState<GuestOrder[]>([]);
  const [customerMembers, setCustomerMembers] = useState<string[]>([]);
  const [customerError, setCustomerError] = useState("");
  const [customerSessionStatus, setCustomerSessionStatus] = useState<"loading" | "open" | "closed" | "unavailable">("loading");
  const [customerWaiterCall, setCustomerWaiterCall] = useState<WaiterCallInfo | null>(null);
  const [orderTarget, setOrderTarget] = useState<OrderTarget | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<OrderTarget | null>(null);
  const [paymentModalTarget, setPaymentModalTarget] = useState<OrderTarget | null>(null);
  const [authStatus, setAuthStatus] = useState<DashboardAuthStatus | null>(null);
  const [authError, setAuthError] = useState("");
  const [businessName, setBusinessName] = useState("Casa Oliva");
  const [businessLogoUrl, setBusinessLogoUrl] = useState("");
  const [receiptPaperWidth, setReceiptPaperWidth] = useState<"58" | "80" | "a4">("80");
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
  const guardedMenuUrlRef = useRef("");
  const publicMenu = window.location.pathname === "/menu" || window.location.pathname.startsWith("/menu/");
  const waiterMode = window.location.pathname === "/waiter" || window.location.pathname.startsWith("/waiter/");
  const kitchenMode = window.location.pathname === "/kitchen" || window.location.pathname.startsWith("/kitchen/");
  const visibleNavigation = authStatus?.authenticated
    ? navigation.filter((item) => authStatus.permissions.includes(item.permission) && (item.id !== "historial" || authStatus.isOwner))
    : [];
  const allowedSections = visibleNavigation.map((item) => item.id);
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
    try {
      localStorage.setItem("mesa-theme", theme);
    } catch {
      // Theme selection still works for the current page when storage is disabled.
    }
  }, [theme]);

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
    fetch("/api/business/branding/")
      .then(async (response) => {
        if (!response.ok) throw new Error("No se pudo cargar la marca del restaurante.");
        return response.json() as Promise<{ name: string; logoUrl: string; receiptPaperWidth: "58" | "80" | "a4" }>;
      })
      .then((branding) => {
        if (!active) return;
        setBusinessName(branding.name);
        setBusinessLogoUrl(branding.logoUrl);
        setReceiptPaperWidth(branding.receiptPaperWidth);
        document.title = branding.name;
      })
      .catch((error: unknown) => console.error("No se pudo cargar la marca del restaurante.", error));
    return () => { active = false; };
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
    if (!authStatus?.authenticated || publicMenu) return;
    let active = true;
    const loadCatalog = async () => {
      if (!authStatus.permissions.some((permission) => ["view_menu", "view_orders"].includes(permission))) return;
      try {
        const catalog = await dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/?dashboard=1", "GET", authStatus.csrfToken);
        if (active) {
          setCategories(catalog.categories);
          setProducts(catalog.products);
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
        }
      } catch (error) {
        if (active) console.error("No se pudieron sincronizar los pedidos.", error);
      }
    };
    const loadTables = async () => {
      if (!authStatus.permissions.some((permission) => ["view_floorplan", "view_orders", "manage_orders", "view_payments"].includes(permission))) return;
      try {
        const result = await dashboardRequest<{ floors: RestaurantFloor[] }>("/api/floorplan/tables/", "GET", authStatus.csrfToken);
        if (active) setRestaurantFloors(result.floors);
      } catch (error) {
        if (active) console.error("No se pudieron cargar las mesas para pedidos y cobros.", error);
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
      setCustomerError("");
      setCustomerSessionStatus("loading");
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
    let guestCsrfToken = "";
    const loadCustomerMenu = async () => {
      try {
        const [catalog, csrf] = await Promise.all([
          dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/", "GET", ""),
          dashboardRequest<{ csrfToken: string }>("/api/guest/csrf/", "GET", ""),
        ]);
        if (active) {
          setCategories(catalog.categories);
          setProducts(catalog.products);
          setPricing(catalog.pricing);
          setPublicCsrfToken(csrf.csrfToken);
          guestCsrfToken = csrf.csrfToken;
        }
      } catch (error) {
        if (active) setCustomerError(error instanceof Error ? error.message : "No se pudo cargar el menú.");
      }
    };
    const loadTableOrders = async () => {
      if (!qrToken) {
        if (active) {
          setCustomerSessionId("");
          setCustomerSessionStatus("unavailable");
          setCustomerWaiterCall(null);
        }
        return;
      }
      try {
        const sessionQuery = new URLSearchParams({ qrToken });
        type GuestTableSession = {
          id: string;
          floorId: string;
          floorName: string;
          tableId: number;
          tableName: string;
          seatIndex: number | null;
        };
        type GuestSessionResponse = { status: string; session: GuestTableSession | null };
        let session = await dashboardRequest<GuestSessionResponse>(`/api/orders/guest/session/?${sessionQuery}`, "GET", "");
        if (session.status === "not_started" && guestCsrfToken) {
          session = await dashboardRequest<GuestSessionResponse>("/api/orders/guest/session/", "POST", guestCsrfToken, { qrToken });
        }
        if (active && session.session) {
          setCustomerSessionId(session.session.id);
          setCustomerTable({
            floorId: session.session.floorId,
            floorName: session.session.floorName,
            tableId: session.session.tableId,
            tableName: session.session.tableName,
            seats: 0,
          });
        }
        if (session.status !== "open") {
          if (active) {
            setCustomerSessionStatus(session.status === "closed" ? "closed" : "unavailable");
            setCustomerOrders([]);
            setCustomerMembers([]);
            setCustomerWaiterCall(null);
            if (session.status === "closed") setCustomerError("");
          }
          return;
        }
        if (!session.session) throw new Error("No se pudo identificar la mesa de este código QR.");
        const query = new URLSearchParams({
          floorId: session.session.floorId,
          tableId: String(session.session.tableId),
          qrToken,
        });
        const result = await dashboardRequest<{ table: typeof customerTable; orders: GuestOrder[]; members: string[]; waiterCall: WaiterCallInfo | null }>(`/api/orders/guest/?${query}`, "GET", "");
        if (active) {
          setCustomerSessionId(result.table.sessionId ?? session.session.id);
          setCustomerTable(result.table);
          setCustomerOrders(result.orders);
          setCustomerMembers(result.members);
          setCustomerWaiterCall(result.waiterCall);
          setCustomerSessionStatus("open");
          setCustomerError("");
        }
      } catch (error) {
        if (active) {
          const sessionClosed = error instanceof DashboardRequestError && error.status === 410;
          setCustomerSessionStatus(sessionClosed ? "closed" : "unavailable");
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
    const catalogTimer = window.setInterval(() => void refreshCustomerCatalog(), 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearInterval(catalogTimer);
    };
  }, [customerRouteKey, publicMenu, section]);

  const loadCatalog = async () => {
    if (!authStatus) return;
    const result = await dashboardRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/?dashboard=1", "GET", authStatus.csrfToken);
    setCategories(result.categories);
    setProducts(result.products);
    setPricing(result.pricing);
    setCatalogError("");
  };

  const addCategory = async (name: string) => {
    if (!authStatus) return;
    await dashboardRequest("/api/menu/categories/", "POST", authStatus.csrfToken, { name });
    await loadCatalog();
  };

  type ProductInput = { name: string; description: string; categoryId: string; price: number; emoji: string; fulfillment: "kitchen" | "waiter"; images?: File[]; removeImages?: boolean };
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
    form.set("description", product.description);
    form.set("categoryId", product.categoryId);
    form.set("price", String(product.price));
    form.set("emoji", product.emoji);
    form.set("fulfillment", product.fulfillment);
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
        name: product.name, description: product.description, categoryId: product.categoryId, price: product.price, emoji: product.emoji, fulfillment: product.fulfillment,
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
        name: product.name, description: product.description, categoryId: product.categoryId, price: product.price, emoji: product.emoji, fulfillment: product.fulfillment,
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
      await dashboardRequest("/api/orders/guest/", "POST", csrfToken, { ...target, customer, items: lines, qrToken });
      const query = new URLSearchParams({ floorId: target.floorId, tableId: String(target.tableId), qrToken });
      const result = await dashboardRequest<{ table: typeof customerTable; orders: GuestOrder[]; members: string[] }>(`/api/orders/guest/?${query}`, "GET", csrfToken);
      setCustomerOrders(result.orders);
      setCustomerMembers(result.members);
      setCustomerTable(result.table);
      setCustomerError("");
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

  if (publicMenu || section === "cliente") {
    return <CustomerMenu categories={categories} products={products} pricing={pricing} orders={customerOrders} members={customerMembers} table={customerTable} sessionId={customerSessionId} qrToken={new URLSearchParams(window.location.search).get("qrToken") || ""} sessionStatus={customerSessionStatus} waiterCall={customerWaiterCall} businessName={businessName} logoUrl={businessLogoUrl} onPlaceOrder={createGuestOrder} onCallWaiter={callWaiter} onRequestPayment={createGuestPaymentRequest} onGetPaymentRequest={getGuestPaymentRequest} orderError={customerError} theme={theme} showBack={!publicMenu} onToggleTheme={() => setTheme((current) => current === "dark" ? "light" : "dark")} onClose={() => {
      window.history.replaceState({}, "", "/");
      setSection("inicio");
    }} />;
  }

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
          {visibleNavigation.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.id}>
                {"group" in item && item.group && <div className="nav-caption">{item.group}</div>}
                <button
                  className={`nav-link ${section === item.id ? "active" : ""}`}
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
                    className={`topbar-navigation-item ${section === item.id ? "active" : ""}`}
                    aria-current={section === item.id ? "page" : undefined}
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
            <button className="icon-button fullscreen-toggle" aria-label={isFullscreen ? "Salir de pantalla completa" : "Abrir panel en pantalla completa"} title={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"} onClick={() => void toggleFullscreen()}>
              {isFullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
            <button className="icon-button theme-toggle" aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"} title={theme === "dark" ? "Modo claro" : "Modo oscuro"} onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}>
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <button className="icon-button notification-button" aria-label="Notificaciones">
              <Bell size={18} /><i />
            </button>
            <div className="topbar-divider" />
            <div className="date-label">{new Date().toLocaleDateString("es-MX", { day: "numeric", month: "long" })} <ChevronDown size={14} /></div>
          </div>
        </header>
        {fullscreenError && <p className="fullscreen-error" role="status">{fullscreenError}</p>}
        {section === "menu" && catalogError && <p className="page-content form-error" role="alert">{catalogError}</p>}
        {ordersError && ["pedidos", "salon"].includes(section) && <p className="page-content form-error" role="alert">{ordersError}</p>}

        {section === "inicio" && <Dashboard setSection={setSection} orders={orders} floors={restaurantFloors} />}
        {section === "salon" && <FloorPlan csrfToken={authStatus.csrfToken} editable={hasPermission("manage_floorplan")} orders={orders} floorOrderCounts={floorOrderCounts} canViewOrders={hasPermission("view_orders")} canManageOrders={hasPermission("manage_orders")} canManageSessions={canManageTableSessions} canViewPayments={hasPermission("view_payments")} canManagePayments={hasPermission("manage_payments")} onOpenPayments={openPaymentPanel} onPaymentReviewed={refreshOrders} onCreateOrder={openOrderComposer} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} />}
        {section === "pedidos" && <Orders csrfToken={authStatus.csrfToken} orders={orders} floors={restaurantFloors} categories={categories} products={products} pricing={pricing} initialTarget={orderTarget} onTargetUsed={() => setOrderTarget(null)} canManage={hasPermission("manage_orders")} canDeliver={hasPermission("deliver_orders")} canManageSessions={canManageTableSessions} onChangeStatus={changeOrderItemStatus} canViewPayments={hasPermission("view_payments")} onCreateOrder={createOrder} onOpenPayments={openPaymentPanel} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} onCloseSession={closeTableSession} onPaymentReviewed={refreshOrders} />}
        {section === "historial" && <OrderHistory csrfToken={authStatus.csrfToken} />}
        {section === "cocina" && <KitchenDashboard orders={orders} onChangeStatus={changeOrderItemStatus} canUpdate={hasPermission("manage_kitchen")} onScanCode={scanOrderItemQr} businessName={businessName} logoUrl={businessLogoUrl} paperWidth={receiptPaperWidth} />}
        {section === "cobros" && <PaymentDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_payments")} canManageOrders={hasPermission("manage_orders")} categories={categories} products={products} pricing={pricing} initialTarget={paymentTarget} />}
        {section === "facturas" && <ReceiptsArchive csrfToken={authStatus.csrfToken} />}
        {section === "menu" && <MenuManagement categories={categories} products={products} onAddCategory={addCategory} onAddProduct={addProduct} onEditProduct={editProduct} onDeleteProduct={deleteProduct} onToggleAvailability={toggleProductAvailability} onSaveDiscount={saveProductDiscount} onDeleteDiscount={deleteProductDiscount} onPreview={openCustomerMenu} canManage={hasPermission("manage_menu")} />}
        {section === "gastos" && <ExpensesDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_expenses")} isOwner={authStatus.isOwner} kind="expense" />}
        {section === "costos" && <ExpensesDashboard csrfToken={authStatus.csrfToken} canManage={hasPermission("manage_expenses")} isOwner={authStatus.isOwner} kind="cost" />}
        {section === "qr" && <FloorPlan csrfToken={authStatus.csrfToken} qrMode editable={hasPermission("manage_floorplan")} orders={orders} floorOrderCounts={floorOrderCounts} canViewOrders={hasPermission("view_orders")} canManageOrders={hasPermission("manage_orders")} canManageSessions={canManageTableSessions} canViewPayments={hasPermission("view_payments")} canManagePayments={hasPermission("manage_payments")} onOpenPayments={openPaymentPanel} onPaymentReviewed={refreshOrders} onCreateOrder={openOrderComposer} onApproveOrder={approveOrder} onReviewOrderItem={reviewOrderItem} onVoidOrder={voidOrder} />}
        {section === "negocio" && <BusinessSettings csrfToken={authStatus.csrfToken} lanEnabled={authStatus.lanEnabled} lanUrl={authStatus.lanUrl} httpsEnabled={authStatus.https} canEditBusiness={hasPermission("manage_business")} onCurrencySettingsChange={setCurrencySettings} onBusinessNameChange={setBusinessName} onBusinessLogoChange={setBusinessLogoUrl} onPrintSettingsChange={setReceiptPaperWidth} onLogout={async () => {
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
