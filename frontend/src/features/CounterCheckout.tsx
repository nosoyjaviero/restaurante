import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Banknote, CreditCard, Minus, Plus, ReceiptText, Search, ShoppingBag } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import { isProductOrderable, type FeeSettings, type MenuCategory, type MenuProduct } from "./models";

type PaymentMethod = "cash" | "sinpe" | "card";
type CounterSale = {
  id: number;
  amount: number;
  method: PaymentMethod;
  customer: string;
  details: Record<string, string>;
  createdAt: string;
};

function CounterCheckout({ csrfToken, canCheckout, categories, products, pricing, onInventoryChanged }: {
  csrfToken: string;
  canCheckout: boolean;
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  onInventoryChanged: () => Promise<void>;
}) {
  const { formatMoney } = useCurrency();
  const [query, setQuery] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [customer, setCustomer] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [cashReceived, setCashReceived] = useState("");
  const [sinpeReference, setSinpeReference] = useState("");
  const [payerPhone, setPayerPhone] = useState("");
  const [cardReference, setCardReference] = useState("");
  const [cardBrand, setCardBrand] = useState("visa");
  const [lastFour, setLastFour] = useState("");
  const [todayTotal, setTodayTotal] = useState(0);
  const [todayCount, setTodayCount] = useState(0);
  const [recentSales, setRecentSales] = useState<CounterSale[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);

  const filteredProducts = useMemo(() => {
    const value = query.trim().toLocaleLowerCase("es");
    return products.filter((product) => (isProductOrderable(product) || (quantities[product.id] ?? 0) > 0) && (
      !value
      || product.name.toLocaleLowerCase("es").includes(value)
      || categories.find((category) => category.id === product.categoryId)?.name.toLocaleLowerCase("es").includes(value)
    ));
  }, [categories, products, query, quantities]);
  const cart = Object.entries(quantities).filter(([, quantity]) => quantity > 0);
  const cartHasUnavailable = cart.some(([productId]) => !isProductOrderable(products.find((product) => product.id === productId)));
  const subtotal = cart.reduce((sum, [productId, quantity]) =>
    sum + (products.find((product) => product.id === productId)?.price ?? 0) * quantity, 0);
  const taxAmount = pricing.taxEnabled ? Math.round((subtotal * pricing.taxRate / 100 + Number.EPSILON) * 100) / 100 : 0;
  const serviceChargeAmount = pricing.serviceChargeEnabled
    ? Math.round((subtotal * pricing.serviceChargeRate / 100 + Number.EPSILON) * 100) / 100
    : 0;
  const total = subtotal + taxAmount + serviceChargeAmount;
  const changeDue = Math.max(0, Number(cashReceived || 0) - total);

  const loadSales = async () => {
    try {
      const result = await dashboardRequest<{ todayTotal: number; todayCount: number; recentSales: CounterSale[] }>(
        "/api/orders/counter/",
        "GET",
        csrfToken,
      );
      setTodayTotal(result.todayTotal);
      setTodayCount(result.todayCount);
      setRecentSales(result.recentSales);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el resumen de caja.");
    }
  };

  useEffect(() => {
    void loadSales();
    const timer = window.setInterval(() => void loadSales(), 15_000);
    return () => window.clearInterval(timer);
  }, [csrfToken]);

  useEffect(() => {
    if (method === "cash") setCashReceived(total.toFixed(2));
  }, [method, total]);

  const updateQuantity = (productId: string, delta: number) => {
    setQuantities((current) => {
      const next = { ...current };
      const quantity = Math.min(30, Math.max(0, (current[productId] ?? 0) + delta));
      if (quantity) next[productId] = quantity;
      else delete next[productId];
      return next;
    });
  };

  const submitSale = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCheckout || !cart.length || saving) return;
    if (cartHasUnavailable) return;
    setError("");
    setNotice("");
    setSaving(true);
    const details = method === "cash"
      ? { amountReceived: Number(cashReceived) }
      : method === "sinpe"
        ? { reference: sinpeReference, payerPhone }
        : { reference: cardReference, brand: cardBrand, lastFour };
    try {
      const result = await dashboardRequest<{ order: { id: string }; payment: { amount: number } }>(
        "/api/orders/counter/",
        "POST",
        csrfToken,
        {
          customer: customer.trim(),
          items: cart.map(([productId, quantity]) => ({ productId, quantity })),
          method,
          details,
        },
      );
      setQuantities({});
      setCustomer("");
      setSinpeReference("");
      setPayerPhone("");
      setCardReference("");
      setLastFour("");
      setNotice(`Venta ${result.order.id} registrada y cobrada por ${formatMoney(result.payment.amount)}.`);
      await loadSales();
      void onInventoryChanged().catch((requestError: unknown) => console.error("No se pudo actualizar el inventario después de la venta.", requestError));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo completar la venta.");
    } finally {
      setSaving(false);
    }
  };

  const paymentLabel = (value: string) => value === "cash" ? "Efectivo" : value === "sinpe" ? "SINPE Móvil" : "Tarjeta";
  const paymentDetail = (sale: CounterSale) => sale.method === "cash"
    ? `Recibido ${formatMoney(Number(sale.details.amountReceived ?? sale.amount))} · cambio ${formatMoney(Number(sale.details.change ?? "0"))}`
    : sale.method === "sinpe"
      ? `${sale.details.reference ?? "SINPE"} · ${sale.details.payerPhone ?? ""}`
      : `${sale.details.reference ?? "Datáfono"} · ${sale.details.brand ?? "Tarjeta"}${sale.details.lastFour ? ` · •••• ${sale.details.lastFour}` : ""}`;

  return <section className="counter-checkout">
    <header className="counter-heading">
      <div><span className="eyebrow">PUNTO DE VENTA · MOSTRADOR</span><h2>Cobro rápido</h2><p>Agrega productos y registra el pago; la orden también queda en el panel de pedidos.</p></div>
      <div className="counter-today"><ReceiptText size={17} /><span><strong>{formatMoney(todayTotal)}</strong><small>{todayCount} ventas hoy</small></span></div>
    </header>
    {notice && <p className="counter-success" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {cartHasUnavailable && <p className="counter-permission-note">Uno o más productos se agotaron hoy. Quita esas unidades antes de cobrar.</p>}
    {!canCheckout ? <p className="counter-permission-note">Necesitas permisos para administrar pedidos y pagos para cobrar ventas de mostrador.</p> : <form onSubmit={(event) => void submitSale(event)}>
      <label className="counter-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar productos..." aria-label="Buscar productos para la venta" /></label>
      <div className="counter-product-grid">{filteredProducts.map((product) => <article key={product.id} className="counter-product">
        <span className="counter-product-image">{product.imageUrl ? <img src={product.imageUrl} alt="" /> : product.emoji}</span>
        <span className="counter-product-info"><strong>{product.name}</strong><small>{categories.find((category) => category.id === product.categoryId)?.name}</small>{!isProductOrderable(product) && <small className="unavailable-note">Agotado hoy</small>}<b>{formatMoney(product.price)}</b></span>
        <div className="stepper"><button type="button" aria-label={`Quitar ${product.name}`} disabled={!quantities[product.id]} onClick={() => updateQuantity(product.id, -1)}><Minus size={13} /></button><strong>{quantities[product.id] ?? 0}</strong><button type="button" aria-label={`Agregar ${product.name}`} disabled={!isProductOrderable(product) || (quantities[product.id] ?? 0) >= 30} onClick={() => updateQuantity(product.id, 1)}><Plus size={13} /></button></div>
      </article>)}
      {!filteredProducts.length && <p className="floor-empty-state">No hay productos disponibles con esa búsqueda.</p>}</div>
      <div className="counter-checkout-fields">
        <label>Nombre (opcional)<input value={customer} onChange={(event) => setCustomer(event.target.value)} maxLength={80} placeholder="Cliente de mostrador" /></label>
        <label>Método de pago<select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}><option value="cash">Efectivo</option><option value="sinpe">SINPE Móvil</option><option value="card">Tarjeta · datáfono</option></select></label>
        {method === "cash" && <><label>Efectivo recibido<input type="number" min={total} step="0.01" value={cashReceived} onChange={(event) => setCashReceived(event.target.value)} required /></label><div className="counter-change">Cambio <strong>{formatMoney(changeDue)}</strong></div></>}
        {method === "sinpe" && <><label>Referencia de SINPE<input value={sinpeReference} onChange={(event) => setSinpeReference(event.target.value)} maxLength={80} required /></label><label>Teléfono del pagador<input type="tel" value={payerPhone} onChange={(event) => setPayerPhone(event.target.value)} maxLength={24} required /></label></>}
        {method === "card" && <><label>Autorización del datáfono<input value={cardReference} onChange={(event) => setCardReference(event.target.value)} maxLength={80} required /></label><label>Marca<select value={cardBrand} onChange={(event) => setCardBrand(event.target.value)}><option value="visa">Visa</option><option value="mastercard">Mastercard</option><option value="amex">American Express</option><option value="other">Otra</option></select></label><label>Últimos 4 dígitos (opcional)<input inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={lastFour} onChange={(event) => setLastFour(event.target.value)} /></label></>}
      </div>
      {(pricing.taxEnabled || pricing.serviceChargeEnabled) && <div className="counter-pricing-breakdown">
        <span>Subtotal <b>{formatMoney(subtotal)}</b></span>
        {pricing.taxEnabled && <span>IVA ({pricing.taxRate}%) <b>{formatMoney(taxAmount)}</b></span>}
        {pricing.serviceChargeEnabled && <span>Servicio ({pricing.serviceChargeRate}%) <b>{formatMoney(serviceChargeAmount)}</b></span>}
      </div>}
      {method === "card" && <p className="counter-card-note"><CreditCard size={14} /> El cobro se procesa en tu datáfono. Mesa solo registra la referencia; nunca solicita ni guarda el número completo o el código de seguridad.</p>}
      <footer className="counter-checkout-footer"><span><ShoppingBag size={16} /> Total a cobrar <strong>{formatMoney(total)}</strong></span><button className="button button-dark" type="submit" disabled={!cart.length || cartHasUnavailable || saving || total <= 0}>{saving ? "Procesando..." : cartHasUnavailable ? "Quita los agotados" : `Cobrar venta · ${formatMoney(total)}`} {method === "cash" ? <Banknote size={15} /> : method === "card" ? <CreditCard size={15} /> : <ReceiptText size={15} />}</button></footer>
    </form>}
    <section className="counter-recent-sales"><h3>Ventas recientes</h3>{recentSales.length ? recentSales.map((sale) => <article key={sale.id}><span><strong>{sale.customer || "Cliente mostrador"}</strong><small>{paymentLabel(sale.method)} · {new Date(sale.createdAt).toLocaleString("es-CR")}</small><small>{paymentDetail(sale)}</small></span><b>{formatMoney(sale.amount)}</b></article>) : <p>Aún no hay ventas de mostrador.</p>}</section>
  </section>;
}

export default CounterCheckout;
