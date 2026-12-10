import { useEffect, useState, type CSSProperties } from "react";
import { FileText, Printer, ReceiptText } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";

type ReceiptPayment = {
  method: string;
  customer: string;
  amount: string;
  details: Record<string, string>;
  createdAt: string;
};
type ReceiptItem = { name: string; quantity: number; unitPrice: string; lineTotal: string };
type ReceiptOrder = {
  id: string;
  customer: string;
  tableName: string;
  seatIndex: number | null;
  createdAt: string;
  subtotal: string;
  taxRate: string;
  taxAmount: string;
  serviceChargeRate: string;
  serviceChargeAmount: string;
  total: string;
  items: ReceiptItem[];
};
type SavedReceipt = {
  id: number;
  number: string;
  createdAt: string;
  isFinal: boolean;
  amount: number;
  method: string;
  customer: string;
  snapshot: {
    documentTitle: string;
    fiscalNotice: string;
    issuedAt?: string;
    location?: { floorName: string; tableName: string };
    exchangeRate?: { usdToCrc: string | null; source: string; updatedAt: string | null };
    business: { name: string; cedulaJuridica: string; address: string; phone: string; email: string; logoUrl: string };
    tableName: string;
    orders: ReceiptOrder[];
    payments: ReceiptPayment[];
    summary: { subtotal: string; taxAmount: string; serviceChargeAmount: string; total: string; paid: string; balanceDue: string };
    paperWidth: "58" | "80" | "a4";
    footer: string;
  };
};

const paymentMethodName = (method: string) => method === "cash"
  ? "Efectivo"
  : method === "sinpe"
    ? "SINPE Móvil"
    : method === "card"
      ? "Tarjeta"
      : "Otro";

