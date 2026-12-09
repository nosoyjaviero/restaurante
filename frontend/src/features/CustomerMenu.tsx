import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowRight, BellRing, Check, ChevronLeft, ChevronRight, ClipboardList, Heart, Minus, Plus, Search, ShoppingBag, Sparkles, Utensils, UsersRound } from "lucide-react";
import { useCurrency } from "../app/currency";
import BrandLogo from "../app/BrandLogo";
import type { CartLine, FeeSettings, GuestOrder, GuestPaymentRequestStatus, MenuCategory, MenuProduct, OrderTarget, PaymentRequestMethod, PaymentRequestRecord, PaymentRequestScope, WaiterCallInfo } from "./models";

type CustomerTable = OrderTarget & { seats: number; seatIndex?: number | null };
type Props = {
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  orders: GuestOrder[];
  members: string[];
  table: CustomerTable;
  sessionId: string;
  qrToken: string;
  sessionStatus: "loading" | "open" | "closed" | "unavailable";
  waiterCall: WaiterCallInfo | null;
  businessName: string;
  logoUrl: string;
  onPlaceOrder: (target: OrderTarget, customer: string, lines: CartLine[]) => Promise<void>;
  onCallWaiter: (callerName: string, seatIndex: number | null) => Promise<void>;
  onRequestPayment: (input: {
    customer: string;
    scope: PaymentRequestScope;
    method: PaymentRequestMethod;
    reference?: string;
    payerPhone?: string;
    proof?: File;
  }) => Promise<{ paymentRequest: PaymentRequestRecord }>;
  onGetPaymentRequest: (requestId: string) => Promise<GuestPaymentRequestStatus>;
  orderError: string;
  theme: "light" | "dark";
  showBack: boolean;
  onToggleTheme: () => void;
  onClose: () => void;
};

const itemStatus: Record<string, string> = {
  pending: "Recibido",
  cooking: "Preparando",
  ready: "Listo para llevar",
  waiting: "Por entregar",
  delivered: "Entregado",
};

