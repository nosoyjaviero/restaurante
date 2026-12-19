import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowRight, BellRing, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ClipboardList, Heart, Minus, Plus, Search, ShoppingBag, Sparkles, Star, Utensils, UsersRound } from "lucide-react";
import { useCurrency } from "../app/currency";
import BrandLogo from "../app/BrandLogo";
import { isProductOrderable, type CartLine, type FeeSettings, type GuestOrder, type GuestPaymentReceipt, type GuestPaymentRequestStatus, type MenuCategory, type MenuProduct, type OrderTarget, type PaymentRequestMethod, type PaymentRequestRecord, type PaymentRequestScope, type WaiterCallInfo } from "./models";
import { downloadReceiptPdf } from "./receiptPdf";

type CustomerTable = OrderTarget & { seats: number; seatIndex?: number | null };
type ProductReviewsSummary = {
  averageRating: number;
  reviewCount: number;
  reviews: { rating: number; comment: string; displayName: string; createdAt: string }[];
};
type EligibleProductReview = {
  productId: string;
  productName: string;
  customerName: string;
  rating: number | null;
  comment: string;
  displayName: string;
};
type Props = {
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  orders: GuestOrder[];
  members: string[];
  table: CustomerTable;
  sessionId: string;
  qrToken: string;
  sessionStatus: "loading" | "not_started" | "requesting" | "awaiting_approval" | "rejected" | "open" | "closed" | "unavailable";
  locationEnabled: boolean;
  accessRequestName: string;
  receipts: GuestPaymentReceipt[];
  requireOrderApproval: boolean;
  waiterCall: WaiterCallInfo | null;
  businessName: string;
  logoUrl: string;
  onPlaceOrder: (target: OrderTarget, customer: string, lines: CartLine[]) => Promise<boolean>;
  onRequestAccess: (customerName: string) => Promise<void>;
  onCancelAccess: () => Promise<void>;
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
  onRecordProductView: (productId: string, action: "start" | "heartbeat" | "stop", customerName: string) => Promise<void>;
  onGetProductReviews: (productId: string) => Promise<ProductReviewsSummary>;
  onGetEligibleReviews: () => Promise<{ products: EligibleProductReview[] }>;
  onSubmitProductReview: (productId: string, customerName: string, rating: number, comment: string, displayName: string) => Promise<unknown>;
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

function CustomerMenu({ categories, products, pricing, orders, members, table, sessionId, qrToken, sessionStatus, locationEnabled, accessRequestName, receipts, requireOrderApproval, waiterCall, businessName, logoUrl, onPlaceOrder, onRequestAccess, onCancelAccess, onCallWaiter, onRequestPayment, onGetPaymentRequest, onRecordProductView, onGetProductReviews, onGetEligibleReviews, onSubmitProductReview, orderError, theme, showBack, onToggleTheme, onClose }: Props) {
  const { formatMoney } = useCurrency();
  const [cart, setCart] = useState<Record<string, number>>({});
  const [liked, setLiked] = useState<string[]>([]);
  const [alias, setAlias] = useState("");
  const [seatIndex, setSeatIndex] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [identityModalOpen, setIdentityModalOpen] = useState(false);
  const [requestingAccess, setRequestingAccess] = useState(false);
  const [cancellingAccess, setCancellingAccess] = useState(false);
  const [orderConfirmationOpen, setOrderConfirmationOpen] = useState(false);
  const [sentOrderApproved, setSentOrderApproved] = useState(false);
  const [paymentScope, setPaymentScope] = useState<PaymentRequestScope>("customer");
  const [paymentMethod, setPaymentMethod] = useState<PaymentRequestMethod>("cash");
  const [paymentReference, setPaymentReference] = useState("");
  const [payerPhone, setPayerPhone] = useState("");
  const [paymentProof, setPaymentProof] = useState<File | null>(null);
  const [paymentProofPreview, setPaymentProofPreview] = useState("");
  const [paymentRequest, setPaymentRequest] = useState<GuestPaymentRequestStatus | null>(null);
  const [confirmedPayment, setConfirmedPayment] = useState<GuestPaymentRequestStatus | null>(null);
  const [confirmedCustomer, setConfirmedCustomer] = useState("");
  const [confirmedRequestId, setConfirmedRequestId] = useState("");
  const [paymentThanksOpen, setPaymentThanksOpen] = useState(false);
  const [paymentError, setPaymentError] = useState("");
  const [requestingPayment, setRequestingPayment] = useState(false);
  const [downloadingReceipt, setDownloadingReceipt] = useState(false);
  const [receiptDownloadError, setReceiptDownloadError] = useState("");
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [waiterCallError, setWaiterCallError] = useState("");
  const [activeCategory, setActiveCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [selectedDish, setSelectedDish] = useState<MenuProduct | null>(null);
  const [productReviews, setProductReviews] = useState<ProductReviewsSummary | null>(null);
  const [productReviewsLoading, setProductReviewsLoading] = useState(false);
  const [productReviewsError, setProductReviewsError] = useState("");
  const [reviewScreenOpen, setReviewScreenOpen] = useState(false);
  const [eligibleReviews, setEligibleReviews] = useState<EligibleProductReview[]>([]);
  const [savedReviews, setSavedReviews] = useState<Record<string, EligibleProductReview>>({});
  const [eligibleReviewsLoading, setEligibleReviewsLoading] = useState(false);
  const [eligibleReviewsError, setEligibleReviewsError] = useState("");
  const [savingReviewKey, setSavingReviewKey] = useState("");
  const [reconnecting, setReconnecting] = useState(false);
  const [activeGuestSection, setActiveGuestSection] = useState<"menu" | "offers" | "order" | "shared">("menu");
  const [introCollapsed, setIntroCollapsed] = useState(() => window.matchMedia("(max-width: 560px)").matches);
  const feedScrollRef = useRef<HTMLElement>(null);
  const paymentStatusGetter = useRef(onGetPaymentRequest);
  const productViewRecorder = useRef(onRecordProductView);
  const productReviewsGetter = useRef(onGetProductReviews);
  const paymentProofInputRef = useRef<HTMLInputElement>(null);
  const accessRequestedOnThisDevice = useRef(false);
  const previousQrToken = useRef(qrToken);

  const downloadReceipt = (receipt: GuestPaymentRequestStatus["receipt"]) => {
    if (!receipt || downloadingReceipt) return;
    setDownloadingReceipt(true);
    setReceiptDownloadError("");
    void downloadReceiptPdf(receipt, formatMoney)
      .catch((error: unknown) => setReceiptDownloadError(error instanceof Error ? error.message : "No se pudo generar el PDF."))
      .finally(() => setDownloadingReceipt(false));
  };

  const openDishDetails = (dish: MenuProduct) => {
    setSelectedDish(dish);
    setProductReviews(null);
    setProductReviewsError("");
  };

  const dishes = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("es");
    return products.filter((product) => {
      const categoryName = categories.find((category) => category.id === product.categoryId)?.name ?? "";
      const matchesCategory = activeCategory === "all"
        || product.categoryId === activeCategory
        || (activeCategory === "offers" && isProductOrderable(product) && product.discount?.currentlyActive === true);
      return matchesCategory
        && (!query || `${product.name} ${product.description} ${categoryName}`.toLocaleLowerCase("es").includes(query));
    });
  }, [activeCategory, categories, products, search]);
  const offersCount = products.filter((product) => isProductOrderable(product) && product.discount?.currentlyActive).length;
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
  const cartHasUnavailableItems = Object.keys(cart).some((productId) => !isProductOrderable(products.find((product) => product.id === productId)));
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
  const currentSeatIndex = table.seatIndex ?? seatIndex;
  const waiterCallMessage = waiterCall?.status === "pending"
    ? waiterCall.callerName.toLocaleLowerCase("es") === customerName.toLocaleLowerCase("es")
      ? "El mesero ya fue avisado."
      : `${waiterCall.callerName} ya llamó al mesero para esta silla.`
    : waiterCall?.status === "attended"
      ? `El personal atendió la llamada de ${waiterCall.callerName}.`
      : "";

  const navigateGuestSection = (section: "menu" | "offers" | "order" | "shared") => {
    setActiveGuestSection(section);
    if (section === "menu" || section === "offers") {
      setActiveCategory(section === "offers" ? "offers" : "all");
    }
    feedScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };
  const selectCategory = (category: string) => {
    setActiveCategory(category);
    setActiveGuestSection("menu");
    feedScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  useEffect(() => {
    paymentStatusGetter.current = onGetPaymentRequest;
  }, [onGetPaymentRequest]);

  useEffect(() => {
    productViewRecorder.current = onRecordProductView;
  }, [onRecordProductView]);

  useEffect(() => {
    productReviewsGetter.current = onGetProductReviews;
  }, [onGetProductReviews]);

  useEffect(() => {
    if (!selectedDish || !qrToken || sessionStatus !== "open") return;
    const productId = selectedDish.id;
    let active = true;
    let starting = false;
    let trackingStarted = false;
    let timer = 0;
    const record = (action: "start" | "heartbeat" | "stop") => {
      void productViewRecorder.current(productId, action, customerName).catch((error: unknown) => {
        console.error("No se pudo registrar el tiempo de consulta del producto.", error);
      });
    };
    const startTracking = () => {
      if (!active || starting || trackingStarted || document.visibilityState !== "visible") return;
      starting = true;
      void productViewRecorder.current(productId, "start", customerName).then(() => {
        starting = false;
        if (!active || document.visibilityState !== "visible") {
          record("stop");
          return;
        }
        trackingStarted = true;
        timer = window.setInterval(() => record("heartbeat"), 20_000);
      }).catch((error: unknown) => {
        starting = false;
        console.error("No se pudo iniciar el registro de consulta del producto.", error);
      });
    };
    const stopTracking = () => {
      if (timer) window.clearInterval(timer);
      timer = 0;
      if (trackingStarted) {
        trackingStarted = false;
        record("stop");
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") startTracking();
      else stopTracking();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    startTracking();
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      stopTracking();
    };
  }, [customerName, qrToken, selectedDish?.id, sessionStatus]);

  useEffect(() => {
    if (!selectedDish) return;
    let active = true;
    setProductReviewsLoading(true);
    setProductReviewsError("");
    void productReviewsGetter.current(selectedDish.id)
      .then((result) => {
        if (active) setProductReviews(result);
      })
      .catch((error: unknown) => {
        if (active) setProductReviewsError(error instanceof Error ? error.message : "No se pudieron cargar las reseñas.");
      })
      .finally(() => {
        if (active) setProductReviewsLoading(false);
      });
    return () => { active = false; };
  }, [selectedDish?.id]);

  useEffect(() => {
    if (!paymentProof) {
      setPaymentProofPreview("");
      return;
    }
    const previewUrl = URL.createObjectURL(paymentProof);
    setPaymentProofPreview(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [paymentProof]);

  useEffect(() => {
    if (sessionStatus === "closed") {
      setAlias("");
      setCart({});
      setIdentityConfirmed(false);
      setIdentityModalOpen(false);
      setPaymentError("");
      setPaymentProof(null);
    }
  }, [sessionStatus]);

  useEffect(() => {
    if (sessionStatus === "open" && qrToken && !identityConfirmed) {
      if (accessRequestedOnThisDevice.current || accessRequestName) {
        accessRequestedOnThisDevice.current = false;
        setIdentityConfirmed(true);
        setIdentityModalOpen(false);
      } else {
        setIdentityModalOpen(true);
      }
    }
  }, [identityConfirmed, qrToken, sessionStatus]);

  useEffect(() => {
    setAlias(accessRequestName);
    setCart({});
    setIdentityConfirmed(false);
    setIdentityModalOpen(false);
    setOrderConfirmationOpen(false);
    setPaymentError("");
    setPaymentProof(null);
    setPaymentReference("");
    setPayerPhone("");
    setActiveGuestSection("menu");
    setActiveCategory("all");
    setSearch("");
    setSeatIndex(table.seatIndex ?? (table.seats > 0 ? 0 : null));
    feedScrollRef.current?.scrollTo({ top: 0 });
  }, [accessRequestName, sessionId]);

  useEffect(() => {
    if (previousQrToken.current === qrToken) return;
    previousQrToken.current = qrToken;
    setPaymentRequest(null);
    setConfirmedPayment(null);
    setConfirmedCustomer("");
    setConfirmedRequestId("");
    setPaymentThanksOpen(false);
  }, [qrToken]);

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
  }, [paymentRequest?.id, paymentRequest?.status, customerName, confirmedRequestId, qrToken]);

  const addToCart = (productId: string) => {
    if (!isProductOrderable(products.find((item) => item.id === productId))) return;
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
    if (!identityConfirmed || !alias.trim()) {
      setIdentityConfirmed(false);
      setIdentityModalOpen(true);
      return;
    }
    if (!canOrder) {
      setSendError("Escanea el código QR de tu mesa y asegúrate de que la sesión esté abierta para enviar el pedido.");
      return;
    }
    setSending(true);
    try {
      const approved = await onPlaceOrder({ ...table, seatIndex: table.seatIndex ?? seatIndex }, customer, lines);
      setCart({});
      setSendError("");
      setSentOrderApproved(approved);
      setOrderConfirmationOpen(true);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "No se pudo enviar el pedido.");
    } finally {
      setSending(false);
    }
  };

  const submitAccessRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = alias.trim();
    if (!name || requestingAccess) return;
    setRequestingAccess(true);
    setSendError("");
    accessRequestedOnThisDevice.current = true;
    try {
      await onRequestAccess(name);
    } catch (error) {
      accessRequestedOnThisDevice.current = false;
      setSendError(error instanceof Error ? error.message : "No se pudo enviar la solicitud.");
    } finally {
      setRequestingAccess(false);
    }
  };

  const cancelAccess = async () => {
    if (cancellingAccess) return;
    setCancellingAccess(true);
    setSendError("");
    try {
      await onCancelAccess();
      accessRequestedOnThisDevice.current = false;
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "No se pudo cancelar la solicitud.");
    } finally {
      setCancellingAccess(false);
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
  const openReviewScreen = async () => {
    setReviewScreenOpen(true);
    setEligibleReviewsLoading(true);
    setEligibleReviewsError("");
    try {
      const result = await onGetEligibleReviews();
      setEligibleReviews(result.products.map((item) => item.rating === null ? { ...item, displayName: item.customerName.slice(0, 80) } : item));
      setSavedReviews(Object.fromEntries(result.products.filter((item) => item.rating !== null).map((item) => [`${item.productId}:${item.customerName}`, item])));
    } catch (error) {
      setEligibleReviewsError(error instanceof Error ? error.message : "No se pudieron cargar tus productos comprados.");
    } finally {
      setEligibleReviewsLoading(false);
    }
  };
  const submitReview = async (item: EligibleProductReview) => {
    if (!item.rating) return;
    const key = `${item.productId}:${item.customerName}`;
    setSavingReviewKey(key);
    setEligibleReviewsError("");
    try {
      await onSubmitProductReview(item.productId, item.customerName, item.rating, item.comment, item.displayName);
      setSavedReviews((current) => ({ ...current, [key]: item }));
    } catch (error) {
      setEligibleReviewsError(error instanceof Error ? error.message : "No se pudo guardar la reseña.");
    } finally {
      setSavingReviewKey("");
    }
  };
  if (qrToken && sessionStatus !== "open") {
    const waitingForApproval = sessionStatus === "awaiting_approval";
    return <main className="guest-access-gate">
    <header className="guest-header">
      {showBack && <button className="guest-back" onClick={onClose}>Volver a la administración</button>}
      <div className="guest-brand"><BrandLogo logoUrl={logoUrl} businessName={businessName} /><strong>{businessName}</strong></div>
      <button className="icon-button guest-theme-toggle" aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"} onClick={onToggleTheme}>{theme === "dark" ? <span>☀</span> : <span>☾</span>}</button>
    </header>
    {sessionStatus === "closed" && reviewScreenOpen ? <section className="guest-review-screen">
      <div className="guest-review-screen-heading">
        <span className="eyebrow">{table.tableName.toLocaleUpperCase("es")} · RESEÑAS</span>
        <h1>¿Qué te parecieron?</h1>
        <p>Solo aparecen productos de tus compras pagadas. Puedes actualizar una reseña si cambias de opinión.</p>
        <button type="button" className="button button-light" onClick={() => setReviewScreenOpen(false)}>Volver al cierre de sesión</button>
      </div>
      {eligibleReviewsLoading && <p className="analytics-loading">Cargando tus productos comprados…</p>}
      {eligibleReviewsError && <p className="form-error" role="alert">{eligibleReviewsError}</p>}
      {!eligibleReviewsLoading && !eligibleReviewsError && !eligibleReviews.length && <p className="guest-review-empty">No encontramos productos pagados en esta sesión que puedas reseñar.</p>}
      <div className="guest-review-list">{eligibleReviews.map((item) => {
        const key = `${item.productId}:${item.customerName}`;
        const saved = savedReviews[key];
        return <article className="guest-review-card" key={key}>
          <div><h2>{item.productName}</h2><span>Compra de {item.customerName}</span></div>
          {saved && <div className="guest-review-saved" role="status"><strong>¡Gracias por tu reseña!</strong><span>{saved.displayName || "Anónimo"} · {saved.rating} de 5 estrellas</span><p>{saved.comment}</p></div>}
          <div className="guest-review-stars" role="group" aria-label={`Calificación para ${item.productName}`}>
            {[1, 2, 3, 4, 5].map((rating) => <button
              type="button"
              key={rating}
              aria-label={`${rating} ${rating === 1 ? "estrella" : "estrellas"}`}
              aria-pressed={item.rating === rating}
              className={item.rating !== null && rating <= item.rating ? "selected" : ""}
              onClick={() => setEligibleReviews((current) => current.map((review) => (
                review.productId === item.productId && review.customerName === item.customerName
                  ? { ...review, rating }
                  : review
              )))}
            ><Star size={21} fill={item.rating !== null && rating <= item.rating ? "currentColor" : "none"} /></button>)}
          </div>
          <label>Tu comentario<textarea value={item.comment} maxLength={1000} rows={3} onChange={(event) => setEligibleReviews((current) => current.map((review) => (
            review.productId === item.productId && review.customerName === item.customerName
              ? { ...review, comment: event.target.value }
              : review
          )))} placeholder="Cuéntanos qué te gustó o qué mejorarías" /></label>
          <label className="guest-review-anonymous"><input type="checkbox" checked={!item.displayName} onChange={(event) => setEligibleReviews((current) => current.map((review) => (
            review.productId === item.productId && review.customerName === item.customerName
              ? { ...review, displayName: event.target.checked ? "" : review.customerName.slice(0, 80) }
              : review
          )))} /> Publicar de forma anónima</label>
          <small>{item.displayName ? `Se publicará como ${item.displayName}.` : "Tu nombre no aparecerá en la reseña."}</small>
          <button type="button" className="button button-dark" disabled={!item.rating || !item.comment.trim() || savingReviewKey === key} onClick={() => void submitReview(item)}>
            {savingReviewKey === key ? "Guardando…" : saved ? "Actualizar reseña" : "Publicar reseña"}
          </button>
        </article>;
      })}</div>
    </section> : <section className="guest-access-card" role="status" aria-live="polite">
      <span className="eyebrow">{table.tableName === "Conectando con la mesa…" ? "SOLICITUD DE ACCESO AL MENÚ" : `${table.tableName.toLocaleUpperCase("es")} · ACCESO AL MENÚ`}</span>
      <h1>{sessionStatus === "unavailable" && !locationEnabled ? "Mesa o silla no habilitada" : sessionStatus === "rejected" ? "Solicitud rechazada" : sessionStatus === "requesting" ? "Enviando solicitud" : waitingForApproval ? "Esperando al mesero" : sessionStatus === "closed" ? "¡Gracias por tu visita!" : "Confirma tu acceso"}</h1>
      {sessionStatus === "loading" && <p>Verificando el código QR de esta mesa…</p>}
      {sessionStatus === "not_started" && <>
        <p>Por seguridad del negocio y tuya, el personal debe aprobar esta solicitud antes de que puedas ver el menú o pedir.</p>
        <form onSubmit={(event) => void submitAccessRequest(event)}>
          <label className="guest-identity-name">Tu nombre<input autoFocus autoComplete="name" maxLength={80} value={alias} onChange={(event) => setAlias(event.target.value)} placeholder="Escribe tu nombre" required /></label>
          {(sendError || orderError) && <p className="form-error" role="alert">{sendError || orderError}</p>}
          <button type="submit" className="button button-dark" disabled={!alias.trim() || requestingAccess}>{requestingAccess ? "Enviando solicitud…" : "Solicitar aprobación"}</button>
        </form>
      </>}
      {sessionStatus === "requesting" && <p>Enviando tu solicitud de acceso. El menú permanecerá oculto hasta que el mesero o administrador la apruebe.</p>}
      {waitingForApproval && <><p>{accessRequestName ? `${accessRequestName}, tu solicitud fue enviada.` : "Tu solicitud fue enviada."} El menú aparecerá aquí cuando el mesero o administrador la apruebe.</p>{(sendError || orderError) && <p className="form-error" role="alert">{sendError || orderError}</p>}<button type="button" className="button button-light" disabled={cancellingAccess} onClick={() => void cancelAccess()}>{cancellingAccess ? "Cancelando…" : "Cancelar mi solicitud"}</button></>}
      {sessionStatus === "rejected" && <>
        <p>El personal rechazó la solicitud de acceso. Puedes confirmar tu ubicación con el mesero y enviar una nueva solicitud.</p>
        <form onSubmit={(event) => void submitAccessRequest(event)}>
          <label className="guest-identity-name">Tu nombre<input autoComplete="name" maxLength={80} value={alias} onChange={(event) => setAlias(event.target.value)} placeholder="Escribe tu nombre" required /></label>
          {(sendError || orderError) && <p className="form-error" role="alert">{sendError || orderError}</p>}
          <button type="submit" className="button button-dark" disabled={!alias.trim() || requestingAccess}>{requestingAccess ? "Enviando solicitud…" : "Volver a solicitar acceso"}</button>
        </form>
      </>}
      {sessionStatus === "closed" && <>
        <p>{accessRequestName ? `Gracias, ${accessRequestName}.` : "Gracias por visitarnos."} La sesión de esta mesa fue cerrada.</p>
        <p>Si realizaste una compra pagada, puedes compartir tu opinión desde una pantalla aparte.</p>
        <button type="button" className="button button-light guest-review-open-button" onClick={() => void openReviewScreen()}>Dejar reseñas de productos</button>
        {receipts.length > 0
          ? <>
            <p>Descarga tus comprobantes de pago. Son documentos internos, no facturas electrónicas.</p>
            <div className="guest-receipt-downloads">{receipts.map((receipt) => <button key={receipt.number} type="button" className="button button-dark" disabled={downloadingReceipt} onClick={() => downloadReceipt(receipt)}>{downloadingReceipt ? "Preparando PDF…" : `Descargar comprobante ${receipt.number} en PDF`}</button>)}</div>
            {receiptDownloadError && <p className="form-error" role="alert">{receiptDownloadError}</p>}
          </>
          : <p>Si necesitas el comprobante de pago, solicítalo al personal.</p>}
        {!locationEnabled ? <p>Esta mesa o silla no está habilitada. Pide al personal que la habilite o escanea el QR de otra ubicación.</p> : !reconnecting ? <button type="button" className="button button-light" onClick={() => setReconnecting(true)}>Solicitar acceso nuevamente</button> : <form onSubmit={(event) => void submitAccessRequest(event)}>
          <p>El personal debe aprobar tu nueva conexión antes de que puedas ordenar.</p>
          <label className="guest-identity-name">Tu nombre<input autoComplete="name" maxLength={80} value={alias} onChange={(event) => setAlias(event.target.value)} placeholder="Escribe tu nombre" required /></label>
          {(sendError || orderError) && <p className="form-error" role="alert">{sendError || orderError}</p>}
          <button type="submit" className="button button-dark" disabled={!alias.trim() || requestingAccess}>{requestingAccess ? "Enviando solicitud…" : "Solicitar aprobación"}</button>
        </form>}
      </>}
      {sessionStatus === "unavailable" && <p>{orderError || "No se pudo verificar este código QR. Comprueba que sea el código correcto de tu mesa."}</p>}
      {(sessionStatus === "requesting" || sessionStatus === "awaiting_approval") && (sendError || orderError) && <p className="form-error" role="alert">{sendError || orderError}</p>}
    </section>}
    </main>;
  }
  return (
    <div className="guest-page" data-guest-section={activeGuestSection}>
      <header className="guest-header">
        {showBack && <button className="guest-back" onClick={onClose}>Volver a la administración</button>}
        <div className="guest-brand"><BrandLogo logoUrl={logoUrl} businessName={businessName} /><strong>{businessName}</strong></div>
        <div className="guest-header-actions"><button className="icon-button guest-theme-toggle" aria-label={theme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro"} onClick={onToggleTheme}>{theme === "dark" ? <span>☀</span> : <span>☾</span>}</button><button className="guest-cart" onClick={() => navigateGuestSection("order")}><ShoppingBag size={17} /> {cartCount ? "Carrito" : "Mi pedido"} <b>{cartCount || myOrderCount}</b></button></div>
      </header>

      <div className={`guest-intro ${introCollapsed ? "guest-intro-collapsed" : ""}`}>
        {introCollapsed ? <>
          <div className="guest-compact-identity">
            <strong>{customerName}</strong>
            <span>{table.tableName} · {currentSeatIndex === null ? "Silla sin asignar" : `Silla ${currentSeatIndex + 1}`}</span>
          </div>
          <button type="button" className="guest-intro-toggle compact" aria-label="Mostrar detalles del menú" aria-expanded="false" onClick={() => setIntroCollapsed(false)}><ChevronDown size={17} /></button>
          <div className="guest-waiter-call guest-waiter-call-compact">
            <button type="button" className={`button ${waiterCall?.status === "pending" ? "button-light" : "button-dark"}`} onClick={() => void requestWaiter()} disabled={!canOrder || !qrToken || callingWaiter || waiterCall?.status === "pending"}>
              <BellRing size={15} /> {callingWaiter ? "Avisando…" : waiterCall?.status === "pending" ? "Mesero avisado" : waiterCall?.status === "attended" ? "Llamar otra vez" : "Llamar mesero"}
            </button>
            {waiterCallMessage && <span role="status">{waiterCallMessage}</span>}
            {waiterCallError && <p className="form-error" role="alert">{waiterCallError}</p>}
          </div>
        </> : <>
          <div className="guest-intro-topline">
            <span className="guest-intro-kicker"><i /> {table.tableName.toLocaleUpperCase("es")} · MENÚ DIGITAL</span>
            <button type="button" className="guest-intro-toggle" aria-expanded="true" onClick={() => setIntroCollapsed(true)}><ChevronUp size={14} /> Minimizar</button>
          </div>
          <h1>Algo rico<br />está por venir.</h1>
          <p>Explora la carta y sigue el estado de tu pedido desde aquí.</p>
          {members.length > 0 && <label className="guest-member-picker"><span><strong>¿Ya te registraste?</strong><small>Selecciona tu nombre para recuperar tus pedidos.</small></span><select value={members.find((member) => member.toLocaleLowerCase("es") === alias.trim().toLocaleLowerCase("es")) ?? ""} onChange={(event) => {
            const member = event.target.value;
            setAlias(member);
            if (member) navigateGuestSection("order");
          }} aria-label="Selecciona un cliente registrado"><option value="">Elegir cliente registrado</option>{members.map((member) => <option value={member} key={member}>{member}</option>)}</select></label>}
          <label className="guest-alias">Tu nombre o alias <span className="guest-alias-hint">Escríbelo para reconocer tu pedido; si lo dejas vacío, usaremos {defaultCustomerName}.</span><input value={alias} onChange={(event) => setAlias(event.target.value)} maxLength={28} placeholder={defaultCustomerName} aria-label="Tu nombre o alias" list="known-table-members" autoComplete="name" /><datalist id="known-table-members">{members.map((member) => <option value={member} key={member} />)}</datalist></label>
          {table.seatIndex !== null && table.seatIndex !== undefined
            ? <span className="guest-alias guest-assigned-seat">Tu QR corresponde a Silla {table.seatIndex + 1}</span>
            : table.seats > 0 && <label className="guest-alias guest-seat">¿En qué silla estás?<select value={seatIndex === null ? "" : seatIndex} onChange={(event) => setSeatIndex(event.target.value === "" ? null : Number(event.target.value))}><option value="">Sin asignar</option>{Array.from({ length: table.seats }, (_, index) => <option value={index} key={index}>Silla {index + 1}</option>)}</select></label>}
          <div className="guest-waiter-call">
            <button type="button" className={`button ${waiterCall?.status === "pending" ? "button-light" : "button-dark"}`} onClick={() => void requestWaiter()} disabled={!canOrder || !qrToken || callingWaiter || waiterCall?.status === "pending"}>
              <BellRing size={15} /> {callingWaiter ? "Avisando…" : waiterCall?.status === "pending" ? "Mesero avisado" : waiterCall?.status === "attended" ? "Llamar otra vez" : "Llamar al mesero"}
            </button>
            {waiterCallMessage && <span role="status">{waiterCallMessage}</span>}
            {waiterCallError && <p className="form-error" role="alert">{waiterCallError}</p>}
          </div>
        </>}
      </div>
      {sessionStatus !== "open" && <div className={`guest-session-banner ${sessionStatus === "closed" ? "closed" : ""}`} role="status">
        {sessionStatus === "loading" ? "Verificando la sesión de esta mesa…" : sessionStatus === "closed" ? "El personal cerró la sesión de esta mesa. Pídele que abra una nueva para volver a ordenar." : "Este menú solo permite ordenar al escanear el código QR asignado a la mesa."}
      </div>}

      <div className="guest-menu-tools">
        <label className="guest-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={activeGuestSection === "offers" ? "Buscar ofertas..." : "Buscar algo rico..."} aria-label={activeGuestSection === "offers" ? "Buscar ofertas" : "Buscar productos del menú"} /></label>
        {activeGuestSection === "menu"
          ? <div className="guest-category-tabs" aria-label="Categorías del menú">
            <button className={activeCategory === "all" ? "selected" : ""} onClick={() => selectCategory("all")}>Todo</button>
            {categories.map((category) => <button key={category.id} className={activeCategory === category.id ? "selected" : ""} onClick={() => selectCategory(category.id)}>{category.name}</button>)}
          </div>
          : <div className="guest-offers-heading"><Sparkles size={17} /><div><strong>Ofertas especiales</strong><span>{offersCount ? `${offersCount} disponibles` : "No hay ofertas activas por ahora"}</span></div></div>}
      </div>

      <main className="feed-scroll" ref={feedScrollRef}>
        {dishes.map((dish, index) => {
          const color = ["feed-terracotta", "feed-green", "feed-sand"][index % 3];
          const discount = dish.discount?.currentlyActive ? dish.discount : null;
          const appliedDiscount = discount ? discount.kind === "percent" ? `${discount.value}% menos` : `−${formatMoney(discount.amount)}` : "";
          const imageUrls = dish.imageUrls?.length ? dish.imageUrls : dish.imageUrl ? [dish.imageUrl] : [];
          const orderable = isProductOrderable(dish);
          return <article className={`dish-feed-card ${color} ${orderable ? "" : "dish-unavailable"} ${discount ? "dish-offer-card" : ""}`} key={dish.id}>
            <div className="dish-decoration decor-one" /><div className="dish-decoration decor-two" />
            <div className="dish-card-top"><span><Sparkles size={13} /> {categories.find((category) => category.id === dish.categoryId)?.name.toLocaleUpperCase("es")}</span><span>{String(index + 1).padStart(2, "0")} / {String(dishes.length).padStart(2, "0")}</span></div>
            {discount && <div className="offer-glass-badge"><strong>{appliedDiscount}</strong><span>{discount.reason}</span></div>}
            <ProductImageGallery images={imageUrls} emoji={dish.emoji} name={dish.name} className="dish-emoji" />
            <div className="dish-card-content"><span className="dish-location">CASA OLIVA <i /> HECHO CON CARIÑO</span><button type="button" className="dish-description-trigger" onClick={() => openDishDetails(dish)}><h2>{dish.name}</h2><p>{dish.description || "Toca para conocer más sobre este producto."}</p><span>Ver descripción y opiniones</span></button><div className="dish-price-row"><strong className={discount ? "discount-price" : ""}>{formatMoney(dish.price)}{discount && <del>{formatMoney(dish.basePrice ?? dish.price)}</del>}</strong><button onClick={() => orderable ? addToCart(dish.id) : removeFromCart(dish.id)} disabled={!orderable && !cart[dish.id]}><>{!orderable && cart[dish.id] ? <Minus size={16} /> : <Plus size={16} />}{!orderable ? cart[dish.id] ? `Quitar (${cart[dish.id]})` : dish.dailyRemaining === 0 ? "Agotado hoy" : "No disponible" : cart[dish.id] ? `Agregar (${cart[dish.id]})` : "Agregar"}</></button></div></div>
            <div className="dish-side-actions"><button onClick={() => setLiked((current) => current.includes(dish.id) ? current.filter((id) => id !== dish.id) : [...current, dish.id])} aria-label={liked.includes(dish.id) ? "Quitar de favoritos" : "Agregar a favoritos"}><Heart size={19} fill={liked.includes(dish.id) ? "currentColor" : "none"} /></button><span>{liked.includes(dish.id) ? "Te gusta" : "Favorito"}</span></div>
            <div className="feed-progress"><i style={{ width: `${((index + 1) / Math.max(dishes.length, 1)) * 100}%` }} /></div>
          </article>;
        })}
        {!dishes.length && <div className="guest-empty-results"><Search size={22} /><strong>No encontramos ese platillo</strong><span>Prueba con otra búsqueda o categoría.</span></div>}

        <section className="guest-orders-section" id="my-orders">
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
            {cartCount > 0 && <section className="guest-cart-preview" aria-label="Artículos que enviarás en tu pedido">
              <header><div><strong>Revisa tu pedido</strong><small>Estos productos se enviarán al restaurante.</small></div><span>{cartCount} {cartCount === 1 ? "artículo" : "artículos"}</span></header>
              <div className="guest-cart-lines">{Object.entries(cart).map(([productId, quantity]) => {
                const product = products.find((item) => item.id === productId);
                if (!product) return <p className="form-error" key={productId}>Un producto de tu pedido ya no está disponible en el menú. Quítalo antes de enviar.</p>;
                return <article key={productId}>
                  <span className="guest-cart-emoji" aria-hidden="true">{product.emoji}</span>
                  <div className="guest-cart-copy"><strong>{product.name}</strong><small>{formatMoney(product.price)} por unidad{!isProductOrderable(product) ? product.dailyRemaining === 0 ? " · Agotado hoy" : " · No disponible" : ""}</small></div>
                  <div className="guest-cart-quantity" aria-label={`Cantidad de ${product.name}`}>
                    <button type="button" aria-label={`Quitar una unidad de ${product.name}`} onClick={() => removeFromCart(productId)}><Minus size={13} /></button>
                    <span>{quantity}</span>
                    <button type="button" aria-label={`Agregar una unidad de ${product.name}`} disabled={!isProductOrderable(product)} onClick={() => addToCart(productId)}><Plus size={13} /></button>
                  </div>
                  <strong className="guest-cart-line-total">{formatMoney(product.price * quantity)}</strong>
                </article>;
              })}</div>
              <footer><span>{cartCount} {cartCount === 1 ? "producto" : "productos"} · Subtotal {formatMoney(cartSubtotal)}{pricing.taxEnabled ? ` · IVA ${pricing.taxRate}% ${formatMoney(cartTax)}` : ""}{pricing.serviceChargeEnabled ? ` · Servicio ${pricing.serviceChargeRate}% ${formatMoney(cartServiceCharge)}` : ""}</span><strong>Total {formatMoney(cartTotal)}</strong></footer>
              {cartHasUnavailableItems && <p className="form-error" role="alert">Quita los productos agotados o no disponibles antes de enviar.</p>}
              <button className="button guest-request-order-button" onClick={() => void submitOrder()} disabled={!canOrder || sending || cartHasUnavailableItems}>{sending ? "Solicitando orden…" : "Solicitar orden"} <ArrowRight size={15} /></button>
            </section>}
          </div>

          {activeGuestSection === "order" && <button type="button" className="button guest-payment-nav-button" onClick={() => navigateGuestSection("shared")}>
            Solicitar cobro de mi cuenta
          </button>}
          <div className="table-account-card">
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
              {paymentMethod === "sinpe" && <div className="guest-sinpe-fields"><label>Referencia SINPE<input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} maxLength={80} required placeholder="Referencia de la transferencia" /></label><label>Teléfono del pagador<input type="tel" value={payerPhone} onChange={(event) => setPayerPhone(event.target.value)} maxLength={24} minLength={8} required placeholder="8888-8888" /></label><label className="guest-proof-upload">Captura del comprobante<input ref={paymentProofInputRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setPaymentProof(event.target.files?.[0] ?? null)} required /><small>{paymentProof ? `${paymentProof.name} · ${(paymentProof.size / 1024 / 1024).toFixed(1)} MB` : "PNG, JPEG o WEBP · máximo 5 MB"}</small></label>{paymentProofPreview && <div className="guest-proof-preview"><img src={paymentProofPreview} alt={`Vista previa de ${paymentProof?.name ?? "el comprobante SINPE"}`} /><button type="button" className="button button-light button-small" disabled={requestingPayment} onClick={() => { setPaymentProof(null); if (paymentProofInputRef.current) paymentProofInputRef.current.value = ""; }}>Quitar imagen</button></div>}</div>}
              <p className="guest-payment-method-note">{paymentMethod === "cash" ? "El personal recibirá el efectivo y confirmará el pago desde caja." : paymentMethod === "card" ? "El personal llevará el datáfono a tu mesa; no ingreses datos de tarjeta aquí." : "La captura se guarda de forma privada y caja verificará la transferencia antes de confirmarla."}</p>
              {paymentRequest && <div className={`guest-payment-status ${paymentRequest.status}`} role="status"><strong>{paymentStatusLabel}</strong><span>{paymentRequest.folio} · {paymentRequest.method === "sinpe" ? "SINPE Móvil" : paymentRequest.method === "card" ? "Tarjeta" : "Efectivo"} · {formatMoney(paymentRequest.amount)}</span>{paymentRequest.status === "rejected" && <small>{paymentRequest.rejectionReason || "Verifica con el personal y vuelve a solicitar el cobro cuando estés listo."}</small>}{paymentRequest.receipt && <button type="button" className="button button-light button-small" disabled={downloadingReceipt} onClick={() => downloadReceipt(paymentRequest.receipt)}>{downloadingReceipt ? "Preparando PDF…" : "Descargar comprobante PDF"}</button>}</div>}
              {(paymentError || orderError || receiptDownloadError) && <p className="form-error" role="alert">{paymentError || orderError || receiptDownloadError}</p>}
              <button className="button button-dark" type="submit" disabled={!canOrder || paymentAmount <= 0 || requestingPayment || paymentRequest?.status === "pending"}>{requestingPayment ? "Enviando solicitud…" : paymentRequest?.status === "pending" ? "Solicitud enviada" : paymentRequest?.status === "rejected" ? "Pagar de nuevo" : paymentMethod === "sinpe" ? "Enviar comprobante a caja" : "Solicitar que me cobren"}</button>
            </form>
          </div>
          {sendError && <p className="form-error" role="alert">{sendError}</p>}
        </section>
      </main>

      {cartCount > 0 && activeGuestSection !== "order" && <button className="floating-cart" onClick={() => navigateGuestSection("order")}><ShoppingBag size={17} /> Revisar pedido <span>{cartCount} · {formatMoney(cartTotal)}</span></button>}
      {selectedDish && <div className="dish-detail-backdrop" onClick={() => setSelectedDish(null)}>
        <section className="dish-detail-modal" role="dialog" aria-modal="true" aria-labelledby="dish-detail-title" onClick={(event) => event.stopPropagation()}>
          <button type="button" className="dish-detail-close" aria-label="Cerrar descripción" onClick={() => setSelectedDish(null)}>×</button>
          <ProductImageGallery key={selectedDish.id} images={selectedDish.imageUrls?.length ? selectedDish.imageUrls : selectedDish.imageUrl ? [selectedDish.imageUrl] : []} emoji={selectedDish.emoji} name={selectedDish.name} className="dish-detail-gallery" />
          <div className="dish-detail-copy"><span>{categories.find((category) => category.id === selectedDish.categoryId)?.name ?? "Menú"}{selectedDish.discount?.currentlyActive ? ` · ${selectedDish.discount.reason}` : ""}</span><h2 id="dish-detail-title">{selectedDish.name}</h2><p>{selectedDish.description || "Este producto aún no tiene una descripción."}</p>{qrToken && sessionStatus === "open" && <small className="guest-tracking-notice">El tiempo de consulta de este producto se registra para el análisis del restaurante.</small>}<strong>{formatMoney(selectedDish.price)}{selectedDish.discount?.currentlyActive && <del>{formatMoney(selectedDish.basePrice ?? selectedDish.price)}</del>}</strong>
            <section className="dish-reviews" aria-label={`Reseñas de ${selectedDish.name}`}>
              <h3>Opiniones de clientes</h3>
              {productReviewsLoading && <small>Cargando reseñas…</small>}
              {productReviewsError && <p className="form-error" role="alert">{productReviewsError}</p>}
              {productReviews && (productReviews.reviewCount
                ? <>
                  <div className="dish-review-summary"><span>{productReviews.averageRating.toFixed(1)} / 5</span><span className="guest-review-stars static">{[1, 2, 3, 4, 5].map((rating) => <Star key={rating} size={14} fill={rating <= Math.round(productReviews.averageRating) ? "currentColor" : "none"} />)}</span><small>{productReviews.reviewCount} {productReviews.reviewCount === 1 ? "reseña" : "reseñas"}</small></div>
                  {productReviews.reviews.map((review, index) => <article className="dish-review-item" key={`${review.createdAt}-${index}`}><strong>{review.displayName || "Anónimo"}</strong><span className="guest-review-stars static">{[1, 2, 3, 4, 5].map((rating) => <Star key={rating} size={12} fill={rating <= review.rating ? "currentColor" : "none"} />)}</span><p>{review.comment}</p></article>)}
                </>
                : <small>Aún no hay reseñas.</small>)}
            </section>
            <button type="button" className="button button-dark" disabled={!isProductOrderable(selectedDish)} onClick={() => { addToCart(selectedDish.id); setSelectedDish(null); }}><Plus size={15} /> {isProductOrderable(selectedDish) ? "Agregar al pedido" : selectedDish.dailyRemaining === 0 ? "Agotado hoy" : "No disponible"}</button>
          </div>
        </section>
      </div>}
      {paymentThanksOpen && <div className="guest-payment-thanks-backdrop" onClick={() => setPaymentThanksOpen(false)}>
        <section className="guest-payment-thanks" role="dialog" aria-modal="true" aria-labelledby="guest-payment-thanks-title" onClick={(event) => event.stopPropagation()}>
          <div className="guest-payment-thanks-icon"><Check size={27} strokeWidth={2.5} /></div>
          <span className="eyebrow">PAGO CONFIRMADO</span>
          <h2 id="guest-payment-thanks-title">¡Gracias por tu pago{confirmedCustomer ? `, ${confirmedCustomer}` : ""}!</h2>
          <p>El personal confirmó tu pago y la cuenta de la mesa quedó actualizada. ¡Esperamos que disfrutes tu visita!</p>
          {confirmedPayment && <div className="guest-payment-thanks-receipt"><span>{confirmedPayment.folio} · {confirmedPayment.method === "sinpe" ? "SINPE Móvil" : confirmedPayment.method === "card" ? "Tarjeta" : "Efectivo"}</span><strong>{formatMoney(confirmedPayment.amount)}</strong></div>}
          {confirmedPayment?.receipt && <button type="button" className="button button-dark" disabled={downloadingReceipt} onClick={() => downloadReceipt(confirmedPayment.receipt)}>{downloadingReceipt ? "Preparando PDF…" : "Descargar comprobante en PDF"}</button>}
          <button type="button" className="button button-dark" onClick={() => setPaymentThanksOpen(false)}>Seguir disfrutando</button>
        </section>
      </div>}
      {identityModalOpen && sessionStatus === "open" && <div className="guest-identity-backdrop">
        <section className="guest-payment-thanks guest-identity-modal" role="dialog" aria-modal="true" aria-labelledby="guest-identity-title">
          <div className="guest-payment-thanks-icon"><UsersRound size={25} /></div>
          <span className="eyebrow">IDENTIFICACIÓN DE LA MESA</span>
          <h2 id="guest-identity-title">¿Cómo te llamas?</h2>
          <p>Confirma que estás en <strong>{table.tableName}{table.seatIndex !== null && table.seatIndex !== undefined ? ` · Silla ${table.seatIndex + 1}` : ""}</strong>. Si el QR no corresponde a tu ubicación, avisa al mesero antes de continuar.</p>
          <label className="guest-identity-name">Nombre<input autoFocus autoComplete="name" maxLength={28} value={alias} onChange={(event) => setAlias(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && alias.trim()) { setIdentityConfirmed(true); setIdentityModalOpen(false); } }} placeholder="Tu nombre" /></label>
          <p>{requireOrderApproval ? "Por seguridad tuya y del negocio, cada pedido se enviará al mesero para que lo apruebe antes de llegar a cocina." : "Tu pedido se enviará directamente a cocina."}</p>
          <button type="button" className="button button-dark" disabled={!alias.trim()} onClick={() => { setIdentityConfirmed(true); setIdentityModalOpen(false); }}>Continuar al menú</button>
        </section>
      </div>}
      {orderConfirmationOpen && <div className="guest-payment-thanks-backdrop" onClick={() => setOrderConfirmationOpen(false)}>
        <section className="guest-payment-thanks" role="dialog" aria-modal="true" aria-labelledby="guest-order-confirmation-title" onClick={(event) => event.stopPropagation()}>
          <div className="guest-payment-thanks-icon"><Check size={27} strokeWidth={2.5} /></div>
          <span className="eyebrow">{sentOrderApproved ? "PEDIDO RECIBIDO" : "REVISIÓN DE SEGURIDAD"}</span>
          <h2 id="guest-order-confirmation-title">{sentOrderApproved ? "Tu pedido va a cocina" : "Solicitud enviada para aprobación"}</h2>
          <p>{sentOrderApproved ? "El restaurante recibió tu pedido y ya lo está enviando a cocina." : `El mesero revisará tu pedido para confirmar que corresponde a ${table.tableName}${table.seatIndex !== null && table.seatIndex !== undefined ? ` · Silla ${table.seatIndex + 1}` : ""}. Te avisaremos aquí cuando cambie su estado.`}</p>
          <button type="button" className="button button-dark" onClick={() => setOrderConfirmationOpen(false)}>Entendido</button>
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
