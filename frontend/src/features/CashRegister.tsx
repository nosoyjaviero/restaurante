import { useEffect, useRef, useState, type FormEvent } from "react";
import { Banknote, Calculator, LockKeyhole, X } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import MoneyCalculator from "./MoneyCalculator";

type CashSession = {
  id: number;
  isOpen: boolean;
  openingAmount: number;
  openedAt: string;
  openedBy: string;
  closedAt: string | null;
  closedBy: string | null;
  totals: Record<string, number>;
  withdrawn: number;
  expectedCash: number;
  countedCash: number | null;
  difference: number | null;
  expensesTotal: number | null;
  productCostTotal: number | null;
  withdrawals: { id: number; amount: number; reason: string; createdAt: string; createdBy: string }[];
};

function CashRegister({ csrfToken, canManage, refreshKey }: { csrfToken: string; canManage: boolean; refreshKey: number }) {
  const { formatMoney } = useCurrency();
  const formatRestricted = (value: number | null) => value === null ? "No disponible o sin permiso" : formatMoney(value);
  const [current, setCurrent] = useState<CashSession | null>(null);
  const [history, setHistory] = useState<CashSession[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [opening, setOpening] = useState("");
  const [counted, setCounted] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [closingSession, setClosingSession] = useState<CashSession | null>(null);
  const [closeError, setCloseError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (closingSession && dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
  }, [closingSession]);

  const refresh = async () => {
    try {
      const data = await dashboardRequest<{ current: CashSession | null; history: CashSession[] }>("/api/orders/cash-register/", "GET", csrfToken);
      setCurrent(data.current);
      setHistory(data.history);
      setLoaded(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo consultar la caja.");
    }
  };
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, [csrfToken, refreshKey]);

  const submit = async (event: FormEvent, payload: Record<string, string>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setCloseError("");
    setNotice("");
    try {
      const result = await dashboardRequest<{ session: CashSession }>("/api/orders/cash-register/", "POST", csrfToken, payload);
      setNotice(payload.action === "close"
        ? `Caja cerrada. Diferencia: ${formatMoney(result.session.difference ?? 0)}.`
        : payload.action === "open" ? "Caja abierta." : "Retiro registrado.");
      setOpening("");
      if (payload.action !== "withdraw") setCounted("");
      setAmount("");
      setReason("");
      if (payload.action === "close") dialogRef.current?.close();
      await refresh();
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "No se pudo actualizar la caja.";
      if (closingSession) setCloseError(message);
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const sessionToClose = closingSession && current?.id === closingSession.id ? current : closingSession;
  const closeSessionChanged = closingSession !== null && current?.id !== closingSession.id;
  const countedValue = counted.trim() ? Number(counted) : NaN;
  const difference = sessionToClose && Number.isFinite(countedValue) && countedValue >= 0
    ? (Math.round(countedValue * 100) - Math.round(sessionToClose.expectedCash * 100)) / 100
    : null;
  const historyView = history.length > 0 && <details className="cash-close-history"><summary>Cierres recientes</summary>{history.map((item) => <details key={item.id}><summary>{item.closedAt && new Date(item.closedAt).toLocaleString("es-CR")} · {item.closedBy} · diferencia {formatMoney(item.difference ?? 0)}</summary>
    <p>Abierta por {item.openedBy} · {new Date(item.openedAt).toLocaleString("es-CR")}<br />
      Fondo inicial {formatMoney(item.openingAmount)} · Efectivo cobrado {formatMoney(item.totals.cash ?? 0)} · Retiros {formatMoney(item.withdrawn)}<br />
      Tarjeta {formatMoney(item.totals.card ?? 0)} · SINPE {formatMoney(item.totals.sinpe ?? 0)} · Otros {formatMoney(item.totals.other ?? 0)}<br />
      Gastos del día {formatRestricted(item.expensesTotal)} · Costos de productos cobrados {formatRestricted(item.productCostTotal)}<br />
      Efectivo esperado {formatMoney(item.expectedCash)} · Contado {formatMoney(item.countedCash ?? 0)}
    </p>
    {item.withdrawals.map((withdrawal) => <p key={withdrawal.id}>{formatMoney(withdrawal.amount)} · {withdrawal.reason} · {withdrawal.createdBy} · {new Date(withdrawal.createdAt).toLocaleString("es-CR")}</p>)}
  </details>)}</details>;

  return <section className={`cash-register ${current && canManage ? "cash-register-compact" : ""}`}>
    {(!current || !canManage) && <header><div><h3>Caja compartida</h3><p>Los cobros de mesas y mostrador requieren una caja abierta. Delivery se controla aparte.</p></div><strong>{!loaded ? "Consultando…" : current ? "Caja abierta" : "Caja cerrada"}</strong></header>}
    {notice && <p className="counter-success" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {loaded && !current && (canManage
      ? <form onSubmit={(event) => void submit(event, { action: "open", openingAmount: opening })}><label>Fondo inicial<input type="number" min="0" step="0.01" value={opening} onChange={(event) => setOpening(event.target.value)} required /></label><button className="button button-dark" disabled={busy}>Abrir caja</button></form>
      : <p>Solicita a una persona con permiso de caja que la abra antes de cobrar.</p>)}
    {current && !canManage && <>
      <div className="cash-register-summary">
        <span>Fondo inicial <strong>{formatMoney(current.openingAmount)}</strong></span>
        <span>Efectivo cobrado <strong>{formatMoney(current.totals.cash ?? 0)}</strong></span>
        <span>Retiros <strong>{formatMoney(current.withdrawn)}</strong></span>
        <span>Efectivo esperado <strong>{formatMoney(current.expectedCash)}</strong></span>
        <span>Tarjeta <strong>{formatMoney(current.totals.card ?? 0)}</strong></span>
        <span>SINPE <strong>{formatMoney(current.totals.sinpe ?? 0)}</strong></span>
        <span>Otros <strong>{formatMoney(current.totals.other ?? 0)}</strong></span>
      </div>
      <p>Abierta por {current.openedBy} · {new Date(current.openedAt).toLocaleString("es-CR")}. Los gastos no se descuentan automáticamente; registra aquí los retiros en efectivo.</p>
      {current.withdrawals.length > 0 && <details><summary>Retiros registrados ({current.withdrawals.length})</summary>{current.withdrawals.map((item) => <p key={item.id}>{formatMoney(item.amount)} · {item.reason} · {item.createdBy} · {new Date(item.createdAt).toLocaleString("es-CR")}</p>)}</details>}
    </>}
    {current && canManage && <button type="button" className="button button-dark cash-register-close-button" disabled={busy} onClick={() => { setCounted(""); setCloseError(""); setClosingSession(current); }}><LockKeyhole size={15} /> Cerrar caja</button>}
    {(!current || !canManage) && historyView}
    {sessionToClose && <dialog
      ref={dialogRef}
      className="cash-close-dialog"
      aria-labelledby="cash-close-title"
      aria-describedby="cash-close-description"
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onClose={() => { setClosingSession(null); setCounted(""); setCloseError(""); }}
    >
      <header className="cash-close-header">
        <div className="cash-close-title">
          <span className="cash-close-icon"><LockKeyhole size={20} /></span>
          <div><span className="cash-close-eyebrow">ARQUEO DE CAJA</span><h2 id="cash-close-title">Cerrar caja</h2><p id="cash-close-description">Cuenta el efectivo y compáralo con lo registrado durante el turno.</p></div>
        </div>
        <button type="button" className="cash-close-dismiss" aria-label="Cerrar ventana" disabled={busy} onClick={() => dialogRef.current?.close()}><X size={20} /></button>
      </header>
      <details className="cash-close-withdrawals">
        <summary>Registrar o consultar retiros ({sessionToClose.withdrawals.length})</summary>
        <p>Los gastos no se descuentan automáticamente. Registra aquí los retiros de efectivo.</p>
        {notice && <p className="counter-success" role="status">{notice}</p>}
        <form onSubmit={(event) => void submit(event, { action: "withdraw", amount, reason })}>
          <label>Retiro<input type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required /></label>
          <label>Motivo<input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} required /></label>
          <button className="button button-light" disabled={busy || closeSessionChanged}>Registrar retiro</button>
        </form>
        {sessionToClose.withdrawals.map((item) => <p key={item.id}>{formatMoney(item.amount)} · {item.reason} · {item.createdBy} · {new Date(item.createdAt).toLocaleString("es-CR")}</p>)}
      </details>
      {historyView}
      <form className="cash-close-form" onSubmit={(event) => void submit(event, { action: "close", countedCash: counted, sessionId: String(sessionToClose.id) })}>
        <div className="cash-close-body">
          <div className="cash-close-meta">Abierta por <strong>{sessionToClose.openedBy}</strong> · {new Date(sessionToClose.openedAt).toLocaleString("es-CR")}</div>
          <section className="cash-close-breakdown" aria-label="Resumen de efectivo">
            <div className="cash-close-section-title"><Banknote size={18} /><div><h3>Resumen de efectivo</h3><p>Movimientos registrados en esta caja</p></div></div>
            <div className="cash-close-line"><span>Fondo inicial</span><strong>{formatMoney(sessionToClose.openingAmount)}</strong></div>
            <div className="cash-close-line"><span>+ Cobros en efectivo</span><strong>{formatMoney(sessionToClose.totals.cash ?? 0)}</strong></div>
            <div className="cash-close-line"><span>− Retiros</span><strong>{formatMoney(sessionToClose.withdrawn)}</strong></div>
            <div className="cash-close-line cash-close-expected"><span>Efectivo esperado</span><strong>{formatMoney(sessionToClose.expectedCash)}</strong></div>
          </section>
          <section className="cash-close-count">
            <div className="cash-close-section-title"><Calculator size={18} /><div><h3>Cuenta el efectivo</h3><p>Ingresa el total físico disponible en la caja.</p></div></div>
            <label htmlFor="cash-close-counted">Efectivo contado</label>
            <input id="cash-close-counted" type="number" inputMode="decimal" min="0" max="9999999999.99" step="0.01" value={counted} onChange={(event) => setCounted(event.target.value)} placeholder="Ej. 100000" required autoFocus />
            <MoneyCalculator onUse={setCounted} />
            <div className={`cash-close-difference ${difference === null ? "" : difference === 0 ? "balanced" : "unbalanced"}`} aria-live="polite">
              <span>{difference === null ? "Diferencia del arqueo" : difference === 0 ? "La caja coincide" : difference < 0 ? "Faltante" : "Sobrante"}</span>
              <strong>{difference === null ? "—" : `${difference > 0 ? "+" : ""}${formatMoney(difference)}`}</strong>
            </div>
          </section>
          <div className="cash-close-other"><span>Otros medios registrados</span><div><span>Tarjeta <strong>{formatMoney(sessionToClose.totals.card ?? 0)}</strong></span><span>SINPE <strong>{formatMoney(sessionToClose.totals.sinpe ?? 0)}</strong></span><span>Otros <strong>{formatMoney(sessionToClose.totals.other ?? 0)}</strong></span></div></div>
          <div className="cash-close-other"><span>Resumen de operación</span><div><span>Gastos del día <strong>{formatRestricted(sessionToClose.expensesTotal)}</strong></span><span>Costo de productos cobrados <strong>{formatRestricted(sessionToClose.productCostTotal)}</strong></span></div><p>Gastos de la fecha de cierre; costos de insumos descontados durante esta caja. Los productos sin receta no tienen costo registrado.</p></div>
          <p className="cash-close-hint">El cierre guarda el arqueo y requiere que no haya pedidos con saldo pendiente. Los gastos solo se descuentan si se registraron como retiros.</p>
          {closeSessionChanged && <p className="form-error" role="alert">La caja cambió o ya fue cerrada. Cierra esta ventana y revisa el estado actual.</p>}
          {closeError && <p className="form-error" role="alert">{closeError}</p>}
        </div>
        <footer className="cash-close-footer">
          <button type="button" className="button button-light" disabled={busy} onClick={() => dialogRef.current?.close()}>Cancelar</button>
          <button type="submit" className="button button-dark" disabled={busy || closeSessionChanged}><LockKeyhole size={15} /> {busy ? "Cerrando…" : "Confirmar cierre"}</button>
        </footer>
      </form>
    </dialog>}
  </section>;
}

export default CashRegister;
