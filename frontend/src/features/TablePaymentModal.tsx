import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Banknote, Check, CreditCard, ReceiptText, Smartphone, X } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import type { GuestOrder, OrderTarget } from "./models";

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

type PaymentRecord = {
  id: number;
  amount: number;
  method: "cash" | "sinpe" | "card" | "other";
  customer: string;
  details: Record<string, string>;
  createdAt: string;
};

type PaymentMethod = "cash" | "sinpe" | "card";
type NumericField = "amount" | "cashReceived";

const keypadKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "backspace"] as const;

function TablePaymentModal({ target, csrfToken, canManage, onClose }: {
  target: OrderTarget;
  csrfToken: string;
  canManage: boolean;
  onClose: () => void;
}) {
  const { formatMoney } = useCurrency();
  const [table, setTable] = useState<PaymentTable | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [customer, setCustomer] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [amount, setAmount] = useState("");
  const [cashReceived, setCashReceived] = useState("");
  const [numericField, setNumericField] = useState<NumericField>("cashReceived");
  const [replaceNumericOnNextKey, setReplaceNumericOnNextKey] = useState(true);
  const [sinpeReference, setSinpeReference] = useState("");
  const [payerPhone, setPayerPhone] = useState("");
  const [cardReference, setCardReference] = useState("");
  const [cardBrand, setCardBrand] = useState("visa");
  const [lastFour, setLastFour] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const paymentRecorded = useRef(false);

  const loadAccount = useCallback(async () => {
    try {
      const query = new URLSearchParams({ floorId: target.floorId, tableId: String(target.tableId) });
      const [tableResult, paymentResult] = await Promise.all([
        dashboardRequest<{ tables: PaymentTable[] }>("/api/orders/payments/", "GET", csrfToken),
        dashboardRequest<{ payments: PaymentRecord[] }>(`/api/orders/payments/?${query}`, "GET", csrfToken),
      ]);
      const nextTable = tableResult.tables.find((item) => item.floorId === target.floorId && item.tableId === target.tableId) ?? null;
      setTable(nextTable);
      setPayments(paymentResult.payments);
      setError(nextTable || paymentRecorded.current ? "" : "No se encontró una cuenta abierta para esta mesa.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo cargar la cuenta de esta mesa.");
    } finally {
      setLoading(false);
    }
  }, [csrfToken, target.floorId, target.tableId]);

  useEffect(() => {
    void loadAccount();
    const timer = window.setInterval(() => void loadAccount(), 4000);
    return () => window.clearInterval(timer);
  }, [loadAccount]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, saving]);

  const customerNames = useMemo(
    () => [...new Set(table?.orders.filter((order) => (order.balanceDue ?? 0) > 0).map((order) => order.customer) ?? [])],
    [table],
  );
  const dueForSelection = table?.orders
    .filter((order) => !customer || order.customer === customer)
    .reduce((sum, order) => sum + (order.balanceDue ?? 0), 0) ?? 0;
  const receivedAmount = Number(cashReceived || 0);
  const amountValue = Number(amount || 0);
  const cashShortfall = Math.max(0, amountValue - receivedAmount);
  const changeDue = Math.max(0, receivedAmount - amountValue);

  useEffect(() => {
    setAmount(dueForSelection > 0 ? dueForSelection.toFixed(2) : "");
    setCashReceived("");
  }, [dueForSelection, customer, target.floorId, target.tableId]);

  const updateNumericField = (key: typeof keypadKeys[number] | "clear") => {
    const activeValue = numericField === "amount" ? amount : cashReceived;
    const currentValue = replaceNumericOnNextKey && key !== "backspace" ? "" : activeValue;
    let nextValue = currentValue;
    if (key === "clear") {
      nextValue = "";
    } else if (key === "backspace") {
      nextValue = currentValue.slice(0, -1);
    } else if (key === ".") {
      if (currentValue.includes(".")) return;
      nextValue = currentValue ? `${currentValue}.` : "0.";
    } else {
      const decimalPlaces = currentValue.split(".")[1]?.length ?? 0;
      if (currentValue.includes(".") && decimalPlaces >= 2) return;
      nextValue = currentValue === "0" ? key : `${currentValue}${key}`;
    }
    if (numericField === "amount") setAmount(nextValue);
    else setCashReceived(nextValue);
    setReplaceNumericOnNextKey(false);
    setSuccess("");
  };

  const setExactCash = (extra = 0) => {
    setCashReceived((amountValue + extra).toFixed(2));
    setNumericField("cashReceived");
    setReplaceNumericOnNextKey(true);
    setSuccess("");
  };

  const registerPayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!table || saving) return;
    if (!Number.isFinite(amountValue) || amountValue <= 0 || amountValue > dueForSelection) {
      setError("El monto debe ser mayor que cero y no superar el saldo de la selección.");
      return;
    }
    if (method === "cash" && (!cashReceived.trim() || !Number.isFinite(receivedAmount) || receivedAmount < amountValue)) {
      setError("El efectivo recibido debe cubrir el monto a cobrar.");
      return;
    }
    if (method === "sinpe" && (!sinpeReference.trim() || !payerPhone.trim())) {
      setError("Ingresa la referencia y el teléfono del pagador para SINPE.");
      return;
    }
    if (method === "card" && !cardReference.trim()) {
      setError("Ingresa la autorización del datáfono.");
      return;
    }

    setSaving(true);
    setError("");
    setSuccess("");
    const details = method === "cash"
      ? { amountReceived: receivedAmount }
      : method === "sinpe"
        ? { reference: sinpeReference.trim(), payerPhone: payerPhone.trim() }
        : { reference: cardReference.trim(), brand: cardBrand, lastFour };
    try {
      const result = await dashboardRequest<{ payment: PaymentRecord }>("/api/orders/payments/", "POST", csrfToken, {
        floorId: target.floorId,
        tableId: target.tableId,
        customer,
        method,
        amount: amountValue,
        details,
      });
      paymentRecorded.current = true;
      setSuccess(method === "cash"
        ? `Pago registrado. Recibido ${formatMoney(Number(result.payment.details.amountReceived))}; entrega ${formatMoney(Number(result.payment.details.change))} de vuelto.`
        : "Pago registrado correctamente.");
      await loadAccount();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo registrar el cobro.");
    } finally {
      setSaving(false);
    }
  };

  const methodLabel = (value: string) => value === "cash" ? "Efectivo" : value === "sinpe" ? "SINPE" : value === "card" ? "Tarjeta" : "Otro";

  return (
    <div className="modal-backdrop payment-checkout-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !saving) onClose();
    }}>
      <section className="payment-checkout-modal" role="dialog" aria-modal="true" aria-labelledby="payment-checkout-title">
        <header className="payment-checkout-heading">
          <div className="payment-checkout-brand"><span><ReceiptText size={18} /></span><div><small>CAJA · COBRO DE MESA</small><h2 id="payment-checkout-title">{target.tableName}</h2><p>{target.floorName} · Cobro seguro, sin procesar cargos bancarios</p></div></div>
          <button type="button" className="icon-button payment-checkout-close" onClick={onClose} disabled={saving} aria-label="Cerrar cobro"><X size={19} /></button>
        </header>

        {error && <p className="form-error payment-checkout-message" role="alert">{error}</p>}
        {success && <p className="payment-checkout-success" role="status"><Check size={15} />{success}</p>}
        {loading ? <div className="payment-checkout-loading">Cargando la cuenta…</div> : !table ? <div className="payment-checkout-loading"><ReceiptText size={28} /><strong>{paymentRecorded.current ? "Cuenta sin saldo pendiente" : "Cuenta no disponible"}</strong><span>{paymentRecorded.current ? "Puedes cerrar esta ventana." : "Actualiza el plano y vuelve a abrir el cobro."}</span></div> : (
          <div className="payment-checkout-body">
            <aside className="payment-checkout-summary">
              <div className="payment-checkout-balance"><span>SALDO PENDIENTE</span><strong>{formatMoney(table.balanceDue)}</strong><small>{table.orders.length} {table.orders.length === 1 ? "pedido" : "pedidos"} · {formatMoney(table.total)} consumidos</small></div>
              <label className="payment-checkout-customer">Cobrar a
                <select value={customer} onChange={(event) => { setCustomer(event.target.value); setSuccess(""); }}>
                  <option value="">Toda la mesa</option>
                  {customerNames.map((name) => <option value={name} key={name}>{name}</option>)}
                </select>
              </label>
              <div className="payment-checkout-orders">
                {table.orders.map((order) => <article key={order.id}>
                  <header><span className="guest-avatar">{order.customer.slice(0, 1).toUpperCase()}</span><strong>{order.customer}</strong><small>{order.seatIndex === null || order.seatIndex === undefined ? "Sin silla" : `Silla ${order.seatIndex + 1}`}</small><b>{formatMoney(order.balanceDue ?? 0)}</b></header>
                  {order.items.map((item) => <div className="payment-checkout-line" key={item.id}><span>{item.quantity}× {item.name}</span><b>{formatMoney(item.quantity * item.unitPrice)}</b></div>)}
                </article>)}
              </div>
              <div className="payment-checkout-totals"><span>Total de consumo <b>{formatMoney(table.total)}</b></span><span>Pagado <b>−{formatMoney(table.paid)}</b></span><strong>Por cobrar <b>{formatMoney(dueForSelection)}</b></strong></div>
              <div className="payment-checkout-history">
                <span>Últimos pagos</span>
                {payments.length ? payments.slice(0, 2).map((payment) => <small key={payment.id}>{methodLabel(payment.method)} · {payment.customer || "Mesa completa"} · {formatMoney(payment.amount)}{payment.method === "cash" && payment.details.amountReceived !== undefined && payment.details.change !== undefined ? ` · Recibido ${formatMoney(Number(payment.details.amountReceived))} · Vuelto ${formatMoney(Number(payment.details.change))}` : ""}</small>) : <small>Aún no hay pagos registrados.</small>}
              </div>
            </aside>

            <form className="payment-checkout-tender" onSubmit={(event) => void registerPayment(event)}>
              <div className="payment-checkout-tender-heading"><span className="eyebrow">NUEVO PAGO</span><h3>¿Cómo pagará el cliente?</h3></div>
              {dueForSelection > 0 ? <>
                <div className="payment-checkout-methods" role="group" aria-label="Método de pago">
                  <button type="button" className={method === "cash" ? "selected" : ""} onClick={() => setMethod("cash")}><Banknote size={19} /><span>Efectivo</span></button>
                  <button type="button" className={method === "sinpe" ? "selected" : ""} onClick={() => setMethod("sinpe")}><Smartphone size={19} /><span>SINPE</span></button>
                  <button type="button" className={method === "card" ? "selected" : ""} onClick={() => setMethod("card")}><CreditCard size={19} /><span>Tarjeta</span></button>
                </div>
                {method !== "cash" ? <div className="payment-checkout-noncash-fields">
                  {method === "sinpe" ? <>
                    <label>Referencia SINPE<input value={sinpeReference} onChange={(event) => setSinpeReference(event.target.value)} maxLength={80} required placeholder="Número de autorización" /></label>
                    <label>Teléfono del pagador<input type="tel" value={payerPhone} onChange={(event) => setPayerPhone(event.target.value)} maxLength={24} required placeholder="8888-8888" /></label>
                  </> : <>
                    <label>Autorización del datáfono<input value={cardReference} onChange={(event) => setCardReference(event.target.value)} maxLength={80} required placeholder="Código de autorización" /></label>
                    <div className="payment-checkout-card-fields"><label>Marca<select value={cardBrand} onChange={(event) => setCardBrand(event.target.value)}><option value="visa">Visa</option><option value="mastercard">Mastercard</option><option value="amex">American Express</option><option value="other">Otra</option></select></label><label>Últimos 4 (opcional)<input inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={lastFour} onChange={(event) => setLastFour(event.target.value.replace(/\D/g, ""))} placeholder="0000" /></label></div>
                  </>}
                </div> : <>
                  <div className="payment-checkout-amounts">
                    <label className={numericField === "amount" ? "active" : ""}>Monto a cobrar
                      <span className="payment-checkout-amount-field"><span>₡</span><input type="text" inputMode="decimal" value={amount} onFocus={() => { setNumericField("amount"); setReplaceNumericOnNextKey(true); }} onChange={(event) => { setAmount(event.target.value.replace(/[^\d.]/g, "")); setReplaceNumericOnNextKey(false); setSuccess(""); }} aria-label="Monto a cobrar" /></span>
                    </label>
                    <label className={numericField === "cashReceived" ? "active" : ""}>Efectivo recibido
                      <span className="payment-checkout-amount-field"><span>₡</span><input type="text" inputMode="decimal" value={cashReceived} onFocus={() => { setNumericField("cashReceived"); setReplaceNumericOnNextKey(true); }} onChange={(event) => { setCashReceived(event.target.value.replace(/[^\d.]/g, "")); setReplaceNumericOnNextKey(false); setSuccess(""); }} aria-label="Efectivo recibido" /></span>
                    </label>
                  </div>
                  <div className={`payment-checkout-change ${cashShortfall > 0 ? "short" : ""}`}>
                    <span>{cashShortfall > 0 ? "FALTA POR RECIBIR" : "VUELTO PARA ENTREGAR"}</span>
                    <strong>{formatMoney(cashShortfall > 0 ? cashShortfall : changeDue)}</strong>
                  </div>
                  <div className="payment-checkout-quick-cash">
                    <button type="button" onClick={() => setExactCash()}>Monto exacto</button>
                    <button type="button" onClick={() => setExactCash(1000)}>+ ₡1.000</button>
                    <button type="button" onClick={() => setExactCash(5000)}>+ ₡5.000</button>
                  </div>
                  <div className="payment-checkout-keypad" aria-label={`Teclado numérico para ${numericField === "amount" ? "monto a cobrar" : "efectivo recibido"}`}>
                    {keypadKeys.map((key) => <button type="button" key={key} aria-label={key === "backspace" ? "Borrar último número" : key} onClick={() => updateNumericField(key)}>{key === "backspace" ? "⌫" : key}</button>)}
                    <button type="button" className="payment-checkout-clear" onClick={() => updateNumericField("clear")}>Limpiar</button>
                  </div>
                </>}
                {canManage ? <button className="button button-dark payment-checkout-submit" type="submit" disabled={saving || dueForSelection <= 0 || (method === "cash" && cashShortfall > 0)}>
                  {saving ? "Registrando pago…" : <><Check size={17} /> Registrar pago · {formatMoney(amountValue)}</>}
                </button> : <p className="payment-checkout-readonly">Tu usuario puede consultar la cuenta, pero necesita permiso de caja para registrar pagos.</p>}
              </> : <div className="payment-checkout-paid"><span><Check size={22} /></span><strong>Cuenta saldada</strong><p>Ya no hay saldo pendiente para esta selección.</p></div>}
            </form>
          </div>
        )}
      </section>
    </div>
  );
}

export default TablePaymentModal;
