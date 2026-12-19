import { useEffect, useMemo, useState } from "react";
import { Check, CreditCard, Plus, QrCode, Search, ShoppingBag, UserCheck, Users, XCircle } from "lucide-react";
import { useCurrency } from "../app/currency";
import { dashboardRequest } from "../app/api";
import { getSeatOrderStatus, isPaidAndDeliveredOrder, type FeeSettings, type GuestOrder, type OrderTarget, type RestaurantFloor, type MenuCategory, type MenuProduct } from "./models";
import OrderComposer from "./OrderComposer";
import QrScanner from "./QrScanner";
import PaymentRequestInbox from "./PaymentRequestInbox";

type Props = {
  csrfToken: string;
  orders: GuestOrder[];
  floors: RestaurantFloor[];
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  initialTarget: OrderTarget | null;
  onTargetUsed: () => void;
  canManage: boolean;
  canDeliver: boolean;
  canManageSessions: boolean;
  canViewPayments: boolean;
  isWaiterApp?: boolean;
  onChangeStatus: (orderId: string, itemId: string, status: "ready" | "delivered") => void;
  onCreateOrder: (target: OrderTarget, customer: string, lines: { productId: string; quantity: number }[]) => Promise<void>;
  onOpenPayments: (target: OrderTarget | null) => void;
  onApproveOrder: (orderId: string) => Promise<void>;
  onReviewOrderItem: (orderId: string, itemId: string, action: "approve" | "reject", reason: string) => Promise<void>;
  onVoidOrder: (orderId: string, reason: string) => Promise<void>;
  onCloseSession: (target: OrderTarget) => Promise<void>;
  onPaymentReviewed: () => Promise<void>;
  onResolveQr?: (qrToken: string) => Promise<OrderTarget>;
  onCreateAssistedOrder?: (target: OrderTarget, customer: string, lines: { productId: string; quantity: number }[], password: string, qrToken: string) => Promise<void>;
};

