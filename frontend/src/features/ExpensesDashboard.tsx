import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CalendarDays, Check, Plus, Search, Trash2, Wallet } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import FinancialAuditHistory from "./FinancialAuditHistory";

type MovementKind = "expense" | "cost";
type ExpenseCategory = { id: string; name: string; kind: MovementKind };
type OrderOption = { id: string; label: string };
type ExpenseRecord = {
  id: string;
  kind: MovementKind;
  categoryId: string;
  categoryName: string;
  description: string;
  amount: number;
  date: string;
  vendor: string;
  paymentMethod: "cash" | "card" | "transfer" | "other";
  reference: string;
  notes: string;
  orderId: string;
  orderLabel: string;
  isVoided?: boolean;
};
type ExpenseListResponse = { expenses: ExpenseRecord[]; categories: ExpenseCategory[]; summary: ExpenseSummary; orders: OrderOption[] };
type ExpenseSummary = {
  total: number;
  byCategory: { categoryId: string; categoryName: string; total: number }[];
};
type ExpenseForm = Omit<ExpenseRecord, "id" | "categoryName" | "orderLabel">;
type FinancialSummary = { basis: "cash"; revenue: number; costs: number; expenses: number; netResult: number; isLoss: boolean };

const today = () => {
  const date = new Date();
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 10);
};
const monthStart = () => `${today().slice(0, 7)}-01`;
const initialForm = (kind: MovementKind): ExpenseForm => ({
  kind,
  categoryId: "",
  description: "",
  amount: 0,
  date: today(),
  vendor: "",
  paymentMethod: "other",
  reference: "",
  notes: "",
  orderId: "",
});
function ExpensesDashboard({ csrfToken, canManage, isOwner, kind }: { csrfToken: string; canManage: boolean; isOwner: boolean; kind: MovementKind }) {
  const { formatMoney } = useCurrency();
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [summary, setSummary] = useState<ExpenseSummary>({ total: 0, byCategory: [] });
  const [financialSummary, setFinancialSummary] = useState<FinancialSummary | null>(null);
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(today);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [form, setForm] = useState<ExpenseForm>(() => initialForm(kind));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [correctionReason, setCorrectionReason] = useState("");
  const [auditExpenseId, setAuditExpenseId] = useState<string | null>(null);
  const [includeVoided, setIncludeVoided] = useState(false);

  const financialQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    return params.toString();
  }, [fromDate, toDate]);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    params.set("kind", kind);
    if (fromDate) params.set("from", fromDate);
    if (toDate) params.set("to", toDate);
    if (search.trim()) params.set("search", search.trim());
    if (categoryFilter) params.set("categoryId", categoryFilter);
    if (includeVoided && isOwner) params.set("includeVoided", "true");
    return params.toString();
  }, [categoryFilter, fromDate, includeVoided, isOwner, kind, search, toDate]);

  const loadExpenses = async () => {
    const [result, financial] = await Promise.all([
      dashboardRequest<ExpenseListResponse>(`/api/expenses/?${query}`, "GET", csrfToken),
      dashboardRequest<FinancialSummary>(`/api/expenses/financial-summary/?${financialQuery}`, "GET", csrfToken),
    ]);
    setExpenses(result.expenses);
    setCategories(result.categories);
    setOrders(result.orders);
    setSummary(result.summary);
    setFinancialSummary(financial);
    setForm((current) => ({
      ...current,
      kind,
      categoryId: result.categories.some((category) => category.id === current.categoryId)
        ? current.categoryId
        : result.categories[0]?.id || "",
    }));
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      dashboardRequest<ExpenseListResponse>(`/api/expenses/?${query}`, "GET", csrfToken),
      dashboardRequest<FinancialSummary>(`/api/expenses/financial-summary/?${financialQuery}`, "GET", csrfToken),
    ])
      .then(([result, financial]) => {
        if (!active) return;
        setExpenses(result.expenses);
        setCategories(result.categories);
        setOrders(result.orders);
        setSummary(result.summary);
        setFinancialSummary(financial);
        setForm((current) => ({
          ...current,
          kind,
          categoryId: result.categories.some((category) => category.id === current.categoryId)
            ? current.categoryId
            : result.categories[0]?.id || "",
        }));
        setError("");
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar los gastos.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [csrfToken, financialQuery, kind, query]);

  const startNewExpense = () => {
    setEditingId(null);
    setForm({ ...initialForm(kind), categoryId: categories[0]?.id ?? "" });
    setFormOpen(true);
    setError("");
  };

  const editExpense = (expense: ExpenseRecord) => {
    if (expense.isVoided) return;
    setEditingId(expense.id);
    setForm({
      kind,
      categoryId: expense.categoryId,
      description: expense.description,
      amount: expense.amount,
      date: expense.date,
      vendor: expense.vendor,
      paymentMethod: expense.paymentMethod,
      reference: expense.reference,
      notes: expense.notes,
      orderId: expense.orderId,
    });
    setCorrectionReason("");
    setFormOpen(true);
    setError("");
  };

  const saveExpense = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await dashboardRequest(
        editingId ? `/api/expenses/${editingId}/` : "/api/expenses/",
        editingId ? "PATCH" : "POST",
        csrfToken,
        { ...form, amount: Number(form.amount), ...(editingId ? { reason: correctionReason } : {}) },
      );
      setFormOpen(false);
      setEditingId(null);
      setForm(initialForm(kind));
      await loadExpenses();
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo guardar el gasto.");
    }
  };

  const addCategory = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await dashboardRequest(
        editingCategoryId ? `/api/expenses/categories/${editingCategoryId}/` : "/api/expenses/categories/",
        editingCategoryId ? "PATCH" : "POST",
        csrfToken,
        { name: newCategoryName.trim(), kind },
      );
      setNewCategoryName("");
      setEditingCategoryId(null);
      setShowCategoryForm(false);
      await loadExpenses();
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo crear la categoría.");
    }
  };

  const removeCategory = async (category: ExpenseCategory) => {
    if (!window.confirm(`¿Eliminar la categoría "${category.name}"?`)) return;
    try {
      await dashboardRequest(`/api/expenses/categories/${category.id}/?kind=${kind}`, "DELETE", csrfToken);
      await loadExpenses();
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo eliminar la categoría.");
    }
  };

  const deleteExpense = async (expense: ExpenseRecord) => {
    const reason = window.prompt(`Motivo para anular "${expense.description}" (máximo 240 caracteres):`);
    if (!reason?.trim()) return;
    try {
      await dashboardRequest(`/api/expenses/${expense.id}/`, "DELETE", csrfToken, { reason: reason.trim() });
      await loadExpenses();
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo eliminar el gasto.");
    }
  };

  return <div className="page-content expenses-page">
    <div className="page-heading">
      <div><div className="eyebrow">CONTROL OPERATIVO</div><h1>{kind === "cost" ? "Costos" : "Gastos"}</h1><p>{kind === "cost" ? "Registra costos de ingredientes, producción y operación por separado." : "Registra pagos y gastos administrativos del negocio."}</p></div>
      {canManage && <button className="button button-dark" onClick={startNewExpense}><Plus size={16} /> Registrar {kind === "cost" ? "costo" : "gasto"}</button>}
    </div>

    {error && <p className="form-error" role="alert">{error}</p>}

    <section className="expense-summary">
      <article className="expense-total-card"><span className="summary-icon lavender"><Wallet size={18} /></span><div><span>Total del periodo</span><strong>{formatMoney(summary.total)}</strong></div></article>
      {summary.byCategory.slice(0, 3).map((item) => <article key={item.categoryId}><span>{item.categoryName}</span><strong>{formatMoney(item.total)}</strong></article>)}
    </section>
    {financialSummary && <section className={`profit-loss-summary ${financialSummary.isLoss ? "loss" : "profit"}`}>
      <header><div><span className="eyebrow">RESULTADO DEL PERIODO</span><h2>{financialSummary.isLoss ? "El negocio tuvo pérdidas" : financialSummary.netResult === 0 ? "Ingresos y salidas quedaron iguales" : "El negocio tuvo ganancias"}</h2></div><small>Base de caja: pagos cobrados − costos − gastos</small></header>
      <div className="profit-loss-values"><article><span>Ingresos cobrados</span><strong>{formatMoney(financialSummary.revenue)}</strong></article><article><span>Costos registrados</span><strong>{formatMoney(financialSummary.costs)}</strong></article><article><span>Gastos registrados</span><strong>{formatMoney(financialSummary.expenses)}</strong></article><article className="profit-loss-result"><span>Resultado neto</span><strong>{formatMoney(financialSummary.netResult)}</strong></article></div>
      <p>Solo considera pagos recibidos y movimientos registrados en las fechas seleccionadas. No incluye pedidos sin cobrar ni movimientos anulados.</p>
    </section>}

    <section className="expense-filters">
      <label className="expense-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={`Buscar ${kind === "cost" ? "costo" : "gasto"}, proveedor o referencia`} /></label>
      <label><CalendarDays size={15} /><input type="date" aria-label="Desde" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
      <label><span>Hasta</span><input type="date" aria-label="Hasta" min={fromDate || undefined} value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
      <select aria-label="Filtrar por categoría" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="">Todas las categorías</option>{categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select>
      {isOwner && <label className="voided-filter"><input type="checkbox" checked={includeVoided} onChange={(event) => setIncludeVoided(event.target.checked)} /> Mostrar anulados</label>}
    </section>

    {canManage && <div className="expense-category-tools">
      <button className="button button-light button-small" onClick={() => { setEditingCategoryId(null); setNewCategoryName(""); setShowCategoryForm((visible) => !visible); }}><Plus size={13} /> Administrar categorías</button>
      {showCategoryForm && <>
        <form onSubmit={(event) => void addCategory(event)}><input autoFocus value={newCategoryName} onChange={(event) => setNewCategoryName(event.target.value)} placeholder={editingCategoryId ? "Editar nombre de categoría" : "Nombre de la categoría"} maxLength={80} required /><button className="button button-dark button-small" type="submit"><Check size={13} /> {editingCategoryId ? "Guardar" : "Crear"}</button>{editingCategoryId && <button className="button button-light button-small" type="button" onClick={() => { setEditingCategoryId(null); setNewCategoryName(""); }}>Cancelar</button>}</form>
        <div className="expense-category-list">{categories.map((category) => <div key={category.id}><span>{category.name}</span><button className="button button-light button-small" onClick={() => { setEditingCategoryId(category.id); setNewCategoryName(category.name); }} aria-label={`Editar ${category.name}`}>Editar</button><button className="icon-button delete-button" onClick={() => void removeCategory(category)} aria-label={`Eliminar ${category.name}`}><Trash2 size={13} /></button></div>)}</div>
      </>}
    </div>}

    {canManage && formOpen && <form className="expense-editor" onSubmit={(event) => void saveExpense(event)}>
      <div className="expense-editor-heading"><strong>{editingId ? `Editar ${kind === "cost" ? "costo" : "gasto"}` : `Nuevo ${kind === "cost" ? "costo" : "gasto"}`}</strong><button type="button" className="icon-button" onClick={() => setFormOpen(false)} aria-label="Cerrar formulario">×</button></div>
      <div className="expense-form-grid">
        <label>Descripción<input autoFocus value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} maxLength={200} required /></label>
        <label>Categoría<select value={form.categoryId} onChange={(event) => setForm((current) => ({ ...current, categoryId: event.target.value }))} required>{categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select></label>
        <label>Monto<input type="number" min="0.01" step="0.01" value={form.amount || ""} onChange={(event) => setForm((current) => ({ ...current, amount: Number(event.target.value) }))} required /></label>
        <label>Fecha<input type="date" value={form.date} onChange={(event) => setForm((current) => ({ ...current, date: event.target.value }))} required /></label>
        <label>Proveedor<input value={form.vendor} onChange={(event) => setForm((current) => ({ ...current, vendor: event.target.value }))} maxLength={120} /></label>
        <label>Método de pago<select value={form.paymentMethod} onChange={(event) => setForm((current) => ({ ...current, paymentMethod: event.target.value as ExpenseForm["paymentMethod"] }))}><option value="cash">Efectivo</option><option value="card">Tarjeta</option><option value="transfer">Transferencia</option><option value="other">Otro</option></select></label>
        <label>Referencia<input value={form.reference} onChange={(event) => setForm((current) => ({ ...current, reference: event.target.value }))} maxLength={100} /></label>
        {kind === "cost" && <label>Pedido asociado<select value={form.orderId} onChange={(event) => setForm((current) => ({ ...current, orderId: event.target.value }))}><option value="">Sin pedido asociado</option>{orders.map((order) => <option value={order.id} key={order.id}>{order.label}</option>)}</select><small className="expense-order-hint">El vínculo es para seguimiento; el costo se contabiliza una sola vez.</small></label>}
        <label className="expense-notes-field">Notas<textarea value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} maxLength={2000} rows={2} /></label>
        {editingId && <label className="expense-notes-field">Motivo de corrección<input value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)} maxLength={240} required /></label>}
      </div>
      <div className="expense-form-actions"><button type="button" className="button button-light" onClick={() => setFormOpen(false)}>Cancelar</button><button type="submit" className="button button-dark"><Check size={14} /> Guardar {kind === "cost" ? "costo" : "gasto"}</button></div>
    </form>}

    <section className="expense-list">
      <header><div><h2>Movimientos</h2><p>{expenses.length} {expenses.length === 1 ? "registro" : "registros"} en el periodo</p></div></header>
      {loading ? <p className="settings-loading">Cargando movimientos…</p> : expenses.length ? expenses.map((expense) => <article className={`expense-row ${expense.isVoided ? "voided" : ""}`} key={expense.id}>
        <div className="expense-date"><strong>{new Date(`${expense.date}T12:00:00`).toLocaleDateString("es-MX", { day: "2-digit" })}</strong><span>{new Date(`${expense.date}T12:00:00`).toLocaleDateString("es-MX", { month: "short" })}</span></div>
        <div className="expense-copy"><strong>{expense.description}{expense.isVoided ? " · ANULADO" : ""}</strong><span>{expense.categoryName}{expense.vendor ? ` · ${expense.vendor}` : ""}{expense.reference ? ` · Ref. ${expense.reference}` : ""}{expense.orderLabel ? ` · Pedido: ${expense.orderLabel}` : ""}</span></div>
        <div className="expense-method">{expense.paymentMethod === "cash" ? "Efectivo" : expense.paymentMethod === "card" ? "Tarjeta" : expense.paymentMethod === "transfer" ? "Transferencia" : "Otro"}</div>
        <strong className="expense-amount">{formatMoney(expense.amount)}</strong>
        {isOwner && <div className="expense-actions">{!expense.isVoided && <><button className="button button-light button-small" onClick={() => editExpense(expense)}>Editar</button><button className="icon-button delete-button" onClick={() => void deleteExpense(expense)} aria-label={`Anular ${expense.description}`}><Trash2 size={14} /></button></>}<button className="button button-light button-small" onClick={() => setAuditExpenseId(expense.id)}>Historial</button></div>}
      </article>) : <div className="payment-empty"><Wallet size={26} /><h2>No hay gastos en este periodo</h2><p>Prueba con otras fechas o registra el primer movimiento.</p>{canManage && <button className="button button-dark" onClick={startNewExpense}><Plus size={15} /> Registrar gasto</button>}</div>}
    </section>
    {auditExpenseId && <FinancialAuditHistory csrfToken={csrfToken} entityType="expense" entityId={auditExpenseId} onClose={() => setAuditExpenseId(null)} />}
  </div>;
}

export default ExpensesDashboard;
