import { useEffect, useState, type FormEvent } from "react";
import { CalendarDays, Clock3, History, Search, Trash2 } from "lucide-react";
import { dashboardRequest } from "../app/api";
import type { GuestOrder } from "./models";
import FinancialAuditHistory from "./FinancialAuditHistory";
import { useCurrency } from "../app/currency";

type HistoricalOrder = GuestOrder & { isVoided: boolean };
type DraftLine = { id: string; name: string; quantity: number; unitPrice: number };

const localToday = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
};

function OrderHistory({ csrfToken }: { csrfToken: string }) {
  const { formatMoney } = useCurrency();
  const [selectedDate, setSelectedDate] = useState(localToday);
  const [search, setSearch] = useState("");
  const [orders, setOrders] = useState<HistoricalOrder[]>([]);
  const [editingOrder, setEditingOrder] = useState<HistoricalOrder | null>(null);
  const [draftCustomer, setDraftCustomer] = useState("");
  const [draftItems, setDraftItems] = useState<DraftLine[]>([]);
  const [correctionReason, setCorrectionReason] = useState("");
  const [voidingOrder, setVoidingOrder] = useState<HistoricalOrder | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [auditOrderId, setAuditOrderId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadOrders = async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ date: selectedDate });
      if (search.trim()) query.set("search", search.trim());
      const result = await dashboardRequest<{ orders: HistoricalOrder[] }>(`/api/orders/history/?${query}`, "GET", csrfToken);
      setOrders(result.orders);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo buscar el historial de pedidos.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void loadOrders(); }, [csrfToken]);

  const startEditing = (order: HistoricalOrder) => {
    setEditingOrder(order);
    setDraftCustomer(order.customer);
    setDraftItems(order.items.map(({ id, name, quantity, unitPrice }) => ({ id, name, quantity, unitPrice })));
    setCorrectionReason("");
    setError("");
  };

  const saveCorrection = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingOrder) return;
    setSaving(true);
    setError("");
    try {
      await dashboardRequest(
        `/api/orders/history/${editingOrder.id}/`,
        "PATCH",
        csrfToken,
        { reason: correctionReason, customer: draftCustomer, items: draftItems },
      );
      setEditingOrder(null);
      await loadOrders();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar la corrección.");
    } finally {
      setSaving(false);
    }
  };

  const voidOrder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!voidingOrder) return;
    setSaving(true);
    setError("");
    try {
      await dashboardRequest(`/api/orders/history/${voidingOrder.id}/`, "DELETE", csrfToken, { reason: voidReason });
      setVoidingOrder(null);
      setVoidReason("");
      await loadOrders();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo anular el pedido.");
    } finally {
      setSaving(false);
    }
  };

  return <section className="order-history-panel">
    <header className="order-history-heading"><div><span className="eyebrow">SOLO CUENTA PROPIETARIA</span><h2><History size={18} /> Historial y correcciones</h2><p>Busca pedidos de un día y corrige o anula los que no tengan pagos registrados. Cada cambio guarda el motivo, la cuenta y los datos anteriores.</p></div></header>
    <form className="order-history-filters" onSubmit={(event) => { event.preventDefault(); void loadOrders(); }}>
      <label><CalendarDays size={15} /> Día<input type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} required /></label>
      <label className="order-history-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cliente, mesa, producto o folio" /></label>
      <button className="button button-dark" type="submit">Buscar pedidos</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {loading ? <p className="settings-loading">Buscando pedidos…</p> : orders.length ? <div className="order-history-list">{orders.map((order) => {
      const hasPayments = (order.paid ?? 0) > 0;
      return <article className={`order-history-card ${order.isVoided ? "voided" : ""}`} key={order.id}>
        <div className="order-history-card-heading"><div><strong>{order.tableName} · {order.customer}</strong><span><Clock3 size={13} /> {new Date(order.createdAt).toLocaleString("es-CR")} · Folio {order.id}</span></div><div><strong>{formatMoney(order.total ?? 0)}</strong><small>{order.isVoided ? "Anulado" : hasPayments ? `Pagado ${formatMoney(order.paid ?? 0)}` : "Sin pagos"}</small></div></div>
        <div className="order-history-items">{order.items.map((item) => <span key={item.id}>{item.quantity}× {item.name} · {formatMoney(item.unitPrice)}</span>)}</div>
        {hasPayments && !order.isVoided && <p className="order-history-warning">Tiene pagos: no se puede borrar ni reescribir. Requiere un ajuste financiero separado para conservar el comprobante original.</p>}
        <div className="order-history-actions">
          {!order.isVoided && !hasPayments && <>
            <button type="button" className="button button-light button-small" onClick={() => startEditing(order)}>Editar pedido</button>
            <button type="button" className="button button-light button-small delete-button" onClick={() => { setVoidingOrder(order); setVoidReason(""); }}><Trash2 size={13} /> Anular</button>
          </>}
          <button type="button" className="button button-light button-small" onClick={() => setAuditOrderId(order.id)}>Ver cambios</button>
        </div>
        {voidingOrder?.id === order.id && <form className="order-history-reason" onSubmit={(event) => void voidOrder(event)}>
          <label>Motivo de anulación<input autoFocus maxLength={240} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} required /></label>
          <button className="button button-dark button-small" type="submit" disabled={saving}>Confirmar anulación</button>
          <button className="button button-light button-small" type="button" onClick={() => setVoidingOrder(null)}>Cancelar</button>
        </form>}
      </article>;
    })}</div> : <div className="payment-empty"><History size={24} /><h3>No hay pedidos para ese día</h3><p>Prueba otra fecha o cambia el texto de búsqueda.</p></div>}

    {editingOrder && <div className="audit-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingOrder(null); }}>
      <form className="order-correction-modal" onSubmit={(event) => void saveCorrection(event)}>
        <header><div><span className="eyebrow">CORRECCIÓN CON AUDITORÍA</span><h2>Editar pedido {editingOrder.id}</h2></div><button type="button" className="icon-button" onClick={() => setEditingOrder(null)} aria-label="Cerrar">×</button></header>
        <label>Cliente<input value={draftCustomer} maxLength={80} onChange={(event) => setDraftCustomer(event.target.value)} required /></label>
        <div className="order-correction-lines"><strong>Productos · deja fuera las líneas que deban quitarse</strong>{draftItems.map((item) => <div key={item.id}>
          <label>Producto<input value={item.name} maxLength={120} onChange={(event) => setDraftItems((current) => current.map((line) => line.id === item.id ? { ...line, name: event.target.value } : line))} required /></label>
          <label>Cantidad<input type="number" min="1" max="32767" step="1" value={item.quantity} onChange={(event) => setDraftItems((current) => current.map((line) => line.id === item.id ? { ...line, quantity: Number(event.target.value) } : line))} required /></label>
          <label>Precio unitario<input type="number" min="0" max="99999999.99" step="0.01" value={item.unitPrice} onChange={(event) => setDraftItems((current) => current.map((line) => line.id === item.id ? { ...line, unitPrice: Number(event.target.value) } : line))} required /></label>
          <button type="button" className="icon-button delete-button" aria-label={`Quitar ${item.name}`} disabled={draftItems.length <= 1} onClick={() => setDraftItems((current) => current.filter((line) => line.id !== item.id))}><Trash2 size={14} /></button>
        </div>)}</div>
        <label>Motivo del cambio<input value={correctionReason} maxLength={240} onChange={(event) => setCorrectionReason(event.target.value)} required /></label>
        <p>Los pedidos con pagos no se pueden editar aquí. Su comprobante original se conserva sin cambios.</p>
        <footer><button type="button" className="button button-light" onClick={() => setEditingOrder(null)}>Cancelar</button><button type="submit" className="button button-dark" disabled={saving}>Guardar corrección</button></footer>
      </form>
    </div>}
    {auditOrderId && <FinancialAuditHistory csrfToken={csrfToken} entityType="order" entityId={auditOrderId} onClose={() => setAuditOrderId(null)} />}
  </section>;
}

export default OrderHistory;