function ReceiptsArchive({ csrfToken }: { csrfToken: string }) {
  const { formatMoney } = useCurrency();
  const [receipts, setReceipts] = useState<SavedReceipt[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [printingId, setPrintingId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadReceipts = async () => {
    try {
      const result = await dashboardRequest<{ receipts: SavedReceipt[] }>("/api/orders/receipts/", "GET", csrfToken);
      setReceipts(result.receipts);
      setSelectedId((current) => result.receipts.some((receipt) => receipt.id === current)
        ? current
        : result.receipts[0]?.id ?? null);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudieron cargar los comprobantes.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReceipts();
  }, [csrfToken]);

  useEffect(() => {
    const resetPrinting = () => setPrintingId(null);
    window.addEventListener("afterprint", resetPrinting);
    return () => window.removeEventListener("afterprint", resetPrinting);
  }, []);

  const selected = receipts.find((receipt) => receipt.id === selectedId);
  const receiptCustomers = selected
    ? [...new Set(selected.snapshot.orders.map((order) => order.customer).filter(Boolean))].join(", ")
    : "";
  const printReceipt = (receipt: SavedReceipt) => {
    setSelectedId(receipt.id);
    setPrintingId(receipt.id);
    window.setTimeout(() => window.print(), 80);
  };
  const paperWidth = selected?.snapshot.paperWidth ?? "80";
  const printWidth = paperWidth === "a4" ? "190mm" : `${paperWidth}mm`;

  return <div className="page-content receipts-page">
    <div className="page-heading"><div><div className="eyebrow">ARCHIVO DE VENTAS</div><h1>Comprobantes guardados</h1><p>Los comprobantes internos se guardan automáticamente cuando se registra cada pago.</p></div><span className="receipt-count"><ReceiptText size={15} /> {receipts.length} recientes</span></div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {loading ? <p className="settings-loading">Cargando comprobantes…</p> : receipts.length ? <div className="receipt-archive-layout">
      <section className="receipt-archive-list" aria-label="Comprobantes recientes">
        <header><h2>Historial</h2><span>Últimos 100</span></header>
        {receipts.map((receipt) => <button type="button" className={`receipt-archive-row ${selectedId === receipt.id ? "selected" : ""}`} key={receipt.id} onClick={() => setSelectedId(receipt.id)}>
          <span className="receipt-archive-icon"><FileText size={16} /></span>
          <span className="receipt-archive-copy"><strong>{receipt.number}</strong><small>{receipt.snapshot.tableName} · {new Date(receipt.createdAt).toLocaleString("es-CR")}</small><small>{receipt.customer || receipt.snapshot.orders.map((order) => order.customer).join(", ")}</small></span>
          <span className="receipt-archive-amount"><strong>{formatMoney(Number(receipt.snapshot.summary.total))}</strong><small className={receipt.isFinal ? "complete" : "partial"}>{receipt.isFinal ? "Pagado" : "Abono"}</small></span>
        </button>)}
      </section>
      {selected && <section className="receipt-archive-detail">
        <header><div><h2>{selected.number}</h2><p>{new Date(selected.createdAt).toLocaleString("es-CR")} · {selected.snapshot.tableName}</p></div><button className="button button-dark" onClick={() => printReceipt(selected)}><Printer size={15} /> Imprimir</button></header>
        <article className={`receipt-document ${printingId === selected.id ? "receipt-print-target" : ""}`} style={{ "--print-width": printWidth } as CSSProperties}>
          <div className="receipt-business">
            {selected.snapshot.business.logoUrl && <img src={selected.snapshot.business.logoUrl} alt="" />}
            <h1>{selected.snapshot.business.name}</h1>
            {selected.snapshot.business.cedulaJuridica && <span>Cédula jurídica: {selected.snapshot.business.cedulaJuridica}</span>}
            {selected.snapshot.business.address && <span>{selected.snapshot.business.address}</span>}
            {selected.snapshot.business.phone && <span>{selected.snapshot.business.phone}</span>}
            {selected.snapshot.business.email && <span>{selected.snapshot.business.email}</span>}
          </div>
          <div className="receipt-document-title"><strong>{selected.snapshot.documentTitle}</strong><span>{selected.number}</span></div>
          <div className="receipt-metadata">
            <span>Fecha y hora <b>{new Date(selected.snapshot.issuedAt ?? selected.createdAt).toLocaleString("es-CR")}</b></span>
            <span>Ubicación <b>{[selected.snapshot.location?.floorName, selected.snapshot.location?.tableName ?? selected.snapshot.tableName].filter(Boolean).join(" · ")}</b></span>
            {receiptCustomers && <span>Cliente <b>{receiptCustomers}</b></span>}
          </div>
          <p className="receipt-fiscal-notice">{selected.snapshot.fiscalNotice}</p>
          <div className="receipt-order-lines">{selected.snapshot.orders.map((order) => <section key={order.id}>
            <h3>{order.customer} · {order.seatIndex === null ? order.tableName : `Silla ${order.seatIndex + 1}`}</h3>
            {order.items.map((item, index) => <div className="receipt-line" key={`${order.id}:${index}`}><span>{item.quantity}× {item.name}</span><b>{formatMoney(Number(item.lineTotal))}</b></div>)}
          </section>)}</div>
          <div className="receipt-totals">
            <span>Subtotal <b>{formatMoney(Number(selected.snapshot.summary.subtotal))}</b></span>
            {Number(selected.snapshot.summary.taxAmount) > 0 && <span>IVA <b>{formatMoney(Number(selected.snapshot.summary.taxAmount))}</b></span>}
            {Number(selected.snapshot.summary.serviceChargeAmount) > 0 && <span>Servicio <b>{formatMoney(Number(selected.snapshot.summary.serviceChargeAmount))}</b></span>}
            <strong>Total <b>{formatMoney(Number(selected.snapshot.summary.total))}</b></strong>
            <span>Pagado <b>{formatMoney(Number(selected.snapshot.summary.paid))}</b></span>
            {Number(selected.snapshot.summary.balanceDue) > 0 && <span>Saldo pendiente <b>{formatMoney(Number(selected.snapshot.summary.balanceDue))}</b></span>}
          </div>
          <div className="receipt-payment-list"><strong>Pagos</strong>{selected.snapshot.payments.map((payment, index) => <div key={`${payment.createdAt}:${index}`}><span>{paymentMethodName(payment.method)}{payment.customer ? ` · ${payment.customer}` : ""}</span><b>{formatMoney(Number(payment.amount))}</b></div>)}</div>
          <div className="receipt-exchange-rate">
            <span>Tipo de cambio USD <b>{selected.snapshot.exchangeRate?.usdToCrc
              ? `₡${new Intl.NumberFormat("es-CR", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(selected.snapshot.exchangeRate.usdToCrc))} por USD`
              : "No disponible"}</b></span>
            {selected.snapshot.exchangeRate?.source && <small>Fuente: {selected.snapshot.exchangeRate.source === "bank" ? "Banco Central" : "Manual"}</small>}
            {selected.snapshot.exchangeRate?.updatedAt && <small>Actualizado {new Date(selected.snapshot.exchangeRate.updatedAt).toLocaleString("es-CR")}</small>}
          </div>
          {selected.snapshot.footer && <p className="receipt-footer">{selected.snapshot.footer}</p>}
        </article>
      </section>}
    </div> : <section className="payment-empty"><ReceiptText size={28} /><h2>Aún no hay comprobantes</h2><p>Se guardará un comprobante interno cada vez que se registre un pago de mesa o de mostrador.</p></section>}
  </div>;
}

export default ReceiptsArchive;
