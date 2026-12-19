import { useCallback, useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import type { PaymentRequestRecord } from "./models";
import CashTender from "./CashTender";

type Props = {
  csrfToken: string;
  canReview: boolean;
  floorId?: string;
  tableId?: number;
  seatIndex?: number;
  includeReviewed?: boolean;
  title?: string;
  className?: string;
  onRequestsChange?: (requests: PaymentRequestRecord[]) => void;
  onReviewed?: () => Promise<void>;
};

function PaymentRequestInbox({
  csrfToken,
  canReview,
  floorId,
  tableId,
  seatIndex,
  includeReviewed = true,
  title = "Solicitudes desde el teléfono",
  className = "",
  onRequestsChange,
  onReviewed,
}: Props) {
  const { formatMoney } = useCurrency();
  const [requests, setRequests] = useState<PaymentRequestRecord[]>([]);
  const [cardDetails, setCardDetails] = useState<Record<string, { reference: string; brand: string }>>({});
  const [requireCardDetails, setRequireCardDetails] = useState<boolean | null>(null);
  const [cashReceived, setCashReceived] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [actionId, setActionId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadRequests = useCallback(async () => {
    try {
      const query = floorId ? `?${new URLSearchParams({ floorId })}` : "";
      const result = await dashboardRequest<{ paymentRequests: PaymentRequestRecord[]; requireCardRequestDetails: boolean }>(
        `/api/orders/payment-requests/${query}`,
        "GET",
        csrfToken,
      );
      if (typeof result.requireCardRequestDetails !== "boolean") throw new Error("No se pudo consultar la configuración de cobro. Actualiza y reinicia Mesa.");
      setRequests(result.paymentRequests);
      setRequireCardDetails(result.requireCardRequestDetails);
      onRequestsChange?.(result.paymentRequests);
      setError("");
    } catch (requestError) {
      setRequireCardDetails(null);
      setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar las solicitudes de pago.");
    }
  }, [csrfToken, floorId, onRequestsChange]);

  useEffect(() => {
    void loadRequests();
    const timer = window.setInterval(() => void loadRequests(), 4000);
    return () => window.clearInterval(timer);
  }, [loadRequests]);

  const visibleRequests = requests.filter((request) =>
    (tableId === undefined || request.tableId === tableId)
    && (seatIndex === undefined || request.seatIndex === null || request.seatIndex === seatIndex)
    && (includeReviewed || request.status === "pending"),
  );
  const pendingCount = visibleRequests.filter((request) => request.status === "pending").length;

  const reviewRequest = async (item: PaymentRequestRecord, action: "approve" | "reject") => {
    if (actionId) return;
    const card = cardDetails[item.id] ?? { reference: "", brand: "other" };
    const enteredCash = cashReceived[item.id] ?? "";
    const cash = enteredCash.trim() ? Number(enteredCash) : NaN;
    if (action === "approve" && item.method === "card" && requireCardDetails === null) {
      setError("Espera a que se cargue la configuración del cobro.");
      return;
    }
    if (action === "approve" && item.method === "card" && requireCardDetails && !card.reference.trim()) {
      setError("Ingresa la autorización del datáfono antes de confirmar el pago.");
      return;
    }
    if (action === "approve" && item.method === "cash" && (!Number.isFinite(cash) || cash < item.amount)) {
      setError("El efectivo recibido debe cubrir el monto de esta solicitud.");
      return;
    }
    setActionId(item.id);
    setError("");
    setNotice("");
    try {
      const details = item.method === "cash"
        ? { amountReceived: cash }
        : item.method === "card" && requireCardDetails
          ? { reference: card.reference.trim(), brand: card.brand }
          : {};
      const result = await dashboardRequest<{ paymentRequest: PaymentRequestRecord }>(`/api/orders/payment-requests/${item.id}/`, "POST", csrfToken, {
        action,
        reason: reasons[item.id] ?? "",
        details,
      });
      if (action === "approve" && item.method === "cash") {
        setNotice(`Pago confirmado. Recibido ${formatMoney(Number(result.paymentRequest.cashDetails?.amountReceived))}; entrega ${formatMoney(Number(result.paymentRequest.cashDetails?.change))} de vuelto.`);
      }
      await Promise.all([loadRequests(), onReviewed?.()]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo revisar la solicitud.");
    } finally {
      setActionId("");
    }
  };

  const methodLabel = (method: PaymentRequestRecord["method"]) =>
    method === "cash" ? "Efectivo" : method === "card" ? "Tarjeta · datáfono" : "SINPE Móvil";

  return <section className={`payment-request-inbox ${className}`} aria-live="polite">
    <header><div><h2>{title}</h2><p>Confirma únicamente después de recibir el efectivo, cobrar con el datáfono o verificar el SINPE.</p></div><span>{pendingCount} pendientes</span></header>
    {error && <p className="form-error" role="alert">{error}</p>}
    {notice && <p className="counter-success" role="status">{notice}</p>}
    {visibleRequests.length === 0 ? <p className="payment-request-empty">{tableId ? "No hay solicitudes pendientes para esta mesa." : "Todavía no hay solicitudes de pago."}</p> : <div className="payment-request-list">
      {visibleRequests.map((item) => {
        return <article className={`payment-request-card ${item.status}`} key={item.id}>
        <div className="payment-request-main">
          <div><span className="eyebrow">{item.floorName} · {item.tableName} · {item.folio}</span><strong>{item.customer} · {item.scope === "table" ? "Cuenta completa" : "Consumo personal"}</strong><small>{methodLabel(item.method)} · {new Date(item.createdAt).toLocaleString("es-MX")}</small></div>
          <b>{formatMoney(item.amount)}</b>
        </div>
        {item.method === "sinpe" && <div className="payment-request-sinpe"><div><strong>Referencia: {item.details.reference}</strong><span>Teléfono: {item.details.payerPhone}</span><small>La captura es evidencia para revisar; no confirma por sí sola el pago.</small></div>{item.proofAvailable ? <a href={`/api/orders/payment-requests/${item.id}/proof/`} target="_blank" rel="noreferrer"><img src={`/api/orders/payment-requests/${item.id}/proof/`} alt={`Comprobante SINPE ${item.folio}`} loading="lazy" /><span>Ver captura</span></a> : <span className="form-error">No se encontró la captura adjunta.</span>}</div>}
        {item.status === "pending" && canReview && <>
          {item.method === "cash" && <CashTender amount={item.amount} value={cashReceived[item.id] ?? ""} onChange={(value) => setCashReceived((current) => ({ ...current, [item.id]: value }))} />}
          {item.method === "card" && requireCardDetails && <div className="payment-request-input-row"><label className="payment-request-input">Autorización del datáfono<input value={cardDetails[item.id]?.reference ?? ""} onChange={(event) => setCardDetails((current) => ({ ...current, [item.id]: { reference: event.target.value, brand: current[item.id]?.brand ?? "other" } }))} maxLength={80} /></label><label className="payment-request-input">Marca<select value={cardDetails[item.id]?.brand ?? "other"} onChange={(event) => setCardDetails((current) => ({ ...current, [item.id]: { reference: current[item.id]?.reference ?? "", brand: event.target.value } }))}><option value="visa">Visa</option><option value="mastercard">Mastercard</option><option value="amex">American Express</option><option value="other">Otra</option></select></label></div>}
          <label className="payment-request-input">Nota al rechazar (opcional)<input value={reasons[item.id] ?? ""} onChange={(event) => setReasons((current) => ({ ...current, [item.id]: event.target.value }))} maxLength={240} placeholder="Motivo para el cliente" /></label>
          <div className="payment-request-actions"><button className="button button-light" onClick={() => void reviewRequest(item, "reject")} disabled={actionId === item.id}><X size={14} /> Rechazar</button><button className="button button-dark" onClick={() => void reviewRequest(item, "approve")} disabled={actionId === item.id || (item.method === "sinpe" && !item.proofAvailable)}><Check size={14} /> {actionId === item.id ? "Guardando…" : "Confirmar pago"}</button></div>
        </>}
        {item.status !== "pending" && <span className={`payment-request-outcome ${item.status}`}>{item.status === "approved" ? "Pago confirmado · Cobrada" : `Rechazada${item.rejectionReason ? ` · ${item.rejectionReason}` : ""}`}{item.status === "approved" && item.cashDetails?.amountReceived !== undefined && item.cashDetails.change !== undefined ? ` · Recibido ${formatMoney(Number(item.cashDetails.amountReceived))} · Vuelto ${formatMoney(Number(item.cashDetails.change))}` : ""}</span>}
      </article>;
      })}
    </div>}
  </section>;
}

export default PaymentRequestInbox;
