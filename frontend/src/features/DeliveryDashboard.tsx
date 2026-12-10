import { useEffect, useState, type FormEvent } from "react";
import { Bike, Check, Clock3, MapPin, PackageCheck, Save, Truck, X } from "lucide-react";
import DeliveryMap, { type MapPoint } from "./DeliveryMap";

type Settings = {
  enabled: boolean;
  configured: boolean;
  restaurantLatitude: number | null;
  restaurantLongitude: number | null;
  baseFee: number;
  feePerKm: number;
  minimumFee: number;
  maxDistanceKm: number;
  pickupTimeoutMinutes: number;
  offerRadiusKm: number;
  offerRadiusStepKm: number;
  offerBatchSize: number;
  offerTimeoutSeconds: number;
};

type Delivery = {
  id: string;
  reference: string;
  customerName: string;
  customerPhone: string;
  address: string;
  landmark: string;
  latitude: number;
  longitude: number;
  items: { name: string; quantity: number }[];
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  deliveryFee: number;
  total: number;
  distanceKm: number;
  paymentMethod: "cash" | "sinpe";
  paymentStatus: "pending" | "paid";
  status: string;
  createdAt: string;
  pickupDeadline: string | null;
  driver: { name: string; phone: string } | null;
};

type Driver = {
  id: number;
  name: string;
  phone: string;
  email: string;
  vehicle: "motorcycle" | "bicycle" | "car";
  plate: string;
  status: "pending" | "approved" | "rejected";
  available: boolean;
  createdAt: string;
  locationUpdatedAt: string | null;
};

type DashboardData = { settings: Settings; orders: Delivery[]; drivers: Driver[] };
type Tab = "orders" | "drivers" | "settings";

function money(amount: number) {
  return new Intl.NumberFormat("es-CR", { style: "currency", currency: "CRC", maximumFractionDigits: 0 }).format(amount);
}

async function request<T>(path: string, method: "GET" | "PATCH", csrfToken: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      "X-CSRFToken": csrfToken,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || "No se pudo completar la solicitud.");
  return result;
}

