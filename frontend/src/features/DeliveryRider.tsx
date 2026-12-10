import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Bike, Check, Clock3, LogOut, MapPin, Navigation, UserRound } from "lucide-react";
import DeliveryMap, { type MapPoint } from "./DeliveryMap";

type Driver = {
  id: number;
  name: string;
  phone: string;
  vehicle: "motorcycle" | "bicycle" | "car";
  plate: string;
  available: boolean;
  latitude: number | null;
  longitude: number | null;
};

type RiderOrder = {
  id: string;
  reference: string;
  customerName: string;
  customerPhone: string;
  address: string;
  landmark: string;
  latitude: number;
  longitude: number;
  items: { name: string; quantity: number }[];
  total: number;
  paymentMethod: "cash" | "sinpe";
  status: string;
  pickupDeadline: string | null;
};

type Offer = { id: number; distanceKm: number; expiresAt: string; order: RiderOrder };
type Presence = { driver: Driver; offers: Offer[]; activeOrder: RiderOrder | null };

function money(amount: number) {
  return new Intl.NumberFormat("es-CR", { style: "currency", currency: "CRC", maximumFractionDigits: 0 }).format(amount);
}

async function request<T>(path: string, method = "GET", body?: unknown, csrfToken = ""): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(csrfToken ? { "X-CSRFToken": csrfToken } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(result.error || "No se pudo completar la solicitud.");
  return result;
}

const vehicleNames = { motorcycle: "Motocicleta", bicycle: "Bicicleta", car: "Automóvil" };

