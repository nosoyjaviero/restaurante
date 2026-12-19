import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ChefHat, Check, Clock3, CookingPot, MoreHorizontal, PackageCheck, Play, Printer, RotateCcw, ScanLine } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useCurrency } from "../app/currency";
import type { GuestOrder, OrderItemStatus } from "./models";
import QrScanner from "./QrScanner";

type Props = {
  orders: GuestOrder[];
  onChangeStatus: (orderId: string, itemId: string, status: OrderItemStatus) => void;
  canUpdate: boolean;
  onScanCode: (token: string) => Promise<void>;
  showPrices?: boolean;
  businessName?: string;
  logoUrl?: string;
  paperWidth?: "58" | "80" | "a4";
};

const statusNames: Record<OrderItemStatus, string> = {
  pending: "Por preparar",
  cooking: "Preparando",
  ready: "Listo",
  waiting: "Por entregar",
  delivered: "Entregado",
};

function formatOrderTime(createdAt: string) {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime())
    ? createdAt
    : date.toLocaleTimeString("es-CR", { hour: "2-digit", minute: "2-digit" });
}

function KitchenDashboard({ orders, onChangeStatus, canUpdate, onScanCode, showPrices = true, businessName = "Restaurante", logoUrl = "", paperWidth = "80" }: Props) {
  const { formatMoney } = useCurrency();
  const [printingKey, setPrintingKey] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"orders" | "qr">("orders");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanError, setScanError] = useState("");
  const [scanBusy, setScanBusy] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const groupedOrders = useMemo(() => {
    const groups = new Map<string, GuestOrder[]>();
    for (const order of orders) {
      const items = order.items.filter((item) =>
        item.fulfillment !== "waiter"
        && (item.approvalStatus ?? (order.isApproved === false ? "pending" : "approved")) === "approved",
      );
      if (!items.length) continue;
      const key = `${order.floorId ?? ""}:${order.tableId ?? order.tableName}`;
      groups.set(key, [...(groups.get(key) ?? []), { ...order, items }]);
    }
    return [...groups.entries()];
  }, [orders]);
  const kitchenOrders = groupedOrders.flatMap(([, tableOrders]) => tableOrders);
  const allItems = kitchenOrders.flatMap((order) => order.items);
  const qrTestItems = kitchenOrders.flatMap((order) => order.items
    .filter((item) => item.prepareQrToken && item.readyQrToken)
    .map((item) => ({ order, item })));
  const pendingCount = allItems.filter((item) => item.status === "pending").reduce((sum, item) => sum + item.quantity, 0);
  const cookingCount = allItems.filter((item) => item.status === "cooking").reduce((sum, item) => sum + item.quantity, 0);
  const readyCount = allItems.filter((item) => item.status === "ready").reduce((sum, item) => sum + item.quantity, 0);

  const advance = (orderId: string, itemId: string, status: OrderItemStatus) => {
    if (status === "pending") onChangeStatus(orderId, itemId, "cooking");
    if (status === "cooking") onChangeStatus(orderId, itemId, "ready");
  };

  useEffect(() => {
    const resetPrinting = () => setPrintingKey(null);
    window.addEventListener("afterprint", resetPrinting);
    return () => window.removeEventListener("afterprint", resetPrinting);
  }, []);

  const printTable = (key: string) => {
    setPrintingKey(key);
    window.setTimeout(() => window.print(), 80);
  };
  const printWidth = paperWidth === "a4" ? "190mm" : `${paperWidth}mm`;

  const handleScanCode = async (token: string) => {
    setScanBusy(true);
    setScanError("");
    setScanMessage("");
    try {
      await onScanCode(token);
      setScanMessage("Estado actualizado desde la comanda.");
    } catch (error) {
      setScanError(error instanceof Error ? error.message : "No se pudo actualizar el estado del producto.");
    } finally {
      setScanBusy(false);
    }
  };

  return (
    <div className="page-content kitchen-page">
      <div className="page-heading">
        <div><div className="eyebrow">CASA OLIVA · TURNO DE HOY</div><h1>Comanda de cocina</h1><p>Prepara cada producto y avanza su estado para que el cliente sepa qué está listo.</p></div>
        <span className="live-pill"><i /> Sincronización cada 3 s</span>
      </div>

      <section className="kitchen-stats">
        <article><span className="kitchen-stat-icon pending"><Clock3 size={18} /></span><div><strong>{pendingCount}</strong><span>Por preparar</span></div></article>
        <article><span className="kitchen-stat-icon cooking"><CookingPot size={18} /></span><div><strong>{cookingCount}</strong><span>En preparación</span></div></article>
        <article><span className="kitchen-stat-icon ready"><PackageCheck size={18} /></span><div><strong>{readyCount}</strong><span>Listos para servir</span></div></article>
        <article><span className="kitchen-stat-icon total"><ChefHat size={18} /></span><div><strong>{allItems.length}</strong><span>Productos pedidos</span></div></article>
      </section>

      <div className="kitchen-tabs" role="tablist" aria-label="Vistas de cocina">
        <button type="button" role="tab" aria-selected={activeTab === "orders"} className={activeTab === "orders" ? "active" : ""} onClick={() => setActiveTab("orders")}>Comanda</button>
        <button type="button" role="tab" aria-selected={activeTab === "qr"} className={activeTab === "qr" ? "active" : ""} onClick={() => setActiveTab("qr")}>QR para pruebas <span>{qrTestItems.length}</span></button>
      </div>

      {activeTab === "orders" ? <>
      <div className="kitchen-toolbar"><div><h2>Órdenes por mesa</h2><p>Los pedidos de cada comensal aparecen agrupados en su mesa.</p></div><div className="kitchen-toolbar-actions">{canUpdate && <button className="button button-light button-small" disabled={scanBusy} onClick={() => { setScanError(""); setScanMessage(""); setScannerOpen(true); }}><ScanLine size={14} /> Escanear comanda</button>}<span className="kitchen-sort">Más antiguos primero <MoreHorizontal size={17} /></span></div></div>
      {scanError && <p className="form-error" role="alert">{scanError}</p>}
      {scanMessage && <p className="scanner-success" role="status">{scanMessage}</p>}
      {groupedOrders.length ? <section className="kitchen-table-grid">
        {groupedOrders.map(([key, tableOrders]) => {
          const items = tableOrders.flatMap((order) => order.items);
          const allReady = items.length > 0 && items.every((item) => item.status === "ready");
          const inProgress = items.some((item) => item.status === "pending" || item.status === "cooking");
          const readyItems = items.filter((item) => item.status === "ready").reduce((sum, item) => sum + item.quantity, 0);
          const tableName = tableOrders[0].tableName;
          return <article className={`kitchen-table-card ${inProgress ? "kitchen-card-active" : allReady ? "kitchen-card-ready" : ""} ${printingKey === key ? "kitchen-print-target" : ""}`} key={key} style={{ "--print-width": printWidth } as CSSProperties}>
            <div className="kitchen-ticket-branding">{logoUrl && <img src={logoUrl} alt="" />}<strong>{businessName}</strong><span>COMANDA DE COCINA</span><small>{tableOrders[0].floorName} · {tableName}</small></div>
            <header className="kitchen-table-heading"><div className="kitchen-table-icon"><ChefHat size={18} /></div><div><h3>{tableName}</h3><span>{tableOrders.length} {tableOrders.length === 1 ? "comensal" : "comensales"} · {items.reduce((sum, item) => sum + item.quantity, 0)} productos</span></div><span className={`table-progress ${allReady ? "all-ready" : ""}`}><i />{allReady ? "Completa" : "En curso"}</span></header>
            <button type="button" className="button button-light button-small kitchen-print-button" onClick={() => printTable(key)}><Printer size={13} /> Imprimir comanda</button>
            <div className="kitchen-guests">
              {tableOrders.map((order) => <section className="kitchen-guest-order" key={order.id}>
                <div className="kitchen-guest-heading"><span className="guest-avatar">{order.customer.slice(0, 1).toUpperCase()}</span><strong>{order.customer}</strong><span>{order.seatIndex === null || order.seatIndex === undefined ? "Sin silla" : `Silla ${order.seatIndex + 1}`} · {order.id}</span><small>Hora {formatOrderTime(order.createdAt)}</small></div>
                <div className="kitchen-items">
                  {order.items.map((item) => <div className="kitchen-item" key={item.id}>
                    <div className="kitchen-item-qty">{item.quantity}<span>×</span></div>
                    <div className="kitchen-item-copy"><strong>{item.name}</strong><span className={`item-state ${item.status}`}><i />{item.status === "ready" && item.readySource === "waiter" ? `Listo por mesero${item.readyBy ? ` · ${item.readyBy}` : ""}` : statusNames[item.status]}</span></div>
                    {item.prepareQrToken && item.readyQrToken && <div className="kitchen-item-qr-codes" aria-label={`Códigos QR para ${item.name}`}><div><QRCodeSVG value={item.prepareQrToken} size={62} /><span>INICIAR</span></div><div><QRCodeSVG value={item.readyQrToken} size={62} /><span>LISTO</span></div></div>}
                    {canUpdate && <button className={`kitchen-item-action ${item.status}`} onClick={() => advance(order.id, item.id, item.status)} disabled={item.status === "ready"}>
                      {item.status === "pending" ? <><Play size={13} /> Empezar</> : item.status === "cooking" ? <><Check size={14} /> Marcar listo</> : <><PackageCheck size={14} /> Listo</>}
                    </button>}
                    {canUpdate && item.status !== "pending" && <button className="kitchen-reset" onClick={() => onChangeStatus(order.id, item.id, item.status === "ready" ? "cooking" : "pending")} aria-label={`Cambiar estado de ${item.name}`} title="Corregir estado"><RotateCcw size={13} /></button>}
                  </div>)}
                </div>
              </section>)}
            </div>
            <footer className="kitchen-table-footer"><span><span className="footer-dot" /> {readyItems} de {items.reduce((sum, item) => sum + item.quantity, 0)} productos listos</span>{showPrices && <strong>{formatMoney(items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0))}</strong>}</footer>
          </article>;
        })}
      </section> : <section className="payment-empty"><ChefHat size={28} /><h2>No hay productos asignados a cocina</h2><p>En Menú, asigna «Cocina» en Preparación para que los pedidos de esos productos aparezcan aquí. Los productos de entrega directa siguen en el panel del mesero.</p></section>}
      <p className="demo-notice">Los cambios de cocina se guardan en la base del restaurante y se reflejan automáticamente en el menú del cliente.</p>
      </> : <section className="kitchen-qr-test">
        <header><div><h2>QR de comanda para pruebas</h2><p>Escanea el código correspondiente al estado actual. La comanda se actualiza al cambiar de estado.</p></div></header>
        {qrTestItems.length ? <div className="kitchen-qr-test-grid">{qrTestItems.map(({ order, item }) => <article className="kitchen-qr-test-card" key={item.id}>
          <div className="kitchen-qr-test-heading"><strong>{item.name}</strong><span>{order.tableName} · {order.customer} · {statusNames[item.status]}</span></div>
          <div className="kitchen-qr-test-codes">
            <div className={item.status === "pending" ? "current" : ""}><QRCodeSVG value={item.prepareQrToken!} size={132} /><strong>INICIAR</strong><small>{item.status === "pending" ? "Disponible ahora" : "Escanea cuando esté pendiente"}</small></div>
            <div className={item.status === "cooking" ? "current" : ""}><QRCodeSVG value={item.readyQrToken!} size={132} /><strong>LISTO</strong><small>{item.status === "cooking" ? "Disponible ahora" : "Escanea cuando esté en preparación"}</small></div>
          </div>
        </article>)}</div> : <p className="payment-empty">No hay pedidos aprobados con QR disponibles. Aprueba un pedido y aparecerán aquí los códigos de sus productos de cocina.</p>}
      </section>}
      {scannerOpen && <QrScanner title="Escanear código de comanda" description="Apunta la cámara al QR de iniciar preparación o listo." onScan={(token) => void handleScanCode(token)} onClose={() => setScannerOpen(false)} />}
    </div>
  );
}

export default KitchenDashboard;
