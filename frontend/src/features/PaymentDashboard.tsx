import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Banknote, CreditCard, ReceiptText, ShoppingBag } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import CounterCheckout from "./CounterCheckout";
import CashTender from "./CashTender";
import type { FeeSettings, GuestOrder, MenuCategory, MenuProduct, OrderTarget } from "./models";
import PaymentRequestInbox from "./PaymentRequestInbox";

type PaymentRecord = { id: number; amount: number; method: "cash" | "sinpe" | "card" | "other"; customer: string; details: Record<string, string>; createdAt: string };
type PaymentTable = {
  floorId: string;
  floorName: string;
  tableId: number;
  tableName: string;
  orders: GuestOrder[];
  total: number;
  paid: number;
  balanceDue: number;
};

function PaymentDashboard({ csrfToken, canManage, canManageOrders, categories, products, pricing, initialTarget, onInventoryChanged }: {
  csrfToken: string;
  canManage: boolean;
  canManageOrders: boolean;
  categories: MenuCategory[];
  products: MenuProduct[];
  pricing: FeeSettings;
  initialTarget: OrderTarget | null;
  onInventoryChanged: () => Promise<void>;
}) {
  const { formatMoney } = useCurrency();
  const [tables, setTables] = useState<PaymentTable[]>([]);
  const [activeView, setActiveView] = useState<"counter" | "tables">(initialTarget ? "tables" : "counter");
  const [selectedKey, setSelectedKey] = useState("");
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [customer, setCustomer] = useState("");
  const [method, setMethod] = useState<PaymentRecord["method"]>("cash");
  const [amount, setAmount] = useState("");
  const [cashReceived, setCashReceived] = useState("");
  const [sinpeReference, setSinpeReference] = useState("");
  const [payerPhone, setPayerPhone] = useState("");
  const [cardReference, setCardReference] = useState("");
  const [cardBrand, setCardBrand] = useState("visa");
  const [lastFour, setLastFour] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const initialTargetApplied = useRef(false);

  const loadTables = async () => {
    try {
      const result = await dashboardRequest<{ tables: PaymentTable[] }>("/api/orders/payments/", "GET", csrfToken);
      setTables(result.tables);
      setSelectedKey((current) => {
        if (initialTarget) {
          const targetKey = `${initialTarget.floorId}:${initialTarget.tableId}`;
          if (!initialTargetApplied.current && result.tables.some((table) => `${table.floorId}:${table.tableId}` === targetKey)) {
            initialTargetApplied.current = true;
            return targetKey;
          }
        }
        return result.tables.some((table) => `${table.floorId}:${table.tableId}` === current)
          ? current
          : result.tables[0] ? `${result.tables[0].floorId}:${result.tables[0].tableId}` : "";
      });
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el panel de cobro.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTables();
    const timer = window.setInterval(() => void loadTables(), 4000);
    return () => {
      window.clearInterval(timer);
    };
  }, [csrfToken, initialTarget?.floorId, initialTarget?.tableId]);

  const selectedTable = tables.find((table) => `${table.floorId}:${table.tableId}` === selectedKey);
  const customerNames = useMemo(() => [...new Set(selectedTable?.orders.filter((order) => order.balanceDue).map((order) => order.customer) ?? [])], [selectedTable]);
  const dueForSelection = selectedTable?.orders
    .filter((order) => !customer || order.customer === customer)
    .reduce((sum, order) => sum + (order.balanceDue ?? 0), 0) ?? 0;

  useEffect(() => {
    setAmount(dueForSelection > 0 ? dueForSelection.toFixed(2) : "");
  }, [dueForSelection, customer]);
  useEffect(() => {
    setCashReceived("");
  }, [dueForSelection, customer, selectedKey]);

  useEffect(() => {
    if (!selectedTable) {
      setPayments([]);
      return;
    }
    const query = new URLSearchParams({ floorId: selectedTable.floorId, tableId: String(selectedTable.tableId) });
    dashboardRequest<{ payments: PaymentRecord[] }>(`/api/orders/payments/?${query}`, "GET", csrfToken)
      .then((result) => setPayments(result.payments))
      .catch((requestError: unknown) => setError(requestError instanceof Error ? requestError.message : "No se pudo cargar el historial de cobros."));
  }, [csrfToken, selectedKey, tables]);

  const registerPayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedTable || saving) return;
    setSaving(true);
    setNotice("");
    try {
      const details = method === "cash"
        ? { amountReceived: Number(cashReceived) }
        : method === "sinpe"
          ? { reference: sinpeReference, payerPhone }
          : method === "card"
            ? { reference: cardReference, brand: cardBrand, lastFour }
            : {};
      const result = await dashboardRequest<{ payment: PaymentRecord }>("/api/orders/payments/", "POST", csrfToken, {
        floorId: selectedTable.floorId,
        tableId: selectedTable.tableId,
        customer,
        method,
        amount: Number(amount),
        details,
      });
      setNotice(method === "cash" ? `Pago registrado. Recibido ${formatMoney(Number(result.payment.details.amountReceived))}; entrega ${formatMoney(Number(result.payment.details.change))} de vuelto.` : "Pago registrado correctamente.");
      await loadTables();
      void onInventoryChanged().catch((requestError: unknown) => console.error("No se pudo actualizar el inventario después del pago.", requestError));
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo registrar el cobro.");
    } finally {
      setSaving(false);
    }
  };

  const paymentRequestReviewed = async () => {
    await loadTables();
    void onInventoryChanged().catch((requestError: unknown) => console.error("No se pudo actualizar el inventario después de aprobar el pago.", requestError));
  };

  const methodLabel = (value: string) => value === "cash" ? "Efectivo" : value === "sinpe" ? "SINPE Móvil" : value === "card" ? "Tarjeta · datáfono" : "Otro";
  const paymentDetailsLabel = (details: PaymentRecord["details"]) => {
    if (details.amountReceived) return `Recibido ${formatMoney(Number(details.amountReceived))} · cambio ${formatMoney(Number(details.change ?? "0"))}`;
    if (details.payerPhone) return `${details.reference ?? "SINPE"} · ${details.payerPhone}`;
    if (details.brand) return `${details.reference ?? "Datáfono"} · ${details.brand}${details.lastFour ? ` · •••• ${details.lastFour}` : ""}`;
    return details.reference ?? "";
  };

  return <div className="page-content payment-page">
    <div className="page-heading"><div><div className="eyebrow">CAJA · PAGOS Y VENTAS</div><h1>Panel de cobro</h1><p>Cobra ventas de mostrador o registra pagos completos y parciales de las mesas.</p></div><span className="live-pill"><i /> Se actualiza automáticamente</span></div>
    <div className="payment-mode-tabs" role="tablist" aria-label="Tipo de cobro">
      <button role="tab" aria-selected={activeView === "counter"} className={activeView === "counter" ? "selected" : ""} onClick={() => setActiveView("counter")}><ShoppingBag size={15} /> Mostrador · pagar al ordenar</button>
      <button role="tab" aria-selected={activeView === "tables"} className={activeView === "tables" ? "selected" : ""} onClick={() => setActiveView("tables")}><ReceiptText size={15} /> Cuentas de mesas</button>
    </div>
    {activeView === "counter" ? <CounterCheckout csrfToken={csrfToken} canCheckout={canManage && canManageOrders} canManageCash={canManage} categories={categories} products={products} pricing={pricing} onInventoryChanged={onInventoryChanged} /> : <>
    <PaymentRequestInbox csrfToken={csrfToken} canReview={canManage} onReviewed={paymentRequestReviewed} />
    <section className="payment-summary-strip">
      <div><span className="summary-icon lavender"><ReceiptText size={17} /></span><div><strong>{tables.length}</strong><span>Mesas con cuenta</span></div></div>
      <div><span className="summary-icon green"><Banknote size={17} /></span><div><strong>{formatMoney(tables.reduce((sum, table) => sum + table.paid, 0))}</strong><span>Pagado</span></div></div>
      <div><span className="summary-icon amber"><CreditCard size={17} /></span><div><strong>{formatMoney(tables.reduce((sum, table) => sum + table.balanceDue, 0))}</strong><span>Pendiente</span></div></div>
    </section>
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p className="counter-success" role="status">{notice}</p>}
    {loading ? <p className="settings-loading">Cargando las cuentas…</p> : tables.length === 0 ? <section className="payment-empty"><ReceiptText size={28} /><h2>No hay cuentas abiertas</h2><p>Cuando una mesa envíe pedidos, aquí podrás revisar y registrar sus pagos.</p></section> : <div className="payment-layout">
      <section className="payment-table-list"><div className="payment-list-heading"><h2>Cuentas abiertas</h2><span>{tables.length}</span></div>
        {tables.map((table) => <button key={`${table.floorId}:${table.tableId}`} className={`payment-table-option ${selectedKey === `${table.floorId}:${table.tableId}` ? "selected" : ""}`} onClick={() => { setSelectedKey(`${table.floorId}:${table.tableId}`); setCustomer(""); }}>
          <span><strong>{table.tableName}</strong><small>{table.floorName} · {table.orders.length} {table.orders.length === 1 ? "pedido" : "pedidos"}</small></span><b>{formatMoney(table.balanceDue)}</b>
        </button>)}
      </section>
      {selectedTable && <section className="payment-detail">
        <header className="payment-detail-heading"><div><span className="eyebrow">{selectedTable.floorName.toLocaleUpperCase("es")}</span><h2>{selectedTable.tableName}</h2><p>{selectedTable.orders.length} órdenes · {formatMoney(selectedTable.total)} total</p></div><span className={`payment-balance ${selectedTable.balanceDue <= 0 ? "settled" : ""}`}>{selectedTable.balanceDue <= 0 ? "Pagada" : `${formatMoney(selectedTable.balanceDue)} pendiente`}</span></header>
        <div className="payment-order-list">{selectedTable.orders.map((order) => <article className="payment-order" key={order.id}><div className="payment-order-customer"><span className="guest-avatar">{order.customer.slice(0, 1).toUpperCase()}</span><strong>{order.customer}</strong><small>{order.seatIndex === null || order.seatIndex === undefined ? "Asiento sin asignar" : `Silla ${order.seatIndex + 1}`}</small><b>{formatMoney(order.balanceDue ?? 0)} pendiente</b></div>{order.items.map((item) => <div className="payment-order-item" key={item.id}><span>{item.quantity}× {item.name}</span><span>{formatMoney(item.quantity * item.unitPrice)}</span></div>)}{order.taxAmount !== undefined || order.serviceChargeAmount !== undefined ? <div className="payment-order-fees"><span>Subtotal <b>{formatMoney(order.subtotal ?? 0)}</b></span>{Boolean(order.taxRate) && <span>IVA ({order.taxRate}%) <b>{formatMoney(order.taxAmount ?? 0)}</b></span>}{Boolean(order.serviceChargeRate) && <span>Servicio ({order.serviceChargeRate}%) <b>{formatMoney(order.serviceChargeAmount ?? 0)}</b></span>}<strong>Total del pedido <b>{formatMoney(order.total ?? 0)}</b></strong></div> : null}</article>)}</div>
        <div className="payment-totals"><span>Total de consumo <b>{formatMoney(selectedTable.total)}</b></span><span>Pagado <b>−{formatMoney(selectedTable.paid)}</b></span><strong>Saldo pendiente <b>{formatMoney(selectedTable.balanceDue)}</b></strong></div>
        {canManage && selectedTable.balanceDue > 0 && <form className="payment-form" onSubmit={(event) => void registerPayment(event)}>
          <div className="payment-form-heading"><h3>Registrar un pago</h3><span>Se registra en caja, no procesa cargos bancarios.</span></div>
          <label>Cobrar a<select value={customer} onChange={(event) => setCustomer(event.target.value)}><option value="">Toda la mesa</option>{customerNames.map((name) => <option value={name} key={name}>{name}</option>)}</select></label>
          <div className="payment-input-row"><label>Monto<input type="number" min="0.01" max={dueForSelection.toFixed(2)} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required /></label><label>Método<select value={method} onChange={(event) => setMethod(event.target.value as PaymentRecord["method"])}><option value="cash">Efectivo</option><option value="sinpe">SINPE Móvil</option><option value="card">Tarjeta · datáfono</option></select></label></div>
          {method === "cash" && <CashTender amount={Number(amount || 0)} value={cashReceived} onChange={setCashReceived} />}
          {method === "sinpe" && <div className="payment-input-row"><label>Referencia SINPE<input value={sinpeReference} onChange={(event) => setSinpeReference(event.target.value)} maxLength={80} required /></label><label>Teléfono del pagador<input type="tel" value={payerPhone} onChange={(event) => setPayerPhone(event.target.value)} maxLength={24} required /></label></div>}
          {method === "card" && <div className="payment-input-row"><label>Autorización del datáfono<input value={cardReference} onChange={(event) => setCardReference(event.target.value)} maxLength={80} required /></label><label>Marca<select value={cardBrand} onChange={(event) => setCardBrand(event.target.value)}><option value="visa">Visa</option><option value="mastercard">Mastercard</option><option value="amex">American Express</option><option value="other">Otra</option></select></label><label>Últimos 4 (opcional)<input inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={lastFour} onChange={(event) => setLastFour(event.target.value)} /></label></div>}
          <button className="button button-dark" type="submit" disabled={saving || dueForSelection <= 0}>{saving ? "Guardando…" : `Registrar ${formatMoney(Number(amount || 0))}`}</button>
        </form>}
        <section className="payment-history"><h3>Historial de pagos</h3>{payments.length ? payments.map((payment) => <div key={payment.id}><span>{methodLabel(payment.method)}{payment.customer ? ` · ${payment.customer}` : " · Mesa completa"}{paymentDetailsLabel(payment.details) ? ` · ${paymentDetailsLabel(payment.details)}` : ""}</span><small>{new Date(payment.createdAt).toLocaleString("es-CR")}</small><b>{formatMoney(payment.amount)}</b></div>) : <p>Aún no se registran pagos.</p>}</section>
      </section>}
    </div>}
    </>}
  </div>;
}

export default PaymentDashboard;