function Orders({ csrfToken, orders, floors, categories, products, pricing, initialTarget, onTargetUsed, canManage, canDeliver, canManageSessions, canViewPayments, isWaiterApp = false, onChangeStatus, onCreateOrder, onOpenPayments, onApproveOrder, onReviewOrderItem, onVoidOrder, onCloseSession, onPaymentReviewed, onResolveQr, onCreateAssistedOrder }: Props) {
  const { formatMoney } = useCurrency();
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerTarget, setComposerTarget] = useState<OrderTarget | null>(null);
  const [composerError, setComposerError] = useState("");
  const [assistedOrder, setAssistedOrder] = useState(false);
  const [scannedQrToken, setScannedQrToken] = useState("");
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "delivered">("all");
  const [blockedLocations, setBlockedLocations] = useState<{ floorId: string; tableId: number; seatIndex: number | null }[]>([]);
  const [blockedError, setBlockedError] = useState("");
  const [blockedRefresh, setBlockedRefresh] = useState(0);
  const [reopening, setReopening] = useState(false);
  const floorKey = floors.map((floor) => floor.id).sort().join("\u0000");
  useEffect(() => {
    if (!isWaiterApp || !canManageSessions) return;
    let active = true;
    const load = async () => {
      try {
        const results = await Promise.all((floorKey ? floorKey.split("\u0000") : []).map((floorId) =>
          dashboardRequest<{ blockedAccess: typeof blockedLocations }>(`/api/orders/sessions/?${new URLSearchParams({ floorId })}`, "GET", csrfToken),
        ));
        if (results.some((result) => !Array.isArray(result.blockedAccess))) throw new Error("Actualiza y reinicia Mesa para consultar las ubicaciones bloqueadas.");
        if (active) { setBlockedLocations(results.flatMap((result) => result.blockedAccess)); setBlockedError(""); }
      } catch (error) {
        if (active) setBlockedError(error instanceof Error ? error.message : "No se pudieron consultar las ubicaciones bloqueadas.");
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [csrfToken, floorKey, isWaiterApp, canManageSessions, blockedRefresh]);
  const reopenLocation = async (location: { floorId: string; tableId: number; seatIndex: number | null }) => {
    if (reopening) return;
    setReopening(true);
    setBlockedError("");
    try {
      await dashboardRequest("/api/orders/sessions/", "POST", csrfToken, { ...location, action: "open" });
      setBlockedRefresh((value) => value + 1);
    } catch (error) {
      setBlockedError(error instanceof Error ? error.message : "No se pudo habilitar la ubicación.");
    } finally {
      setReopening(false);
    }
  };
  const activeOrders = useMemo(
    () => orders.filter((order) => !isPaidAndDeliveredOrder(order)),
    [orders],
  );
  const filteredOrders = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("es");
    return activeOrders.filter((order) => {
      const values = [order.id, order.customer, order.tableName, order.floorName ?? "", order.createdAt, ...order.items.map((item) => item.name)];
      const matchesSearch = !query || values.some((value) => value.toLocaleLowerCase("es").includes(query));
      const statuses = order.items.map((item) => item.status);
      const matchesStatus = statusFilter === "all"
        || (statusFilter === "active" && statuses.some((status) => status !== "delivered"))
        || (statusFilter === "delivered" && statuses.includes("delivered"));
      return matchesSearch && matchesStatus;
    });
  }, [activeOrders, search, statusFilter]);
  const groupedOrders = useMemo(() => {
    const groups = new Map<string, GuestOrder[]>();
    for (const order of filteredOrders) {
      const key = `${order.floorId ?? ""}:${order.tableId ?? order.tableName}`;
      groups.set(key, [...(groups.get(key) ?? []), order]);
    }
    return [...groups.entries()];
  }, [filteredOrders]);
  const activeItems = filteredOrders.flatMap((order) => order.items).filter((item) => item.status !== "delivered").reduce((sum, item) => sum + item.quantity, 0);
  const deliveredItems = filteredOrders.flatMap((order) => order.items).filter((item) => item.status === "delivered").reduce((sum, item) => sum + item.quantity, 0);
  const total = filteredOrders.reduce((sum, order) => sum + (order.total ?? order.items.reduce((orderSum, item) => orderSum + item.quantity * item.unitPrice, 0)), 0);
  const openComposer = (target: OrderTarget | null) => {
    setComposerTarget(target);
    setComposerError("");
    setAssistedOrder(false);
    setScannedQrToken("");
    setComposerOpen(true);
  };

  useEffect(() => {
    if (!initialTarget) return;
    openComposer(initialTarget);
    onTargetUsed();
  }, [initialTarget]);

  const createOrder = async (target: OrderTarget, customer: string, lines: { productId: string; quantity: number }[], password: string) => {
    try {
      if (assistedOrder) {
        if (!onCreateAssistedOrder || !scannedQrToken) throw new Error("Escanea de nuevo el QR de la mesa antes de registrar el pedido.");
        await onCreateAssistedOrder(target, customer, lines, password, scannedQrToken);
        setAssistedOrder(false);
        setScannedQrToken("");
      } else {
        await onCreateOrder(target, customer, lines);
      }
      setComposerOpen(false);
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : "No se pudo enviar el pedido.");
    }
  };

  const resolveScannedQr = (value: string) => {
    let token = value.trim();
    try {
      token = new URL(token).searchParams.get("qrToken") ?? "";
    } catch {
      if (token.includes("?")) token = new URLSearchParams(token.split("?")[1]).get("qrToken") ?? "";
    }
    if (!token || !onResolveQr) {
      setComposerError("No se pudo leer un código QR válido de mesa.");
      return;
    }
    setComposerError("");
    void onResolveQr(token).then((target) => {
      setComposerTarget(target);
      setScannedQrToken(token);
      setAssistedOrder(true);
      setComposerOpen(true);
    }).catch((error: unknown) => {
      setComposerError(error instanceof Error ? error.message : "No se pudo identificar la mesa del QR.");
    });
  };

  const voidOrder = async (order: GuestOrder) => {
    const actionName = order.isApproved === false ? "rechazar" : "anular";
    const reason = window.prompt(`Motivo para ${actionName} el pedido de ${order.customer} (máximo 240 caracteres):`);
    if (reason === null) return;
    if (!reason.trim()) {
      window.alert("Escribe un motivo para continuar.");
      return;
    }
    try {
      await onVoidOrder(order.id, reason.trim());
    } catch (error) {
      window.alert(error instanceof Error ? error.message : `No se pudo ${actionName} el pedido.`);
    }
  };

  const runOrderAction = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "No se pudo actualizar el pedido.");
    }
  };

  const reviewOrderItem = async (order: GuestOrder, itemId: string, action: "approve" | "reject", itemName: string) => {
    let reason = "";
    if (action === "reject") {
      const enteredReason = window.prompt(`Motivo para rechazar ${itemName} (máximo 240 caracteres):`);
      if (enteredReason === null) return;
      reason = enteredReason.trim();
      if (!reason) {
        window.alert("Escribe un motivo para rechazar este producto.");
        return;
      }
    }
    await runOrderAction(() => onReviewOrderItem(order.id, itemId, action, reason));
  };

  return (
    <div className="page-content">
      <div className="page-heading">
        <div><div className="eyebrow">ÓRDENES DE TODAS LAS MESAS</div><h1>Pedidos y cuentas</h1><p>Busca órdenes, confirma entregas, cobra y crea pedidos desde la computadora.</p></div>
        <div className="heading-actions">{canViewPayments && <button className="button button-light" onClick={() => onOpenPayments(null)}><CreditCard size={15} /> Panel de cobro</button>}{canManage && isWaiterApp && <button className="button button-light" onClick={() => { setComposerError(""); setQrScannerOpen(true); }}><QrCode size={15} /> Pedido presencial por QR</button>}{canManage && <button className="button button-dark" onClick={() => openComposer(null)}><Plus size={16} /> Nuevo pedido</button>}</div>
      </div>
      {composerError && !composerOpen && <p className="form-error" role="alert">{composerError}</p>}
      {isWaiterApp && canManage && <PaymentRequestInbox csrfToken={csrfToken} canReview title="Solicitudes de cobro de las mesas" onReviewed={onPaymentReviewed} />}
      {isWaiterApp && canManageSessions && (blockedLocations.length > 0 || blockedError) && <section className="waiter-blocked-locations" aria-label="Ubicaciones no habilitadas">
        <h2>Ubicaciones no habilitadas</h2>
        <p>Habilita la ubicación cuando pueda recibir nuevos clientes.</p>
        {blockedError && <p className="form-error" role="alert">{blockedError}</p>}
        {blockedLocations.map((location) => {
          const floor = floors.find((item) => item.id === location.floorId);
          const table = floor?.tables.find((item) => item.id === location.tableId);
          const parentBlocked = location.seatIndex !== null && blockedLocations.some((item) => item.floorId === location.floorId && item.tableId === location.tableId && item.seatIndex === null);
          return <div key={`${location.floorId}:${location.tableId}:${location.seatIndex}`}>
            <span>{floor?.name ?? location.floorId} · {table?.name ?? `Mesa ${location.tableId}`}{location.seatIndex !== null ? ` · Silla ${location.seatIndex + 1}` : ""}{parentBlocked ? " · Habilita primero la mesa" : ""}</span>
            <button type="button" className="button button-light button-small" disabled={reopening || parentBlocked} onClick={() => void reopenLocation(location)}>Habilitar</button>
          </div>;
        })}
      </section>}
      <section className="order-summary-strip">
        <div><span className="summary-icon amber"><ShoppingBag size={17} /></span><div><strong>{activeItems}</strong><span>Productos pendientes</span></div></div>
        <div><span className="summary-icon green"><Users size={17} /></span><div><strong>{groupedOrders.length}</strong><span>Mesas con pedidos</span></div></div>
        <div><span className="summary-icon blue"><CreditCard size={17} /></span><div><strong>{deliveredItems}</strong><span>Productos entregados</span></div></div>
        <div><span className="summary-icon lavender"><CreditCard size={17} /></span><div><strong>{formatMoney(total)}</strong><span>Total de consumo</span></div></div>
      </section>

      <section className="orders-filter-bar">
        <label><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por comensal, mesa, producto o folio" aria-label="Buscar pedidos" /></label>
        <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)} aria-label="Filtrar por estado">
          <option value="all">Todos los estados</option><option value="active">Pendientes</option><option value="delivered">Entregados</option>
        </select>
      </section>

      {groupedOrders.length ? <section className="table-orders-grid">
        {groupedOrders.map(([key, tableOrders]) => {
          const firstOrder = tableOrders[0];
          const tableName = firstOrder.tableName;
          const tableTotal = tableOrders.reduce((sum, order) => sum + (order.total ?? order.items.reduce((orderSum, item) => orderSum + item.quantity * item.unitPrice, 0)), 0);
          const outstanding = tableOrders.reduce((sum, order) => sum + (order.balanceDue ?? order.total ?? order.items.reduce((sub, item) => sub + item.quantity * item.unitPrice, 0)), 0);
          const tableItems = tableOrders.flatMap((order) => order.items);
          const deliveredCount = tableItems.filter((item) => item.status === "delivered").reduce((sum, item) => sum + item.quantity, 0);
          const itemCount = tableItems.reduce((sum, item) => sum + item.quantity, 0);
          const target: OrderTarget = { floorId: firstOrder.floorId ?? "", floorName: firstOrder.floorName ?? "", tableId: firstOrder.tableId ?? 0, tableName };
          const hasOpenSession = tableOrders.some((order) => order.sessionStatus === "open");
          return <article className="table-order-card" key={key}>
            <header><span className="table-order-icon"><Users size={17} /></span><div><h2>{tableName}</h2><span>{firstOrder.floorName ?? "Salón"} · {tableOrders.length} {tableOrders.length === 1 ? "comensal" : "comensales"} · {tableItems.reduce((sum, item) => sum + item.quantity, 0)} productos</span></div><strong>{formatMoney(tableTotal)}</strong></header>
            <div className="table-member-list">
              {tableOrders.map((order) => <section className="table-member" key={order.id}>
                <div className={`member-order-heading seat-order-${getSeatOrderStatus([order])}`}><span className="customer-avatar">{order.customer.slice(0, 1).toUpperCase()}</span><strong>{order.customer}</strong><span>{order.seatIndex === null || order.seatIndex === undefined ? "Sin silla" : `Silla ${order.seatIndex + 1}`}</span><small>{new Date(order.createdAt).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}</small>{canManage && !order.isApproved && <span className="status-chip pending">Pendiente de aprobación</span>}{canManage && !order.isApproved && <button className="delivery-confirm" onClick={() => void runOrderAction(() => onApproveOrder(order.id))}><UserCheck size={12} /> Aprobar pedido</button>}{canManage && !order.paid && <button className="order-void-action" onClick={() => void voidOrder(order)}><XCircle size={13} />{order.isApproved === false ? " Rechazar" : " Anular"}</button>}</div>
                {order.items.map((item) => {
                  const approvalStatus = item.approvalStatus ?? (order.isApproved === false ? "pending" : "approved");
                  const orderItemStatus = item.status === "delivered"
                    ? "Entregado"
                    : item.status === "ready"
                      ? item.readySource === "waiter"
                        ? `Listo por mesero${item.readyBy ? ` · ${item.readyBy}` : ""}`
                        : "Listo"
                      : item.status === "cooking"
                        ? "Preparando"
                        : "Por entregar";
                  return <div className={`member-order-item ${approvalStatus}`} key={item.id}>
                    <span>{item.quantity}× {item.name}{item.fulfillment === "waiter" && approvalStatus !== "rejected" && <small>Entrega directa del mesero · no pasa por cocina</small>}{approvalStatus === "rejected" && item.approvalReason && <small className="rejected-item-reason">{item.approvalReason}</small>}</span>
                    <span className={`status-chip ${approvalStatus === "pending" ? "pending" : approvalStatus === "rejected" ? "rejected" : item.status}`}>{approvalStatus === "pending" ? "Revisión" : approvalStatus === "rejected" ? "Rechazado" : orderItemStatus}</span>
                    <strong>{approvalStatus === "rejected" ? "Sin cobro" : formatMoney(item.quantity * item.unitPrice)}</strong>
                    {canManage && approvalStatus === "pending" && <div className="order-item-review-actions">
                      <button className="delivery-confirm" onClick={() => void reviewOrderItem(order, item.id, "approve", item.name)}><UserCheck size={12} /> Aprobar</button>
                      <button className="order-void-action" onClick={() => void reviewOrderItem(order, item.id, "reject", item.name)}><XCircle size={12} /> Rechazar</button>
                    </div>}
                    {canDeliver && approvalStatus === "approved" && item.fulfillment === "kitchen" && ["pending", "cooking"].includes(item.status) && <button className="delivery-confirm" onClick={() => onChangeStatus(order.id, item.id, "ready")}><Check size={12} /> Marcar listo</button>}
                    {canDeliver && approvalStatus === "approved" && ((item.fulfillment === "waiter" && item.status === "waiting") || (item.fulfillment === "kitchen" && (item.status === "ready" || item.status === "waiting"))) && <button className="delivery-confirm" onClick={() => onChangeStatus(order.id, item.id, "delivered")}><Check size={12} /> Entregar</button>}
                  </div>;
                })}
              </section>)}
            </div>
            <footer><span><i /> {deliveredCount} de {itemCount} productos entregados · {formatMoney(outstanding)} pendiente</span><div>{canManage && <button onClick={() => openComposer(target)}><Plus size={13} /> Ordenar</button>}{canViewPayments && <button disabled={outstanding <= 0} onClick={() => onOpenPayments(target)}><CreditCard size={13} /> Cobrar</button>}{canManageSessions && hasOpenSession && <button onClick={() => { if (window.confirm("Se cerrarán las sesiones de la mesa y el QR quedará deshabilitado hasta que vuelvas a habilitarlo. ¿Continuar?")) void runOrderAction(async () => { await onCloseSession(target); setBlockedRefresh((value) => value + 1); }); }}><XCircle size={13} /> Cerrar sesión</button>}</div></footer>
          </article>;
        })}
      </section> : <section className="payment-empty"><ShoppingBag size={28} /><h2>{activeOrders.length ? "No encontramos pedidos" : orders.length ? "No hay pedidos activos" : "Aún no hay pedidos"}</h2><p>{activeOrders.length ? "Cambia los filtros para ver más órdenes." : orders.length ? "Los pedidos pagados y entregados se conservan en Historial." : "Desde esta computadora puedes registrar pedidos en el panel."}</p>{canManage && !orders.length && <button className="button button-dark" onClick={() => openComposer(null)}><Plus size={15} /> Crear primer pedido</button>}</section>}
      <p className="demo-notice">Los pedidos y sus estados se comparten mediante la base de datos del restaurante.</p>
      <OrderComposer open={composerOpen} floors={floors} categories={categories} products={products} pricing={pricing} initialTarget={composerTarget} requiresPassword={assistedOrder} lockTarget={assistedOrder} error={composerError} onClose={() => { setComposerOpen(false); setAssistedOrder(false); setScannedQrToken(""); }} onSubmit={createOrder} />
      {qrScannerOpen && <QrScanner title="Escanear QR de mesa" description="Lee el QR asignado a la mesa o silla del cliente." onScan={resolveScannedQr} onClose={() => setQrScannerOpen(false)} />}
    </div>
  );
}

export default Orders;