export default function DeliveryRider() {
  const [csrfToken, setCsrfToken] = useState("");
  const [driver, setDriver] = useState<Driver | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [activeOrder, setActiveOrder] = useState<RiderOrder | null>(null);
  const [isRegistering, setIsRegistering] = useState(false);
  const [pendingRegistration, setPendingRegistration] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [registration, setRegistration] = useState({
    name: "",
    phone: "",
    vehicle: "motorcycle" as Driver["vehicle"],
    plate: "",
    password: "",
  });

  const refreshPresence = useCallback(async () => {
    const result = await request<Presence>("/api/delivery/drivers/presence/");
    setDriver(result.driver);
    setOffers(result.offers);
    setActiveOrder(result.activeOrder);
  }, []);

  useEffect(() => {
    let active = true;
    request<{ csrfToken: string }>("/api/guest/csrf/").then(async (csrf) => {
      if (!active) return;
      setCsrfToken(csrf.csrfToken);
      try {
        const status = await request<{ authenticated: boolean; driver?: Driver }>("/api/delivery/drivers/status/");
        if (active && status.authenticated && status.driver) {
          setDriver(status.driver);
          await refreshPresence();
        }
      } catch {
        if (active) setDriver(null);
      }
    }).catch((requestError: unknown) => {
      if (active) setError(requestError instanceof Error ? requestError.message : "No se pudo iniciar el portal.");
    });
    return () => { active = false; };
  }, [refreshPresence]);

  useEffect(() => {
    if (!driver) return;
    const timer = window.setInterval(() => {
      void refreshPresence().catch((requestError: unknown) => {
        setError(requestError instanceof Error ? requestError.message : "No se pudieron actualizar los viajes.");
      });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [driver?.id, refreshPresence]);

  useEffect(() => {
    if (!driver || (!driver.available && !activeOrder)) return;
    if (!navigator.geolocation) {
      setError("Este teléfono no ofrece geolocalización. Usa un navegador móvil compatible.");
      return;
    }
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        void request("/api/delivery/drivers/location/", "POST", {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        }, csrfToken).catch((requestError: unknown) => {
          setError(requestError instanceof Error ? requestError.message : "No se pudo enviar la ubicación.");
        });
      },
      () => setError("Activa el permiso de ubicación para recibir ofertas y navegar al destino."),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [activeOrder, csrfToken, driver?.available, driver?.id]);

  const getCurrentLocation = () => new Promise<GeolocationPosition>((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Este teléfono no ofrece geolocalización."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error("Permite el acceso a la ubicación para ponerte disponible.")), {
      enableHighAccuracy: true,
      timeout: 15000,
    });
  });

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await request<{ driver: Driver }>("/api/delivery/drivers/login/", "POST", { email, password }, csrfToken);
      setDriver(result.driver);
      setPassword("");
      await refreshPresence();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo iniciar sesión.");
    } finally {
      setBusy(false);
    }
  };

  const submitRegistration = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await request<{ message: string }>("/api/delivery/drivers/register/", "POST", {
        ...registration,
        email,
      }, csrfToken);
      setNotice(result.message);
      setPendingRegistration(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo enviar el registro.");
    } finally {
      setBusy(false);
    }
  };

  const toggleAvailability = async () => {
    if (!driver || busy) return;
    setBusy(true);
    setError("");
    try {
      if (!driver.available) {
        const position = await getCurrentLocation();
        await request("/api/delivery/drivers/location/", "POST", {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
        }, csrfToken);
      }
      const result = await request<{ driver: Driver }>(
        "/api/delivery/drivers/presence/",
        "POST",
        { available: !driver.available },
        csrfToken,
      );
      setDriver(result.driver);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cambiar la disponibilidad.");
    } finally {
      setBusy(false);
    }
  };

  const respondToOffer = async (offer: Offer, action: "accept" | "decline") => {
    setBusy(true);
    setError("");
    try {
      await request(`/api/delivery/drivers/offers/${offer.id}/`, "POST", { action }, csrfToken);
      await refreshPresence();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "La oferta ya no está disponible.");
      await refreshPresence().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const updateOrder = async (order: RiderOrder, action: "picked_up" | "delivered") => {
    setBusy(true);
    setError("");
    try {
      await request(`/api/delivery/drivers/orders/${order.id}/`, "POST", { action }, csrfToken);
      await refreshPresence();
      if (action === "delivered") setNotice("¡Entrega registrada! Gracias por completar el viaje.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo actualizar el viaje.");
    } finally {
      setBusy(false);
    }
  };

  const logoutDriver = async () => {
    setBusy(true);
    try {
      await request("/api/delivery/drivers/logout/", "POST", {}, csrfToken);
      setDriver(null);
      setOffers([]);
      setActiveOrder(null);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cerrar sesión.");
    } finally {
      setBusy(false);
    }
  };

  const orderCard = (order: RiderOrder, offer?: Offer) => {
    const destination: MapPoint = { latitude: order.latitude, longitude: order.longitude };
    const origin = driver?.latitude != null && driver.longitude != null
      ? `${driver.latitude}%2C${driver.longitude}`
      : `${order.latitude}%2C${order.longitude}`;
    const mapUrl = `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${origin}%3B${order.latitude}%2C${order.longitude}`;
    return <article className="rider-order-card" key={order.id}>
      <header><span className="delivery-eyebrow">{offer ? "NUEVA OFERTA" : "VIAJE ACTIVO"}</span><strong>{order.reference}</strong></header>
      {offer && <p className="rider-offer-distance"><MapPin size={14} /> A {offer.distanceKm.toFixed(1)} km del restaurante · vence {new Date(offer.expiresAt).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" })}</p>}
      <div className="rider-order-customer"><UserRound size={16} /><div><strong>{order.customerName}</strong><a href={`tel:${order.customerPhone}`}>{order.customerPhone}</a></div></div>
      <div className="rider-order-address"><MapPin size={16} /><div><strong>{order.address}</strong>{order.landmark && <small>{order.landmark}</small>}</div></div>
      <DeliveryMap center={destination} point={destination} />
      <a className="rider-navigation-link" href={mapUrl} target="_blank" rel="noreferrer"><Navigation size={15} /> Abrir ruta en el mapa</a>
      <div className="rider-order-items">{order.items.map((item, index) => <span key={`${item.name}-${index}`}>{item.quantity}× {item.name}</span>)}</div>
      <div className="rider-payment-line"><span>Cobrar al entregar · {order.paymentMethod === "cash" ? "Efectivo" : "SINPE"}</span><strong>{money(order.total)}</strong></div>
      {offer
        ? <div className="rider-offer-actions"><button type="button" className="button button-light" onClick={() => void respondToOffer(offer, "decline")} disabled={busy}>Rechazar</button><button type="button" className="button button-dark" onClick={() => void respondToOffer(offer, "accept")} disabled={busy}>Aceptar viaje <Check size={15} /></button></div>
        : <div className="rider-active-actions">
          {order.status === "assigned" && <><p><Clock3 size={14} /> Llega a recoger antes de {order.pickupDeadline ? new Date(order.pickupDeadline).toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" }) : "la hora indicada"}.</p><button className="button button-dark" type="button" disabled={busy} onClick={() => void updateOrder(order, "picked_up")}>Pedido recogido <Check size={15} /></button></>}
          {order.status === "picked_up" && <button className="button button-dark" type="button" disabled={busy} onClick={() => void updateOrder(order, "delivered")}>Confirmar entrega <Check size={15} /></button>}
        </div>}
    </article>;
  };

  return <main className="rider-app-shell">
    <header className="rider-app-header"><a href="/repartidor"><span className="rider-logo"><Bike size={21} /></span><strong>Mesa <i>repartidores</i></strong></a>{driver && <button type="button" onClick={() => void logoutDriver()} disabled={busy}><LogOut size={15} /> Salir</button>}</header>
    {error && <p className="delivery-alert" role="alert">{error}</p>}
    {notice && <p className="delivery-success-note" role="status">{notice}</p>}
    {!driver ? pendingRegistration
      ? <section className="rider-login-card"><span className="rider-login-icon"><Check size={24} /></span><h1>Registro recibido</h1><p>{notice} Podrás iniciar sesión cuando el restaurante apruebe tu cuenta.</p><button className="button button-light" type="button" onClick={() => { setPendingRegistration(false); setIsRegistering(false); setNotice(""); }}>Volver al inicio</button></section>
      : <section className="rider-login-card">
        <span className="delivery-eyebrow">REPARTO LOCAL · GOLFITO</span>
        <h1>{isRegistering ? "Solicita unirte" : "Conduce con nosotros"}</h1>
        <p>Regístrate para recibir ofertas de entrega del restaurante. La cuenta requiere aprobación.</p>
        <form onSubmit={(event) => void (isRegistering ? submitRegistration(event) : submitLogin(event))}>
          {isRegistering && <>
            <label>Nombre completo<input value={registration.name} onChange={(event) => setRegistration({ ...registration, name: event.target.value })} required maxLength={120} /></label>
            <label>Teléfono<input type="tel" value={registration.phone} onChange={(event) => setRegistration({ ...registration, phone: event.target.value })} required minLength={8} maxLength={32} /></label>
            <label>Vehículo<select value={registration.vehicle} onChange={(event) => setRegistration({ ...registration, vehicle: event.target.value as Driver["vehicle"] })}><option value="motorcycle">Motocicleta</option><option value="bicycle">Bicicleta</option><option value="car">Automóvil</option></select></label>
            {registration.vehicle !== "bicycle" && <label>Placa<input value={registration.plate} onChange={(event) => setRegistration({ ...registration, plate: event.target.value })} maxLength={16} /></label>}
            <p className="rider-privacy-note">Verificamos la identidad y documentos presencialmente; no guardamos imágenes de tus documentos.</p>
          </>}
          <label>Correo electrónico<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} /></label>
          <label>Contraseña<input type="password" autoComplete={isRegistering ? "new-password" : "current-password"} value={isRegistering ? registration.password : password} onChange={(event) => isRegistering ? setRegistration({ ...registration, password: event.target.value }) : setPassword(event.target.value)} required minLength={isRegistering ? 12 : undefined} /></label>
          <button className="button button-dark" type="submit" disabled={busy}>{busy ? "Procesando…" : isRegistering ? "Enviar solicitud" : "Iniciar sesión"} <ArrowRightIcon /></button>
        </form>
        <button className="rider-mode-toggle" type="button" onClick={() => { setIsRegistering((current) => !current); setError(""); }}>{isRegistering ? "Ya tengo cuenta · Iniciar sesión" : "¿Primera vez? Solicitar registro"}</button>
      </section>
      : <section className="rider-workspace">
        <div className="rider-welcome"><div><span className="delivery-eyebrow">PORTAL DE REPARTO</span><h1>Hola, {driver.name.split(" ")[0]}.</h1><p>{vehicleNames[driver.vehicle]}{driver.plate ? ` · ${driver.plate}` : ""}</p></div><button className={`rider-availability ${driver.available ? "on" : ""}`} type="button" onClick={() => void toggleAvailability()} disabled={busy || Boolean(activeOrder)}><i />{driver.available ? "Disponible" : "Desconectado"}</button></div>
        <p className="rider-location-note"><MapPin size={14} /> Tu ubicación se comparte únicamente al estar disponible o durante un viaje.</p>
        {activeOrder && orderCard(activeOrder)}
        {!activeOrder && driver.available && offers.map((offer) => orderCard(offer.order, offer))}
        {!activeOrder && !offers.length && <div className="rider-waiting-card"><span><Bike size={22} /></span><strong>{driver.available ? "Esperando ofertas cerca de ti" : "Conéctate para recibir viajes"}</strong><p>{driver.available ? "Mantén el portal abierto y la ubicación del teléfono activa." : "Al conectarte, se compartirán tus coordenadas para asignar pedidos cercanos."}</p></div>}
      </section>}
  </main>;
}

function ArrowRightIcon() {
  return <span aria-hidden="true">→</span>;
}
