import { useEffect, useMemo, useState } from "react";
import { Banknote, CreditCard, Minus, Plus, ReceiptText, Search, ShoppingBag } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import { isProductOrderable, type FeeSettings, type GuestOrder, type MenuCategory, type MenuProduct } from "./models";
import CashTender from "./CashTender";
import CashRegister from "./CashRegister";

type PaymentMethod = "cash" | "sinpe" | "card";
type CounterSale = {
  id: number;
  amount: number;
  method: PaymentMethod;
  customer: string;
  details: Record<string, string>;
  createdAt: string;
};

function CounterCheckout({ csrfToken, canCheckout, canManageCash, categories, products, pricing, onInventoryChanged }: {
  csrfToken: string;
  canCheckout: boolean;
  canManageCash: boolean;
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  onInventoryChanged: () => Promise<void>;
}) {
  const { formatMoney } = useCurrency();
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [customer, setCustomer] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [cashReceived, setCashReceived] = useState("");
  const [todayTotal, setTodayTotal] = useState(0);
  const [todayCount, setTodayCount] = useState(0);
  const [recentSales, setRecentSales] = useState<CounterSale[]>([]);
  const [pendingOrders, setPendingOrders] = useState<GuestOrder[]>([]);
  const [selectedPending, setSelectedPending] = useState<string | null>(null);
  const [pendingMethod, setPendingMethod] = useState<PaymentMethod>("cash");
  const [pendingCash, setPendingCash] = useState("");
  const [cashRefreshKey, setCashRefreshKey] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  const filteredProducts = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("es");
    return products.filter((product) => (isProductOrderable(product) || (quantities[product.id] ?? 0) > 0)
      && (activeCategory === "all" || product.categoryId === activeCategory) && (
      !value
      || product.name.toLocaleLowerCase("es").includes(value)
      || (product.code ?? "").toLocaleLowerCase("es").includes(value)
      || categories.find((category) => category.id === product.categoryId)?.name.toLocaleLowerCase("es").includes(value)
    ));
  }, [activeCategory, categories, products, query, quantities]);
  const cart = Object.entries(quantities).filter(([, quantity]) => quantity > 0);
  const cartHasUnavailable = cart.some(([productId]) => !isProductOrderable(products.find((product) => product.id === productId)));
  const subtotal = cart.reduce((sum, [productId, quantity]) =>
    sum + (products.find((product) => product.id === productId)?.price ?? 0) * quantity, 0);
  const taxAmount = pricing.taxEnabled ? Math.round((subtotal * pricing.taxRate / 100 + Number.EPSILON) * 100) / 100 : 0;
  const serviceChargeAmount = pricing.serviceChargeEnabled
    ? Math.round((subtotal * pricing.serviceChargeRate / 100 + Number.EPSILON) * 100) / 100
    : 0;
  const total = subtotal + taxAmount + serviceChargeAmount;

  const loadSales = async () => {
    try {
      const result = await dashboardRequest<{ todayTotal: number; todayCount: number; recentSales: CounterSale[]; pendingOrders: GuestOrder[] }>(
        "/api/orders/counter/",
        "GET",
        csrfToken,
      );
      setTodayTotal(result.todayTotal);
      setTodayCount(result.todayCount);
      setRecentSales(result.recentSales);
      setPendingOrders(result.pendingOrders);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el resumen de caja.");
    }
  };

  useEffect(() => {
    void loadSales();
    const timer = window.setInterval(() => void loadSales(), 15_000);
    return () => window.clearInterval(timer);
  }, [csrfToken]);

  useEffect(() => { setCashReceived(""); }, [total]);

  const updateQuantity = (productId: string, delta: number) => {
    setQuantities((current) => {
      const next = { ...current };
      const quantity = Math.min(30, Math.max(0, (current[productId] ?? 0) + delta));
      if (quantity) next[productId] = quantity;
      else delete next[productId];
      return next;
    });
  };

  const submitSale = async (deferred: boolean) => {
    if (!canCheckout || !cart.length || saving) return;
    if (cartHasUnavailable) return;
    setError("");
    setNotice("");
    setSaving(true);
    const details = method === "cash" ? { amountReceived: Number(cashReceived) } : {};
    try {
      const result = await dashboardRequest<{ order: { id: string }; payment: { amount: number; details: Record<string, string> } | null }>(
        "/api/orders/counter/",
        "POST",
        csrfToken,
        {
          customer: customer.trim(),
          items: cart.map(([productId, quantity]) => ({ productId, quantity })),
          method,
          details,
          deferred,
        },
      );
      setQuantities({});
      setCustomer("");
      setCashReceived("");
      setNotice(result.payment
        ? `Venta ${result.order.id} registrada y cobrada por ${formatMoney(result.payment.amount)}.${method === "cash" ? ` Vuelto: ${formatMoney(Number(result.payment.details.change))}.` : ""}`
        : `Pedido ${result.order.id} enviado sin cobrar. Entrégalo antes de cobrarlo.`);
      if (result.payment) setCashRefreshKey((current) => current + 1);
      await loadSales();
      void onInventoryChanged().catch((requestError: unknown) => console.error("No se pudo actualizar el inventario después de la venta.", requestError));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo completar la venta.");
    } finally {
      setSaving(false);
    }
  };

  const deliverItem = async (itemId: string) => {
    setError("");
    setSaving(true);
    try {
      await dashboardRequest(`/api/orders/items/${itemId}/`, "PATCH", csrfToken, { status: "delivered" });
      await loadSales();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo confirmar la entrega.");
    } finally {
      setSaving(false);
    }
  };

  const payPendingOrder = async (order: GuestOrder) => {
    setError("");
    setNotice("");
    setSaving(true);
    try {
      const result = await dashboardRequest<{ payment: { amount: number; details: Record<string, string> } }>(`/api/orders/counter/${order.id}/pay/`, "POST", csrfToken, {
        method: pendingMethod,
        details: pendingMethod === "cash" ? { amountReceived: Number(pendingCash) } : {},
      });
      setSelectedPending(null);
      setNotice(`Pedido ${order.id} cobrado por ${formatMoney(result.payment.amount)}.${pendingMethod === "cash" ? ` Vuelto: ${formatMoney(Number(result.payment.details.change))}.` : ""}`);
      setCashRefreshKey((current) => current + 1);
      await loadSales();
      void onInventoryChanged().catch((requestError: unknown) => console.error("No se pudo actualizar el inventario después de la venta.", requestError));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cobrar el pedido.");
    } finally {
      setSaving(false);
    }
  };

  const paymentLabel = (value: string) => value === "cash" ? "Efectivo" : value === "sinpe" ? "SINPE Móvil" : "Tarjeta";
  const paymentDetail = (sale: CounterSale) => sale.method === "cash"
    ? sale.details.amountReceived !== undefined && sale.details.change !== undefined
      ? `Recibido ${formatMoney(Number(sale.details.amountReceived))} · vuelto ${formatMoney(Number(sale.details.change))}`
      : "Efectivo recibido no registrado"
    : sale.method === "sinpe"
      ? [sale.details.reference, sale.details.payerPhone].filter(Boolean).join(" · ") || "Sin referencia registrada"
      : [sale.details.reference, sale.details.brand, sale.details.lastFour ? `•••• ${sale.details.lastFour}` : ""].filter(Boolean).join(" · ") || "Sin referencia registrada";

  return <section className="counter-checkout">
    <header className="counter-heading">
      <div><span className="eyebrow">PUNTO DE VENTA · MOSTRADOR</span><h2>Cobro rápido</h2><p>Agrega productos y registra el pago; la orden también queda en el panel de pedidos.</p></div>
      <div className="counter-today"><ReceiptText size={17} /><span><strong>{formatMoney(todayTotal)}</strong><small>{todayCount} ventas hoy</small></span></div>
    </header>
    <CashRegister csrfToken={csrfToken} canManage={canManageCash} refreshKey={cashRefreshKey} />
    {notice && <p className="counter-success" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {cartHasUnavailable && <p className="counter-permission-note">Uno o más productos se agotaron hoy. Quita esas unidades antes de cobrar.</p>}
    {!canCheckout ? <p className="counter-permission-note">Necesitas permisos para administrar pedidos y pagos para cobrar ventas de mostrador.</p> : <form className="counter-layout" onSubmit={(event) => { event.preventDefault(); void submitSale(false); }}>
      <section className="counter-menu-panel" aria-label="Menú para venta">
        <label className="counter-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar por nombre o código..." aria-label="Buscar productos para la venta" /></label>
        <div className="counter-categories" aria-label="Filtrar por categoría">
          <button type="button" className={activeCategory === "all" ? "selected" : ""} aria-pressed={activeCategory === "all"} onClick={() => setActiveCategory("all")}>Todo</button>
          {categories.map((category) => <button type="button" key={category.id} className={activeCategory === category.id ? "selected" : ""} aria-pressed={activeCategory === category.id} onClick={() => setActiveCategory(category.id)}>{category.name}</button>)}
        </div>
        <div className="counter-product-grid">{filteredProducts.map((product) => <button type="button" key={product.id} className="counter-product" disabled={!isProductOrderable(product) || (quantities[product.id] ?? 0) >= 30} onClick={() => updateQuantity(product.id, 1)} aria-label={`Agregar ${product.name}`}>
          <span className="counter-product-image">{product.imageUrl ? <img src={product.imageUrl} alt="" /> : product.emoji}</span>
          <span className="counter-product-info"><strong>{product.name}</strong><small>{categories.find((category) => category.id === product.categoryId)?.name}{product.code ? ` · ${product.code}` : ""}</small>{!isProductOrderable(product) && <small className="unavailable-note">No disponible</small>}<b>{formatMoney(product.price)}</b></span>
          {(quantities[product.id] ?? 0) > 0 && <span className="counter-product-count">{quantities[product.id]}</span>}
        </button>)}
        {!filteredProducts.length && <p className="floor-empty-state">No hay productos disponibles con esa búsqueda.</p>}</div>
      </section>
      <section className="counter-order-panel" aria-label="Orden actual">
      <div className="counter-order-heading"><h3>Orden actual</h3><span>{cart.reduce((sum, [, quantity]) => sum + quantity, 0)} productos</span></div>
      <div className="counter-order-items">
        {cart.length ? cart.map(([productId, quantity]) => {
          const product = products.find((item) => item.id === productId);
          const name = product?.name ?? "Producto no disponible";
          return <div className="counter-order-item" key={productId}>
            <span className="counter-order-item-info"><strong>{name}</strong><small>{product ? `${formatMoney(product.price)} c/u` : "Ya no está en el menú"}</small></span>
            <div className="stepper"><button type="button" aria-label={`Quitar ${name}`} onClick={() => updateQuantity(productId, -1)}><Minus size={13} /></button><strong>{quantity}</strong><button type="button" aria-label={`Agregar ${name}`} disabled={!isProductOrderable(product) || quantity >= 30} onClick={() => updateQuantity(productId, 1)}><Plus size={13} /></button></div>
            <b>{formatMoney((product?.price ?? 0) * quantity)}</b>
          </div>;
        }) : <p className="counter-order-empty">Selecciona productos del menú para comenzar la venta.</p>}
      </div>
      <div className="counter-checkout-fields">
        <label>Nombre (opcional)<input value={customer} onChange={(event) => setCustomer(event.target.value)} maxLength={80} placeholder="Cliente de mostrador" /></label>
        <label>Método de pago<select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}><option value="cash">Efectivo</option><option value="sinpe">SINPE Móvil</option><option value="card">Tarjeta · datáfono</option></select></label>
        {method === "cash" && <CashTender amount={total} value={cashReceived} onChange={setCashReceived} />}
      </div>
      {(pricing.taxEnabled || pricing.serviceChargeEnabled) && <div className="counter-pricing-breakdown">
        <span>Subtotal <b>{formatMoney(subtotal)}</b></span>
        {pricing.taxEnabled && <span>IVA ({pricing.taxRate}%) <b>{formatMoney(taxAmount)}</b></span>}
        {pricing.serviceChargeEnabled && <span>Servicio ({pricing.serviceChargeRate}%) <b>{formatMoney(serviceChargeAmount)}</b></span>}
      </div>}
      {method !== "cash" && <p className="counter-card-note"><CreditCard size={14} /> Confirma el pago en {method === "card" ? "el datáfono" : "SINPE"} antes de registrar la venta. Mesa solo registra el método.</p>}
      <footer className="counter-checkout-footer"><span><ShoppingBag size={16} /> Total <strong>{formatMoney(total)}</strong></span><button className="button button-light" type="button" onClick={() => void submitSale(true)} disabled={!cart.length || cartHasUnavailable || saving || total <= 0}>Enviar sin cobrar</button><button className="button button-dark" type="submit" disabled={!cart.length || cartHasUnavailable || saving || total <= 0}>{saving ? "Procesando..." : cartHasUnavailable ? "Quita los agotados" : `Cobrar venta · ${formatMoney(total)}`} {method === "cash" ? <Banknote size={15} /> : method === "card" ? <CreditCard size={15} /> : <ReceiptText size={15} />}</button></footer>
      </section>
    </form>}
    <section className="counter-pending">
      <h3>Pedidos pendientes de cobro</h3>
      {!pendingOrders.length && <p>No hay pedidos de mostrador pendientes.</p>}
      {pendingOrders.map((order) => {
        const chargeable = order.items.filter((item) => item.approvalStatus !== "rejected");
        const delivered = chargeable.length > 0 && chargeable.every((item) => item.status === "delivered");
        return <article key={order.id}>
          <div className="counter-pending-heading"><strong>#{order.id} · {order.customer}</strong><b>{formatMoney(order.balanceDue ?? 0)}</b></div>
          {chargeable.map((item) => <div className="counter-pending-item" key={item.id}><span>{item.quantity} × {item.name} · {item.status === "delivered" ? "Entregado" : item.status === "ready" || item.status === "waiting" ? "Listo para entregar" : "En preparación"}</span>{canCheckout && (item.status === "ready" || item.status === "waiting") && <button type="button" className="button button-light" disabled={saving} onClick={() => void deliverItem(item.id)}>Entregar</button>}</div>)}
          {canCheckout && delivered && selectedPending !== order.id && <button type="button" className="button button-dark" onClick={() => { setSelectedPending(order.id); setPendingCash(""); }}>Cobrar pedido</button>}
          {canCheckout && delivered && selectedPending === order.id && <div className="counter-pending-payment">
            <label>Método<select value={pendingMethod} onChange={(event) => setPendingMethod(event.target.value as PaymentMethod)}><option value="cash">Efectivo</option><option value="sinpe">SINPE Móvil</option><option value="card">Tarjeta</option></select></label>
            {pendingMethod === "cash" ? <CashTender amount={order.balanceDue ?? 0} value={pendingCash} onChange={setPendingCash} /> : <span>Confirma el pago en {pendingMethod === "card" ? "el datáfono" : "SINPE"} antes de registrarlo.</span>}
            <button type="button" className="button button-dark" disabled={saving || (pendingMethod === "cash" && (!pendingCash || Number(pendingCash) < (order.balanceDue ?? 0)))} onClick={() => void payPendingOrder(order)}>Confirmar cobro</button>
            <button type="button" className="button button-light" onClick={() => setSelectedPending(null)}>Volver</button>
          </div>}
        </article>;
      })}
    </section>
    <section className="counter-recent-sales"><h3>Ventas recientes</h3>{recentSales.length ? recentSales.map((sale) => <article key={sale.id}><span><strong>{sale.customer || "Cliente mostrador"}</strong><small>{paymentLabel(sale.method)} · {new Date(sale.createdAt).toLocaleString("es-CR")}</small><small>{paymentDetail(sale)}</small></span><b>{formatMoney(sale.amount)}</b></article>) : <p>Aún no hay ventas de mostrador.</p>}</section>
  </section>;
}

export default CounterCheckout;