const statusNames: Record<string, string> = {
  received: "Recibido",
  preparing: "Preparando",
  ready: "Buscando repartidor",
  assigned: "Repartidor asignado",
  picked_up: "En camino",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

const vehicleNames = { motorcycle: "Motocicleta", bicycle: "Bicicleta", car: "Automóvil" };

export default function DeliveryDashboard({ csrfToken }: { csrfToken: string }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [tab, setTab] = useState<Tab>("orders");
  const [form, setForm] = useState<Settings | null>(null);
  const [mapPoint, setMapPoint] = useState<MapPoint | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    const result = await request<DashboardData>("/api/delivery/admin/", "GET", csrfToken);
    setData(result);
    setForm((current) => current ?? result.settings);
    setMapPoint((current) => current ?? (
      result.settings.restaurantLatitude != null && result.settings.restaurantLongitude != null
        ? { latitude: result.settings.restaurantLatitude, longitude: result.settings.restaurantLongitude }
        : null
    ));
    setLoading(false);
  };

  useEffect(() => {
    let active = true;
    request<DashboardData>("/api/delivery/admin/", "GET", csrfToken)
      .then((result) => {
        if (!active) return;
        setData(result);
        setForm(result.settings);
        setMapPoint(
          result.settings.restaurantLatitude != null && result.settings.restaurantLongitude != null
            ? { latitude: result.settings.restaurantLatitude, longitude: result.settings.restaurantLongitude }
            : null,
        );
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "No se pudo cargar delivery.");
      })
      .finally(() => { if (active) setLoading(false); });
    const timer = window.setInterval(() => {
      if (active) void load().catch((requestError: unknown) => {
        setError(requestError instanceof Error ? requestError.message : "No se pudieron actualizar los pedidos.");
      });
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [csrfToken]);

  const runAction = async (body: unknown, successMessage: string) => {
    setError("");
    setNotice("");
    try {
      await request("/api/delivery/admin/", "PATCH", csrfToken, body);
      setNotice(successMessage);
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar el cambio.");
    }
  };

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form || !mapPoint) {
      setError("Marca en el mapa la ubicación del restaurante.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await request<{ settings: Settings }>("/api/delivery/admin/", "PATCH", csrfToken, {
        action: "settings",
        ...form,
        restaurantLatitude: mapPoint.latitude,
        restaurantLongitude: mapPoint.longitude,
      });
      setForm(result.settings);
      setNotice("Configuración de delivery guardada.");
      await load();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar la configuración.");
    } finally {
      setSaving(false);
    }
  };

  const updateForm = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setForm((current) => current ? { ...current, [key]: value } : current);
  };

  const center: MapPoint = mapPoint ?? { latitude: 8.639, longitude: -83.166 };

  return <section className="page-content delivery-admin-page">
    <header className="delivery-admin-heading"><div><span className="delivery-eyebrow">VENTAS A DOMICILIO</span><h1>Delivery</h1><p>Pedidos web, repartidores y configuración de entregas.</p></div><div className="delivery-admin-heading-actions"><a className="button button-light button-small" href="/tienda" target="_blank" rel="noreferrer">Ver tienda</a><a className="button button-light button-small" href="/repartidor" target="_blank" rel="noreferrer">Ver portal</a><span className={`delivery-admin-status ${data?.settings.enabled ? "on" : ""}`}><i />{data?.settings.enabled ? "Servicio activo" : "Servicio apagado"}</span></div></header>
    {error && <p className="delivery-alert" role="alert">{error}</p>}
    {notice && <p className="delivery-success-note" role="status">{notice}</p>}
    {!data?.settings.configured && <p className="delivery-config-warning" role="status">Configura la ubicación del restaurante y agrega OPENROUTESERVICE_API_KEY como secreto del servidor para activar rutas y checkout.</p>}
    <nav className="delivery-admin-tabs" aria-label="Administrar delivery">
      <button type="button" className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}><Truck size={15} /> Pedidos <b>{data?.orders.filter((order) => !["delivered", "cancelled"].includes(order.status)).length ?? 0}</b></button>
      <button type="button" className={tab === "drivers" ? "active" : ""} onClick={() => setTab("drivers")}><Bike size={15} /> Repartidores <b>{data?.drivers.filter((driver) => driver.status === "pending").length ?? 0}</b></button>
      <button type="button" className={tab === "settings" ? "active" : ""} onClick={() => setTab("settings")}><Save size={15} /> Ajustes</button>
    </nav>
    {loading && <p className="delivery-loading">Cargando delivery…</p>}
    {!loading && tab === "orders" && <div className="delivery-admin-orders">
      {!data?.orders.length && <div className="delivery-admin-empty"><PackageCheck size={26} /><strong>Aún no hay pedidos a domicilio</strong><span>Los nuevos pedidos de la tienda aparecerán aquí.</span></div>}
      {data?.orders.map((order) => <article className="delivery-admin-order" key={order.id}>
        <header><div><span className="delivery-eyebrow">{order.reference}</span><h2>{order.customerName}</h2><small>{new Date(order.createdAt).toLocaleString("es-CR")}</small></div><span className={`delivery-order-status ${order.status}`}>{statusNames[order.status] ?? order.status}</span></header>
        <div className="delivery-admin-order-body">
          <div className="delivery-admin-order-info">
            <p><MapPin size={14} /><span><strong>{order.address}</strong>{order.landmark && <small>{order.landmark}</small>}<a href={`https://www.openstreetmap.org/?mlat=${order.latitude}&mlon=${order.longitude}#map=16/${order.latitude}/${order.longitude}`} target="_blank" rel="noreferrer">Ver ubicación en mapa</a></span></p>
            <p><Truck size={14} /><span>{order.distanceKm.toFixed(1)} km · {order.driver ? `${order.driver.name} · ${order.driver.phone}` : "Sin repartidor asignado"}</span></p>
            {order.pickupDeadline && <p><Clock3 size={14} /><span>Recoger antes de {new Date(order.pickupDeadline).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" })}</span></p>}
            <div className="delivery-admin-items">{order.items.map((item, index) => <span key={`${item.name}-${index}`}>{item.quantity}× {item.name}</span>)}</div>
          </div>
          <div className="delivery-admin-order-total"><span>{order.paymentMethod === "cash" ? "Efectivo" : "SINPE"} · {order.paymentStatus === "paid" ? "confirmado" : "pendiente"}</span><strong>{money(order.total)}</strong><small>Entrega {money(order.deliveryFee)}</small></div>
        </div>
        <footer className="delivery-admin-order-actions">
          {order.status === "received" && <button type="button" className="button button-light" onClick={() => void runAction({ action: "order_status", orderId: order.id, status: "preparing" }, "Pedido marcado en preparación.")}>Preparar</button>}
          {order.status === "preparing" && <button type="button" className="button button-dark" onClick={() => void runAction({ action: "order_status", orderId: order.id, status: "ready" }, "Pedido listo; se enviaron ofertas a repartidores.")}>Listo para recoger</button>}
          {order.paymentStatus === "pending" && <button type="button" className="button button-light" onClick={() => void runAction({ action: "order_status", orderId: order.id, status: "payment_paid" }, "Pago marcado como confirmado.")}>Confirmar pago</button>}
          {!["delivered", "cancelled"].includes(order.status) && <button type="button" className="button button-danger" onClick={() => void runAction({ action: "order_status", orderId: order.id, status: "cancelled" }, "Pedido cancelado; cupo diario liberado.")}><X size={14} /> Cancelar</button>}
        </footer>
      </article>)}
    </div>}
    {!loading && tab === "drivers" && <div className="delivery-driver-list">
      {!data?.drivers.length && <div className="delivery-admin-empty"><Bike size={26} /><strong>No hay solicitudes todavía</strong><span>Las personas que se registren aparecerán aquí para revisión.</span></div>}
      {data?.drivers.map((driver) => <article className="delivery-driver-admin-card" key={driver.id}>
        <div className="delivery-driver-avatar"><Bike size={18} /></div>
        <div className="delivery-driver-admin-copy"><strong>{driver.name}</strong><span>{vehicleNames[driver.vehicle]}{driver.plate ? ` · ${driver.plate}` : ""}</span><a href={`mailto:${driver.email}`}>{driver.email}</a><a href={`tel:${driver.phone}`}>{driver.phone}</a><small>Registro: {new Date(driver.createdAt).toLocaleDateString("es-CR")}</small></div>
        <span className={`delivery-driver-status ${driver.status}`}>{driver.status === "pending" ? "Pendiente" : driver.status === "approved" ? "Aprobado" : "Rechazado"}</span>
        {driver.status === "pending" && <div className="delivery-driver-review"><button className="button button-dark" type="button" onClick={() => void runAction({ action: "review_driver", driverId: driver.id, status: "approved" }, "Repartidor aprobado.")}><Check size={14} /> Aprobar</button><button className="button button-light" type="button" onClick={() => void runAction({ action: "review_driver", driverId: driver.id, status: "rejected" }, "Solicitud rechazada.")}>Rechazar</button></div>}
        {driver.status === "approved" && <span className={`delivery-driver-online ${driver.available ? "on" : ""}`}><i />{driver.available ? "Disponible" : "Desconectado"}</span>}
      </article>)}
      <p className="rider-privacy-note">La verificación de identidad y documentos se realiza presencialmente. No se almacenan imágenes de documentos.</p>
    </div>}
    {!loading && tab === "settings" && form && data && <form className="delivery-settings-form" onSubmit={(event) => void saveSettings(event)}>
      <header><div><h2>Ajustes de entrega</h2><p>El checkout solo se habilita cuando la ubicación, las tarifas y las rutas están configuradas.</p></div><label className="delivery-enabled-toggle"><input type="checkbox" checked={form.enabled} onChange={(event) => updateForm("enabled", event.target.checked)} /><span>Habilitar tienda</span></label></header>
      <div className="delivery-settings-grid">
        <label>Tarifa base (CRC)<input type="number" min="0" step="1" value={form.baseFee} onChange={(event) => updateForm("baseFee", Number(event.target.value))} required /></label>
        <label>Costo por kilómetro (CRC)<input type="number" min="0" step="1" value={form.feePerKm} onChange={(event) => updateForm("feePerKm", Number(event.target.value))} required /></label>
        <label>Tarifa mínima (CRC)<input type="number" min="0" step="1" value={form.minimumFee} onChange={(event) => updateForm("minimumFee", Number(event.target.value))} required /></label>
        <label>Distancia máxima (km)<input type="number" min="1" step="0.5" value={form.maxDistanceKm} onChange={(event) => updateForm("maxDistanceKm", Number(event.target.value))} required /></label>
        <label>Minutos para llegar a recoger<input type="number" min="1" max="120" value={form.pickupTimeoutMinutes} onChange={(event) => updateForm("pickupTimeoutMinutes", Number(event.target.value))} required /></label>
        <label>Radio inicial de ofertas (km)<input type="number" min="1" step="0.5" value={form.offerRadiusKm} onChange={(event) => updateForm("offerRadiusKm", Number(event.target.value))} required /></label>
        <label>Ampliación del radio (km)<input type="number" min="1" step="0.5" value={form.offerRadiusStepKm} onChange={(event) => updateForm("offerRadiusStepKm", Number(event.target.value))} required /></label>
        <label>Repartidores por oferta simultánea<input type="number" min="1" max="10" value={form.offerBatchSize} onChange={(event) => updateForm("offerBatchSize", Number(event.target.value))} required /></label>
        <label>Segundos para aceptar<input type="number" min="15" max="300" value={form.offerTimeoutSeconds} onChange={(event) => updateForm("offerTimeoutSeconds", Number(event.target.value))} required /></label>
      </div>
      <div className="delivery-settings-map-heading"><MapPin size={15} /><strong>Ubicación del restaurante</strong><span>Haz clic en el mapa para fijar el punto de salida.</span></div>
      <DeliveryMap center={center} point={mapPoint} onSelect={setMapPoint} />
      {mapPoint && <small className="delivery-coordinates">{mapPoint.latitude.toFixed(6)}, {mapPoint.longitude.toFixed(6)}</small>}
      <footer><span>Ruta por carretera: {data.settings.configured ? "configurada" : "falta la clave secreta OPENROUTESERVICE_API_KEY en el servidor"}.</span><button className="button button-dark" type="submit" disabled={saving}>{saving ? "Guardando…" : "Guardar ajustes"} <Save size={15} /></button></footer>
    </form>}
  </section>;
}