function ProductImageGallery({ images, emoji, name, className }: { images: string[]; emoji: string; name: string; className: string }) {
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (images.length < 2) return;
    const timer = window.setInterval(() => {
      setActiveIndex((current) => (current + 1) % images.length);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [images.length]);

  const move = (offset: number) => setActiveIndex((current) => (current + offset + images.length) % images.length);

  return <div className={`product-image-gallery ${className}`}>
    {images.length
      ? <img src={images[activeIndex]} alt={`${name}, imagen ${activeIndex + 1} de ${images.length}`} />
      : <span className="product-image-emoji" aria-hidden="true">{emoji}</span>}
    {images.length > 1 && <>
      <button type="button" className="product-image-arrow previous" aria-label={`Imagen anterior de ${name}`} onClick={(event) => { event.stopPropagation(); move(-1); }}><ChevronLeft size={18} /></button>
      <span className="product-image-count" aria-live="polite">{activeIndex + 1}/{images.length}</span>
      <button type="button" className="product-image-arrow next" aria-label={`Siguiente imagen de ${name}`} onClick={(event) => { event.stopPropagation(); move(1); }}><ChevronRight size={18} /></button>
    </>}
  </div>;
}

function CustomerMenu({ categories, products, pricing, orders, members, table, sessionId, qrToken, sessionStatus, waiterCall, businessName, logoUrl, onPlaceOrder, onCallWaiter, onRequestPayment, onGetPaymentRequest, orderError, theme, showBack, onToggleTheme, onClose }: Props) {
  const { formatMoney } = useCurrency();
  const [cart, setCart] = useState<Record<string, number>>({});
  const [liked, setLiked] = useState<string[]>([]);
  const [alias, setAlias] = useState("");
  const [seatIndex, setSeatIndex] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [paymentScope, setPaymentScope] = useState<PaymentRequestScope>("customer");
  const [paymentMethod, setPaymentMethod] = useState<PaymentRequestMethod>("cash");
  const [paymentReference, setPaymentReference] = useState("");
  const [payerPhone, setPayerPhone] = useState("");
  const [paymentProof, setPaymentProof] = useState<File | null>(null);
  const [paymentRequest, setPaymentRequest] = useState<GuestPaymentRequestStatus | null>(null);
  const [confirmedPayment, setConfirmedPayment] = useState<GuestPaymentRequestStatus | null>(null);
  const [confirmedCustomer, setConfirmedCustomer] = useState("");
  const [confirmedRequestId, setConfirmedRequestId] = useState("");
  const [paymentThanksOpen, setPaymentThanksOpen] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [requestingPayment, setRequestingPayment] = useState(false);
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [waiterCallError, setWaiterCallError] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedDish, setSelectedDish] = useState<MenuProduct | null>(null);
  const [activeGuestSection, setActiveGuestSection] = useState<"menu" | "offers" | "order" | "shared">("menu");
  const feedScrollRef = useRef<HTMLElement>(null);
  const orderHistoryRef = useRef<HTMLElement>(null);
  const sharedAccountRef = useRef<HTMLDivElement>(null);
  const paymentStatusGetter = useRef(onGetPaymentRequest);
  const paymentProofInputRef = useRef<HTMLInputElement>(null);

  const dishes = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("es");
    return products.filter((product) => {
      const categoryName = categories.find((category) => category.id === product.categoryId)?.name ?? "";
      const matchesCategory = activeCategory === "all"
        || product.categoryId === activeCategory
        || (activeCategory === "offers" && product.available && product.discount?.currentlyActive === true);
      return matchesCategory
        && (!query || `${product.name} ${product.description} ${categoryName}`.toLocaleLowerCase("es").includes(query));
    });
  }, [activeCategory, categories, products, search]);
  const offersCount = products.filter((product) => product.available && product.discount?.currentlyActive).length;
  const defaultCustomerName = table.seatIndex !== null && table.seatIndex !== undefined
    ? `Silla ${table.seatIndex + 1}`
    : seatIndex !== null
      ? `Silla ${seatIndex + 1}`
      : "Cliente de mesa";
  const customerName = alias.trim() || defaultCustomerName;
  const myOrders = orders.filter((order) => order.customer.toLocaleLowerCase("es") === customerName.toLocaleLowerCase("es"));
  const tableOrders = orders;
  const cartCount = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  const cartSubtotal = Object.entries(cart).reduce((sum, [productId, quantity]) => {
    const product = products.find((item) => item.id === productId);
    return sum + (product?.price ?? 0) * quantity;
  }, 0);
  const cartTax = pricing.taxEnabled ? Math.round((cartSubtotal * pricing.taxRate / 100 + Number.EPSILON) * 100) / 100 : 0;
  const cartServiceCharge = pricing.serviceChargeEnabled
    ? Math.round((cartSubtotal * pricing.serviceChargeRate / 100 + Number.EPSILON) * 100) / 100
    : 0;
  const cartTotal = cartSubtotal + cartTax + cartServiceCharge;
  const fallbackOrderTotal = (order: GuestOrder) => order.items.reduce(
    (orderSum, item) => orderSum + (item.approvalStatus === "rejected" ? 0 : item.quantity * item.unitPrice),
    0,
  );
  const tableTotal = tableOrders.reduce((sum, order) => sum + (order.total ?? fallbackOrderTotal(order)), 0);
  const tableBalanceDue = tableOrders.reduce((sum, order) => sum + (order.balanceDue ?? order.total ?? fallbackOrderTotal(order)), 0);
  const personalBalanceDue = myOrders.reduce((sum, order) => sum + (order.balanceDue ?? order.total ?? fallbackOrderTotal(order)), 0);
  const tableMembers = members.length ? members : [...new Set(tableOrders.map((order) => order.customer))];
  const paymentAmount = paymentScope === "table" ? tableBalanceDue : personalBalanceDue;
  const canOrder = sessionStatus === "open";
  const myOrderCount = myOrders.reduce((sum, order) => sum + order.items.reduce((subtotal, item) => subtotal + item.quantity, 0), 0);

  const navigateGuestSection = (section: "menu" | "offers" | "order" | "shared") => {
    setActiveGuestSection(section);
    if (section === "menu" || section === "offers") {
      setActiveCategory(section === "offers" ? "offers" : "all");
      feedScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    (section === "order" ? orderHistoryRef : sharedAccountRef).current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const selectCategory = (category: string) => {
    setActiveCategory(category);
    setActiveGuestSection(category === "offers" ? "offers" : "menu");
  };

  useEffect(() => {
    paymentStatusGetter.current = onGetPaymentRequest;
  }, [onGetPaymentRequest]);

  useEffect(() => {
    if (sessionStatus === "closed") {
      setAlias("");
      setCart({});
      setPaymentRequest(null);
      setPaymentError("");
      setPaymentProof(null);
    }
  }, [sessionStatus]);

  useEffect(() => {
    setAlias("");
    setCart({});
    setPaymentRequest(null);
    setPaymentError("");
    setPaymentProof(null);
    setPaymentReference("");
    setPayerPhone("");
    setActiveGuestSection("menu");
    setActiveCategory("all");
    setSearch("");
    setSeatIndex(table.seatIndex ?? (table.seats > 0 ? 0 : null));
    feedScrollRef.current?.scrollTo({ top: 0 });
  }, [sessionId]);

  useEffect(() => {
    if (table.seatIndex !== null && table.seatIndex !== undefined) {
      setSeatIndex(table.seatIndex);
    } else if (seatIndex === null && table.seats > 0) {
      setSeatIndex(0);
    }
  }, [table.seatIndex, table.seats]);

  useEffect(() => {
    if (!selectedDish) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedDish(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [selectedDish]);

  useEffect(() => {
    if (!paymentRequest || paymentRequest.status !== "pending") return;
    let active = true;
    const refreshStatus = async () => {
      try {
        const latest = await paymentStatusGetter.current(paymentRequest.id);
        if (active) {
          setPaymentRequest(latest);
          setPaymentError("");
        }
      } catch {
        if (active) setPaymentError("No se pudo actualizar el estado del cobro. Mantén abierto este menú e inténtalo de nuevo.");
      }
    };
    const timer = window.setInterval(() => void refreshStatus(), 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [paymentRequest?.id, paymentRequest?.status]);

  useEffect(() => {
    if (paymentRequest?.status !== "approved" || paymentRequest.id === confirmedRequestId) return;
    setConfirmedPayment(paymentRequest);
    setConfirmedCustomer(customerName);
    setConfirmedRequestId(paymentRequest.id);
    setPaymentThanksOpen(true);
  }, [paymentRequest?.id, paymentRequest?.status, customerName, confirmedRequestId]);

  const addToCart = (productId: string) => {
    if (!products.find((item) => item.id === productId)?.available) return;
    setCart((current) => ({ ...current, [productId]: (current[productId] ?? 0) + 1 }));
  };
  const removeFromCart = (productId: string) => setCart((current) => {
    const next = { ...current };
    if ((next[productId] ?? 0) <= 1) delete next[productId];
    else next[productId] -= 1;
    return next;
  });
  const submitOrder = async () => {
    const customer = customerName;
    const lines = Object.entries(cart).map(([productId, quantity]) => ({ productId, quantity }));
    if (!customer || !lines.length || sending) return;
    if (!canOrder) {
      setSendError("Escanea el código QR de tu mesa y asegúrate de que la sesión esté abierta para enviar el pedido.");
      return;
    }
    setSending(true);
    try {
      await onPlaceOrder({ ...table, seatIndex: table.seatIndex ?? seatIndex }, customer, lines);
      setCart({});
      setSendError("");
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "No se pudo enviar el pedido.");
    } finally {
      setSending(false);
    }
  };

  const requestWaiter = async () => {
    if (!canOrder || callingWaiter || waiterCall?.status === "pending") return;
    setCallingWaiter(true);
    setWaiterCallError("");
    try {
      await onCallWaiter(customerName, table.seatIndex ?? seatIndex);
    } catch (error) {
      setWaiterCallError(error instanceof Error ? error.message : "No se pudo avisar al mesero.");
    } finally {
      setCallingWaiter(false);
    }
  };

  const submitPaymentRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const customer = customerName;
    if (requestingPayment || paymentAmount <= 0) return;
    if (!qrToken) {
      setPaymentError("Escanea el código QR asignado a tu mesa para solicitar el pago.");
      return;
    }
    if (paymentMethod === "sinpe") {
      if (!paymentProof) {
        setPaymentError("Adjunta la captura del pago SINPE.");
        return;
      }
      if (paymentProof.size > 5 * 1024 * 1024) {
        setPaymentError("La captura debe pesar 5 MB o menos.");
        return;
      }
    }
    setRequestingPayment(true);
    setPaymentError("");
    try {
      const result = await onRequestPayment({
        customer,
        scope: paymentScope,
        method: paymentMethod,
        ...(paymentMethod === "sinpe" ? { reference: paymentReference, payerPhone, proof: paymentProof ?? undefined } : {}),
      });
      setPaymentRequest(result.paymentRequest);
      setPaymentProof(null);
      if (paymentProofInputRef.current) paymentProofInputRef.current.value = "";
      setPaymentReference("");
      setPayerPhone("");
    } catch (error) {
      setPaymentError(error instanceof Error ? error.message : "No se pudo solicitar el cobro.");
    } finally {
      setRequestingPayment(false);
    }
  };

  const paymentStatusLabel = paymentRequest?.status === "approved"
    ? "Pago confirmado por caja"
    : paymentRequest?.status === "rejected"
      ? "Pago rechazado; realiza el pago de nuevo"
      : "Esperando revisión del personal";
  return (
    <div className="guest-page">
      <header className="guest-header">
        {showBack && <button className="guest-back" onClick={onClose}>Volver a la administración</button>}
        <div className="guest-brand"><BrandLogo logoUrl={logoUrl} businessName={businessName} /><strong>{businessName}</strong></div>
        <div className="guest-header-actions"><button className="icon-button guest-theme-toggle" aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"} onClick={onToggleTheme}>{theme === "dark" ? <span>☀</span> : <span>☾</span>}</button><button className="guest-cart" onClick={() => navigateGuestSection("order")}><ShoppingBag size={17} /> {cartCount ? "Carrito" : "Mi pedido"} <b>{cartCount || myOrderCount}</b></button></div>
      </header>

      <div className="guest-intro">
        <span><i /> {table.tableName.toLocaleUpperCase("es")} · MENÚ DIGITAL</span>
        <h1>Algo rico<br />está por venir.</h1>
        <p>Explora la carta y sigue el estado de tu pedido desde aquí.</p>
        <label className="guest-alias">Tu nombre o alias <span className="guest-alias-hint">Escríbelo para reconocer tu pedido; si lo dejas vacío, usaremos {defaultCustomerName}.</span><input value={alias} onChange={(event) => setAlias(event.target.value)} maxLength={28} placeholder={defaultCustomerName} aria-label="Tu nombre o alias" list="known-table-members" autoComplete="name" /><datalist id="known-table-members">{members.map((member) => <option value={member} key={member} />)}</datalist></label>
        {table.seatIndex !== null && table.seatIndex !== undefined
          ? <span className="guest-alias guest-assigned-seat">Tu QR corresponde a Silla {table.seatIndex + 1}</span>
          : table.seats > 0 && <label className="guest-alias guest-seat">¿En qué silla estás?<select value={seatIndex === null ? "" : seatIndex} onChange={(event) => setSeatIndex(event.target.value === "" ? null : Number(event.target.value))}><option value="">Sin asignar</option>{Array.from({ length: table.seats }, (_, index) => <option value={index} key={index}>Silla {index + 1}</option>)}</select></label>}
        <div className="guest-waiter-call">
          <button type="button" className={`button ${waiterCall?.status === "pending" ? "button-light" : "button-dark"}`} onClick={() => void requestWaiter()} disabled={!canOrder || !qrToken || callingWaiter || waiterCall?.status === "pending"}>
            <BellRing size={15} /> {callingWaiter ? "Avisando…" : waiterCall?.status === "pending" ? "Mesero avisado" : waiterCall?.status === "attended" ? "Llamar otra vez" : "Llamar al mesero"}
          </button>
          {waiterCall?.status === "pending" && <span role="status">{waiterCall.callerName.toLocaleLowerCase("es") === customerName.toLocaleLowerCase("es") ? "El mesero ya fue avisado." : `${waiterCall.callerName} ya llamó al mesero para esta silla.`}</span>}
          {waiterCall?.status === "attended" && <span role="status">El personal atendió la llamada de {waiterCall.callerName}.</span>}
          {waiterCallError && <p className="form-error" role="alert">{waiterCallError}</p>}
        </div>
      </div>
      {sessionStatus !== "open" && <div className={`guest-session-banner ${sessionStatus === "closed" ? "closed" : ""}`} role="status">
        {sessionStatus === "loading" ? "Verificando la sesión de esta mesa…" : sessionStatus === "closed" ? "El personal cerró la sesión de esta mesa. Pídele que abra una nueva para volver a ordenar." : "Este menú solo permite ordenar al escanear el código QR asignado a la mesa."}
      </div>}

      <div className="guest-menu-tools">
        <label className="guest-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar algo rico..." aria-label="Buscar productos del menú" /></label>
        <div className="guest-category-tabs" aria-label="Categorías del menú">
          <button className={activeCategory === "all" ? "selected" : ""} onClick={() => selectCategory("all")}>Todo</button>
          <button className={activeCategory === "offers" ? "selected offers-tab" : "offers-tab"} onClick={() => selectCategory("offers")}>Ofertas <span>{offersCount}</span></button>
          {categories.map((category) => <button key={category.id} className={activeCategory === category.id ? "selected" : ""} onClick={() => selectCategory(category.id)}>{category.name}</button>)}
        </div>
      </div>

      <main className="feed-scroll" ref={feedScrollRef}>
        {dishes.map((dish, index) => {
          const color = ["feed-terracotta", "feed-green", "feed-sand"][index % 3];
          const discount = dish.discount?.currentlyActive ? dish.discount : null;
          const appliedDiscount = discount ? discount.kind === "percent" ? `${discount.value}% menos` : `−${formatMoney(discount.amount)}` : "";
          const imageUrls = dish.imageUrls?.length ? dish.imageUrls : dish.imageUrl ? [dish.imageUrl] : [];
          return <article className={`dish-feed-card ${color} ${dish.available ? "" : "dish-unavailable"} ${discount ? "dish-offer-card" : ""}`} key={dish.id}>
            <div className="dish-decoration decor-one" /><div className="dish-decoration decor-two" />
            <div className="dish-card-top"><span><Sparkles size={13} /> {categories.find((category) => category.id === dish.categoryId)?.name.toLocaleUpperCase("es")}</span><span>{String(index + 1).padStart(2, "0")} / {String(dishes.length).padStart(2, "0")}</span></div>
            {discount && <div className="offer-glass-badge"><strong>{appliedDiscount}</strong><span>{discount.reason}</span></div>}
            <ProductImageGallery images={imageUrls} emoji={dish.emoji} name={dish.name} className="dish-emoji" />
            <div className="dish-card-content"><span className="dish-location">CASA OLIVA <i /> HECHO CON CARIÑO</span><button type="button" className="dish-description-trigger" onClick={() => setSelectedDish(dish)}><h2>{dish.name}</h2><p>{dish.description || "Toca para conocer más sobre este producto."}</p><span>Ver descripción</span></button><div className="dish-price-row"><strong className={discount ? "discount-price" : ""}>{formatMoney(dish.price)}{discount && <del>{formatMoney(dish.basePrice ?? dish.price)}</del>}</strong><button onClick={() => dish.available ? addToCart(dish.id) : removeFromCart(dish.id)} disabled={!dish.available && !cart[dish.id]}><>{!dish.available && cart[dish.id] ? <Minus size={16} /> : <Plus size={16} />}{!dish.available ? cart[dish.id] ? `Quitar (${cart[dish.id]})` : "No disponible" : cart[dish.id] ? `Agregar (${cart[dish.id]})` : "Agregar"}</></button></div></div>
            <div className="dish-side-actions"><button onClick={() => setLiked((current) => current.includes(dish.id) ? current.filter((id) => id !== dish.id) : [...current, dish.id])} aria-label={liked.includes(dish.id) ? "Quitar de favoritos" : "Agregar a favoritos"}><Heart size={19} fill={liked.includes(dish.id) ? "currentColor" : "none"} /></button><span>{liked.includes(dish.id) ? "Te gusta" : "Favorito"}</span></div>
            <div className="feed-progress"><i style={{ width: `${((index + 1) / Math.max(dishes.length, 1)) * 100}%` }} /></div>
          </article>;
        })}
        {!dishes.length && <div className="guest-empty-results"><Search size={22} /><strong>No encontramos ese platillo</strong><span>Prueba con otra búsqueda o categoría.</span></div>}

        <section className="guest-orders-section" id="my-orders" ref={orderHistoryRef}>
          <div className="guest-orders-heading"><div><span className="eyebrow">{table.tableName.toLocaleUpperCase("es")} · SEGUIMIENTO</span><h2>Tu pedido, en vivo</h2><p>Lo que pidió cada persona aparece junto, pero cada comensal conserva su orden.</p></div><span className="live-pill"><i /> Actualización en vivo</span></div>
          <div className="my-order-card">
            <div className="my-order-top"><div><span className="guest-avatar">{customerName.slice(0, 1).toUpperCase()}</span><div><strong>Mi orden · {customerName}</strong><span>{myOrders.length ? `${myOrders.length} ${myOrders.length === 1 ? "pedido" : "pedidos"}` : "Todavía no tienes pedidos"}</span></div></div><span className="order-reference">{myOrders[myOrders.length - 1]?.id ?? table.tableName}</span></div>
            {myOrders.map((order) => <div className="guest-order-group" key={order.id}>
              {order.items.some((item) => item.approvalStatus === "pending") && <div className="guest-order-approval">El mesero está revisando algunos productos de este pedido.</div>}
              {order.items.map((item) => {
                const approvalStatus = item.approvalStatus ?? (order.isApproved === false ? "pending" : "approved");
                const statusLabel = approvalStatus === "rejected"
                  ? "Rechazado · sin cobro"
                  : approvalStatus === "pending"
                    ? "Esperando aprobación"
                    : item.status === "ready" && item.readySource === "waiter"
                      ? `Listo por el mesero${item.readyBy ? ` · ${item.readyBy}` : ""}`
                      : itemStatus[item.status];
                return <div className={`my-order-item ${approvalStatus}`} key={item.id}>
                  <span>{item.quantity}× {item.name}{approvalStatus === "rejected" && item.approvalReason && <small className="rejected-item-reason">{item.approvalReason}</small>}</span>
                  <span className={`customer-item-status ${approvalStatus === "rejected" ? "rejected" : approvalStatus === "pending" ? "pending" : item.status}`}>{statusLabel}</span>
                  <strong>{approvalStatus === "rejected" ? "Sin cobro" : formatMoney(item.quantity * item.unitPrice)}</strong>
                </div>;
              })}
              {(order.taxAmount ?? 0) > 0 || (order.serviceChargeAmount ?? 0) > 0 ? <div className="my-order-fees"><span>Subtotal <b>{formatMoney(order.subtotal ?? 0)}</b></span>{Boolean(order.taxRate) && <span>IVA ({order.taxRate}%) <b>{formatMoney(order.taxAmount ?? 0)}</b></span>}{Boolean(order.serviceChargeRate) && <span>Servicio ({order.serviceChargeRate}%) <b>{formatMoney(order.serviceChargeAmount ?? 0)}</b></span>}<strong>Total del pedido <b>{formatMoney(order.total ?? 0)}</b></strong></div> : null}
            </div>)}
            {cartCount > 0 && <div className="cart-checkout-row"><div><strong>{cartCount} {cartCount === 1 ? "producto" : "productos"} en tu pedido</strong><span>Subtotal {formatMoney(cartSubtotal)}{pricing.taxEnabled ? ` · IVA ${pricing.taxRate}%: ${formatMoney(cartTax)}` : ""}{pricing.serviceChargeEnabled ? ` · Servicio ${pricing.serviceChargeRate}%: ${formatMoney(cartServiceCharge)}` : ""} · Total {formatMoney(cartTotal)}</span></div><button className="button button-dark" onClick={() => void submitOrder()} disabled={!canOrder || sending}>{sending ? "Enviando…" : "Enviar pedido"} <ArrowRight size={14} /></button></div>}
          </div>

          <div className="table-account-card" ref={sharedAccountRef}>
            <div className="table-account-heading"><div><span className="table-order-icon"><ShoppingBag size={17} /></span><div><strong>Cuenta compartida · {table.tableName}</strong><span>{tableMembers.length} {tableMembers.length === 1 ? "comensal" : "comensales"} · {tableOrders.length} órdenes</span></div></div><strong>{formatMoney(tableTotal)}</strong></div>
            <div className="table-participants">{tableMembers.map((member) => {
              const memberOrders = tableOrders.filter((order) => order.customer === member);
              const memberDue = memberOrders.reduce((sum, order) => sum + (order.balanceDue ?? order.total ?? order.items.reduce((subtotal, item) => subtotal + item.quantity * item.unitPrice, 0)), 0);
              return <div key={member}><span className="guest-avatar">{member.slice(0, 1).toUpperCase()}</span><strong>{member}</strong><span>{memberDue > 0 ? "Saldo pendiente" : "Sin saldo pendiente"}</span><b>{formatMoney(memberDue)}</b></div>;
            })}</div>
            <form className="guest-payment-form" onSubmit={(event) => void submitPaymentRequest(event)}>
              <div className="guest-payment-form-heading"><div><strong>Solicitar el cobro</strong><span>La caja confirma el pago antes de marcarlo como pagado.</span></div><b>{formatMoney(paymentAmount)}</b></div>
              <label>¿Qué cuenta pagarás?<select value={paymentScope} onChange={(event) => setPaymentScope(event.target.value as PaymentRequestScope)}><option value="customer">Mi consumo · {formatMoney(personalBalanceDue)}</option><option value="table">La cuenta completa · {formatMoney(tableBalanceDue)}</option></select></label>
              <label>Método de pago<select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PaymentRequestMethod)}><option value="cash">Efectivo · que venga el personal</option><option value="card">Tarjeta · solicitar datáfono</option><option value="sinpe">SINPE Móvil · adjuntar comprobante</option></select></label>
              {paymentMethod === "sinpe" && <div className="guest-sinpe-fields"><label>Referencia SINPE<input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} maxLength={80} required placeholder="Referencia de la transferencia" /></label><label>Teléfono del pagador<input type="tel" value={payerPhone} onChange={(event) => setPayerPhone(event.target.value)} maxLength={24} minLength={8} required placeholder="8888-8888" /></label><label className="guest-proof-upload">Captura del comprobante<input ref={paymentProofInputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setPaymentProof(event.target.files?.[0] ?? null)} required /><small>{paymentProof ? `${paymentProof.name} · ${(paymentProof.size / 1024 / 1024).toFixed(1)} MB` : "PNG, JPEG o WEBP · máximo 5 MB"}</small></label></div>}
              <p className="guest-payment-method-note">{paymentMethod === "cash" ? "El personal recibirá el efectivo y confirmará el pago desde caja." : paymentMethod === "card" ? "El personal llevará el datáfono a tu mesa; no ingreses datos de tarjeta aquí." : "La captura se guarda de forma privada y caja verificará la transferencia antes de confirmarla."}</p>
              {paymentRequest && <div className={`guest-payment-status ${paymentRequest.status}`} role="status"><strong>{paymentStatusLabel}</strong><span>{paymentRequest.folio} · {paymentRequest.method === "sinpe" ? "SINPE Móvil" : paymentRequest.method === "card" ? "Tarjeta" : "Efectivo"} · {formatMoney(paymentRequest.amount)}</span>{paymentRequest.status === "rejected" && <small>{paymentRequest.rejectionReason || "Verifica con el personal y vuelve a solicitar el cobro cuando estés listo."}</small>}</div>}
              {(paymentError || orderError) && <p className="form-error" role="alert">{paymentError || orderError}</p>}
              <button className="button button-dark" type="submit" disabled={!canOrder || paymentAmount <= 0 || requestingPayment || paymentRequest?.status === "pending"}>{requestingPayment ? "Enviando solicitud…" : paymentRequest?.status === "pending" ? "Solicitud enviada" : paymentRequest?.status === "rejected" ? "Pagar de nuevo" : paymentMethod === "sinpe" ? "Enviar comprobante a caja" : "Solicitar que me cobren"}</button>
            </form>
          </div>
          {sendError && <p className="form-error" role="alert">{sendError}</p>}
        </section>
      </main>

      {cartCount > 0 && <button className="floating-cart" onClick={() => void submitOrder()} disabled={!canOrder || sending}><ShoppingBag size={17} /> {sending ? "Enviando…" : "Enviar pedido"} <span>{cartCount} · {formatMoney(cartTotal)}</span></button>}
      {selectedDish && <div className="dish-detail-backdrop" onClick={() => setSelectedDish(null)}>
        <section className="dish-detail-modal" role="dialog" aria-modal="true" aria-labelledby="dish-detail-title" onClick={(event) => event.stopPropagation()}>
          <button type="button" className="dish-detail-close" aria-label="Cerrar descripción" onClick={() => setSelectedDish(null)}>×</button>
          <ProductImageGallery key={selectedDish.id} images={selectedDish.imageUrls?.length ? selectedDish.imageUrls : selectedDish.imageUrl ? [selectedDish.imageUrl] : []} emoji={selectedDish.emoji} name={selectedDish.name} className="dish-detail-gallery" />
          <div className="dish-detail-copy"><span>{categories.find((category) => category.id === selectedDish.categoryId)?.name ?? "Menú"}{selectedDish.discount?.currentlyActive ? ` · ${selectedDish.discount.reason}` : ""}</span><h2 id="dish-detail-title">{selectedDish.name}</h2><p>{selectedDish.description || "Este producto aún no tiene una descripción."}</p><strong>{formatMoney(selectedDish.price)}{selectedDish.discount?.currentlyActive && <del>{formatMoney(selectedDish.basePrice ?? selectedDish.price)}</del>}</strong><button type="button" className="button button-dark" disabled={!selectedDish.available} onClick={() => { addToCart(selectedDish.id); setSelectedDish(null); }}><Plus size={15} /> {selectedDish.available ? "Agregar al pedido" : "No disponible"}</button></div>
        </section>
      </div>}
      {paymentThanksOpen && <div className="guest-payment-thanks-backdrop" onClick={() => setPaymentThanksOpen(false)}>
        <section className="guest-payment-thanks" role="dialog" aria-modal="true" aria-labelledby="guest-payment-thanks-title" onClick={(event) => event.stopPropagation()}>
          <div className="guest-payment-thanks-icon"><Check size={27} strokeWidth={2.5} /></div>
          <span className="eyebrow">PAGO CONFIRMADO</span>
          <h2 id="guest-payment-thanks-title">¡Gracias por tu pago{confirmedCustomer ? `, ${confirmedCustomer}` : ""}!</h2>
          <p>El personal confirmó tu pago y la cuenta de la mesa quedó actualizada. ¡Esperamos que disfrutes tu visita!</p>
          {confirmedPayment && <div className="guest-payment-thanks-receipt"><span>{confirmedPayment.folio} · {confirmedPayment.method === "sinpe" ? "SINPE Móvil" : confirmedPayment.method === "card" ? "Tarjeta" : "Efectivo"}</span><strong>{formatMoney(confirmedPayment.amount)}</strong></div>}
          <button type="button" className="button button-dark" onClick={() => setPaymentThanksOpen(false)}>Seguir disfrutando</button>
        </section>
      </div>}
      <nav className="guest-floating-nav" aria-label="Navegación del menú">
        <button className={`guest-floating-nav-item ${activeGuestSection === "menu" ? "active" : ""}`} aria-pressed={activeGuestSection === "menu"} onClick={() => navigateGuestSection("menu")}><Utensils size={18} /><span>Menú</span></button>
        <button className={`guest-floating-nav-item ${activeGuestSection === "offers" ? "active" : ""}`} aria-pressed={activeGuestSection === "offers"} onClick={() => navigateGuestSection("offers")}><Sparkles size={18} /><span>Ofertas</span><b>{offersCount}</b></button>
        <button className={`guest-floating-nav-item ${activeGuestSection === "order" ? "active" : ""}`} aria-pressed={activeGuestSection === "order"} onClick={() => navigateGuestSection("order")}><ClipboardList size={18} /><span>Mi pedido</span>{(cartCount || myOrderCount) > 0 && <b>{cartCount || myOrderCount}</b>}</button>
        <button className={`guest-floating-nav-item ${activeGuestSection === "shared" ? "active" : ""}`} aria-pressed={activeGuestSection === "shared"} onClick={() => navigateGuestSection("shared")}><UsersRound size={18} /><span>Compartido</span></button>
      </nav>
    </div>
  );
}

export default CustomerMenu;
