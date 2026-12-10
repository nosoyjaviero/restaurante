import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowRight, MapPin, Minus, Plus, ShoppingBag, Store } from "lucide-react";
import type { FeeSettings, MenuCategory, MenuProduct } from "./models";
import DeliveryMap, { type MapPoint } from "./DeliveryMap";

type DeliveryConfig = {
  enabled: boolean;
  configured: boolean;
  restaurantLatitude: number | null;
  restaurantLongitude: number | null;
  maxDistanceKm: number;
};

type DeliveryQuote = { distanceKm: number; deliveryFee: number };
type StoreOrderResponse = {
  order: { reference: string; total: number };
  trackingToken: string;
};

type TrackedOrder = {
  reference: string;
  status: string;
  total: number;
  items: { name: string; quantity: number }[];
  createdAt: string;
};

function money(amount: number) {
  return new Intl.NumberFormat("es-CR", { style: "currency", currency: "CRC", maximumFractionDigits: 0 }).format(amount);
}

async function jsonRequest<T>(path: string, method = "GET", body?: unknown, csrfToken = ""): Promise<T> {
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

export default function DeliveryStore() {
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [products, setProducts] = useState<MenuProduct[]>([]);
  const [pricing, setPricing] = useState<FeeSettings | null>(null);
  const [delivery, setDelivery] = useState<DeliveryConfig | null>(null);
  const [csrfToken, setCsrfToken] = useState("");
  const [categoryId, setCategoryId] = useState("all");
  const [cart, setCart] = useState<Record<string, number>>({});
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [address, setAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "sinpe">("cash");
  const [point, setPoint] = useState<MapPoint | null>(null);
  const [quote, setQuote] = useState<DeliveryQuote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [success, setSuccess] = useState<StoreOrderResponse | null>(null);
  const [trackedOrder, setTrackedOrder] = useState<TrackedOrder | null>(null);
  const [trackingError, setTrackingError] = useState("");
  const trackingToken = new URLSearchParams(window.location.search).get("seguimiento");

  useEffect(() => {
    let active = true;
    Promise.all([
      jsonRequest<{ categories: MenuCategory[]; products: MenuProduct[]; pricing: FeeSettings }>("/api/menu/"),
      jsonRequest<{ delivery: DeliveryConfig }>("/api/delivery/public-settings/"),
      jsonRequest<{ csrfToken: string }>("/api/guest/csrf/"),
    ]).then(([catalog, settings, csrf]) => {
      if (!active) return;
      setCategories(catalog.categories);
      setProducts(catalog.products);
      setPricing(catalog.pricing);
      setDelivery(settings.delivery);
      setCsrfToken(csrf.csrfToken);
    }).catch((requestError: unknown) => {
      if (active) setError(requestError instanceof Error ? requestError.message : "No se pudo cargar la tienda.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!trackingToken) return;
    let active = true;
    const loadTracking = () => jsonRequest<{ order: TrackedOrder }>(
      `/api/delivery/orders/track/${encodeURIComponent(trackingToken)}/`,
    ).then((result) => {
      if (active) {
        setTrackedOrder(result.order);
        setTrackingError("");
      }
    }).catch((requestError: unknown) => {
      if (active) setTrackingError(requestError instanceof Error ? requestError.message : "No se pudo consultar el pedido.");
    });
    void loadTracking();
    const timer = window.setInterval(() => void loadTracking(), 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [trackingToken]);

  useEffect(() => {
    if (!point || !delivery?.enabled) {
      setQuote(null);
      setQuoteError("");
      return;
    }
    let active = true;
    setQuoting(true);
    setQuote(null);
    setQuoteError("");
    const timer = window.setTimeout(() => {
      void jsonRequest<DeliveryQuote>("/api/delivery/quote/", "POST", point, csrfToken)
        .then((result) => { if (active) setQuote(result); })
        .catch((requestError: unknown) => {
          if (active) setQuoteError(requestError instanceof Error ? requestError.message : "No se pudo calcular la tarifa.");
        })
        .finally(() => { if (active) setQuoting(false); });
    }, 1000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [csrfToken, delivery?.enabled, point]);

  const filteredProducts = useMemo(
    () => products.filter((product) => categoryId === "all" || product.categoryId === categoryId),
    [categoryId, products],
  );
  const lines = useMemo(
    () => Object.entries(cart).flatMap(([id, quantity]) => {
      const product = products.find((candidate) => candidate.id === id);
      return product ? [{ product, quantity }] : [];
    }),
    [cart, products],
  );
  const subtotal = lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  const taxAmount = pricing?.taxEnabled
    ? Math.round((subtotal + (quote?.deliveryFee ?? 0)) * pricing.taxRate) / 100
    : 0;
  const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0);

  const addOne = (product: MenuProduct) => {
    if (!product.available) return;
    setCart((current) => {
      const quantity = current[product.id] ?? 0;
      if (product.dailyLimit != null && quantity >= (product.dailyRemaining ?? 0)) return current;
      return { ...current, [product.id]: quantity + 1 };
    });
  };
  const removeOne = (productId: string) => setCart((current) => {
    const quantity = current[productId] ?? 0;
    if (quantity <= 1) {
      const next = { ...current };
      delete next[productId];
      return next;
    }
    return { ...current, [productId]: quantity - 1 };
  });

  const submitOrder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    if (!delivery?.enabled) {
      setError("El delivery aún no está habilitado por el restaurante.");
      return;
    }
    if (!point || !quote) {
      setError("Marca en el mapa el punto de entrega.");
      return;
    }
    if (!lines.length || sending) return;
    setSending(true);
    try {
      const result = await jsonRequest<StoreOrderResponse>(
        "/api/delivery/orders/",
        "POST",
        {
          customerName,
          customerPhone,
          address,
          landmark,
          latitude: point.latitude,
          longitude: point.longitude,
          paymentMethod,
          items: lines.map(({ product, quantity }) => ({ productId: product.id, quantity })),
        },
        csrfToken,
      );
      setSuccess(result);
      setCart({});
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo registrar el pedido.");
    } finally {
      setSending(false);
    }
  };

  const mapCenter = delivery?.restaurantLatitude != null && delivery.restaurantLongitude != null
    ? { latitude: delivery.restaurantLatitude, longitude: delivery.restaurantLongitude }
    : { latitude: 8.639, longitude: -83.166 };

  if (trackingToken) {
    const statusNames: Record<string, string> = {
      received: "Recibido por el restaurante",
      preparing: "En preparación",
      ready: "Listo; buscando repartidor",
      assigned: "Repartidor asignado",
      picked_up: "En camino a tu dirección",
      delivered: "Entregado",
      cancelled: "Cancelado",
    };
    return <main className="delivery-public-shell">
      <header className="delivery-store-header"><a href="/tienda" className="delivery-store-brand"><span><Store size={20} /></span><strong>Casa Oliva <i>delivery</i></strong></a></header>
      <section className="delivery-success-card">
        <span className="delivery-success-icon"><ShoppingBag size={24} /></span>
        <span className="delivery-eyebrow">SEGUIMIENTO DEL PEDIDO</span>
        {trackedOrder ? <>
          <h1>{trackedOrder.reference}</h1>
          <p>Estado actual: <strong>{statusNames[trackedOrder.status] ?? trackedOrder.status}</strong></p>
          <div className="delivery-tracking-token">{trackedOrder.items.map((item, index) => <span key={`${item.name}-${index}`}>{item.quantity}× {item.name}</span>)}<strong>Total {money(trackedOrder.total)}</strong></div>
          <small className="delivery-payment-disclaimer">Esta página se actualiza automáticamente cada 15 segundos.</small>
        </> : <p>{trackingError || "Buscando tu pedido…"}</p>}
        <a className="button button-light" href="/tienda">Volver a la tienda</a>
      </section>
    </main>;
  }

  if (success) {
    return <main className="delivery-public-shell">
      <section className="delivery-success-card">
        <span className="delivery-success-icon"><ShoppingBag size={24} /></span>
        <span className="delivery-eyebrow">PEDIDO RECIBIDO</span>
        <h1>Gracias, {customerName}.</h1>
        <p>Tu pedido <strong>{success.order.reference}</strong> quedó registrado. Pagarás al recibirlo por {paymentMethod === "cash" ? "efectivo" : "SINPE Móvil"}.</p>
        <div className="delivery-tracking-token">Código de seguimiento <strong>{success.trackingToken}</strong></div>
        <a className="button button-dark" href={`/tienda?seguimiento=${success.trackingToken}`}>Ver estado del pedido <ArrowRight size={16} /></a>
      </section>
    </main>;
  }

  return <main className="delivery-public-shell">
    <header className="delivery-store-header">
      <a href="/tienda" className="delivery-store-brand"><span><Store size={20} /></span><strong>Casa Oliva <i>delivery</i></strong></a>
      <a href="#checkout" className="delivery-store-cart"><ShoppingBag size={16} /> Mi pedido <b>{itemCount}</b></a>
    </header>
    <section className="delivery-store-hero">
      <span className="delivery-eyebrow">GOLFITO · HECHO CON CARIÑO</span>
      <h1>Tu mesa, en casa.</h1>
      <p>Elige tus favoritos y te los llevamos recién preparados.</p>
      {delivery && !delivery.enabled && <div className="delivery-unconfigured-notice" role="status">Estamos preparando el servicio de entregas. Pronto podrás ordenar en línea.</div>}
    </section>
    {error && <p className="delivery-alert" role="alert">{error}</p>}
    {loading ? <p className="delivery-loading">Cargando el menú…</p> : <>
      <nav className="delivery-categories" aria-label="Categorías del menú">
        <button type="button" className={categoryId === "all" ? "active" : ""} onClick={() => setCategoryId("all")}>Todo</button>
        {categories.map((category) => <button
          type="button"
          key={category.id}
          className={categoryId === category.id ? "active" : ""}
          onClick={() => setCategoryId(category.id)}
        >{category.name}</button>)}
      </nav>
      <div className="delivery-store-layout">
        <section className="delivery-product-grid" aria-label="Productos disponibles">
          {filteredProducts.map((product) => <article className={`delivery-product-card ${product.available ? "" : "off"}`} key={product.id}>
            <div className="delivery-product-photo">
              {product.imageUrl ? <img src={product.imageUrl} alt="" /> : <span>{product.emoji}</span>}
              {!product.available && <b>Agotado hoy</b>}
            </div>
            <div className="delivery-product-copy">
              <span>{categories.find((category) => category.id === product.categoryId)?.name}</span>
              <h2>{product.name}</h2>
              <p>{product.description}</p>
              <footer><strong>{money(product.price)}</strong><button type="button" disabled={!product.available || (product.dailyLimit != null && (product.dailyRemaining ?? 0) <= 0)} onClick={() => addOne(product)} aria-label={`Agregar ${product.name}`}><Plus size={17} /></button></footer>
            </div>
          </article>)}
          {!filteredProducts.length && <p className="delivery-empty">No hay productos en esta categoría.</p>}
        </section>
        <form className="delivery-checkout-card" id="checkout" onSubmit={(event) => void submitOrder(event)}>
          <div className="delivery-checkout-title"><span><ShoppingBag size={17} /></span><div><h2>Tu pedido</h2><small>{itemCount} {itemCount === 1 ? "producto" : "productos"}</small></div></div>
          {!lines.length && <p className="delivery-empty-cart">Agrega algo delicioso para continuar.</p>}
          {lines.map(({ product, quantity }) => <div className="delivery-cart-line" key={product.id}>
            <div><strong>{product.name}</strong><small>{money(product.price)} c/u</small></div>
            <div className="delivery-quantity"><button type="button" onClick={() => removeOne(product.id)} aria-label={`Quitar ${product.name}`}><Minus size={13} /></button><b>{quantity}</b><button type="button" onClick={() => addOne(product)} aria-label={`Agregar ${product.name}`}><Plus size={13} /></button></div>
          </div>)}
          <div className="delivery-subtotal"><span>Subtotal de productos</span><strong>{money(subtotal)}</strong></div>
          {taxAmount > 0 && <div className="delivery-subtotal"><span>IVA</span><strong>{money(taxAmount)}</strong></div>}
          <div className="delivery-fee-note">
            <span>Recorrido por carretera</span><strong>{quoting ? "Calculando…" : quote ? `${quote.distanceKm.toFixed(1)} km · ${money(quote.deliveryFee)}` : "Selecciona un punto en el mapa"}</strong>
            {quoteError && <small role="alert">{quoteError}</small>}
          </div>
          <div className="delivery-subtotal"><span>Total estimado</span><strong>{money(subtotal + taxAmount + (quote?.deliveryFee ?? 0))}</strong></div>
          <label>Tu nombre<input value={customerName} onChange={(event) => setCustomerName(event.target.value)} required maxLength={100} /></label>
          <label>Teléfono<input type="tel" value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} required minLength={8} maxLength={32} placeholder="8888-8888" /></label>
          <label>Dirección exacta<textarea value={address} onChange={(event) => setAddress(event.target.value)} required minLength={5} maxLength={240} placeholder="Barrio, calle, número de casa" /></label>
          <label>Referencia para llegar<input value={landmark} onChange={(event) => setLandmark(event.target.value)} maxLength={240} placeholder="Casa azul, frente al parque…" /></label>
          <div className="delivery-map-label"><MapPin size={15} /><strong>Marca tu ubicación en el mapa</strong><small>OpenRouteService calculará la ruta por carretera para estimar la tarifa.</small></div>
          <DeliveryMap center={mapCenter} point={point} onSelect={setPoint} />
          <label>Método de pago<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as "cash" | "sinpe")}><option value="cash">Efectivo al recibir</option><option value="sinpe">SINPE Móvil al recibir</option></select></label>
          <button className="button button-dark delivery-submit" type="submit" disabled={!delivery?.enabled || !lines.length || sending || !quote || quoting}>
            {sending ? "Enviando pedido…" : "Confirmar pedido"} <ArrowRight size={16} />
          </button>
          <small className="delivery-payment-disclaimer">No se realiza ningún cobro en línea. El pago se confirma al entregar.</small>
        </form>
      </div>
    </>}
  </main>;
}
