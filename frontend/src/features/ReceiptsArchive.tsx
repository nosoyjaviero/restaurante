import { useEffect, useState } from "react";
import { Download, FileText, Printer, ReceiptText } from "lucide-react";
import { dashboardRequest } from "../app/api";
import { useCurrency } from "../app/currency";
import ReceiptDocument from "./ReceiptDocument";
import { downloadReceiptPdf } from "./receiptPdf";
import type { GuestPaymentReceipt } from "./models";

type SavedReceipt = GuestPaymentReceipt & {
  id: number;
  amount: number;
  method: string;
  customer: string;
};

function ReceiptsArchive({ csrfToken }: { csrfToken: string }) {
  const { formatMoney } = useCurrency();
  const [receipts, setReceipts] = useState<SavedReceipt[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [printingId, setPrintingId] = useState<number | null>(null);
  const [downloading, setDownloading] = useState(false);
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
  const printReceipt = (receipt: SavedReceipt) => {
    setSelectedId(receipt.id);
    setPrintingId(receipt.id);
    window.setTimeout(() => window.print(), 80);
  };
  const downloadReceipt = async (receipt: SavedReceipt) => {
    setDownloading(true);
    setError("");
    try {
      await downloadReceiptPdf(receipt, formatMoney);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "No se pudo descargar el comprobante.");
    } finally {
      setDownloading(false);
    }
  };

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
        <header><div><h2>{selected.number}</h2><p>{new Date(selected.createdAt).toLocaleString("es-CR")} · {selected.snapshot.tableName}</p></div><div className="receipt-archive-actions"><button className="button button-light" onClick={() => void downloadReceipt(selected)} disabled={downloading}><Download size={15} /> {downloading ? "Preparando…" : "Descargar PDF"}</button><button className="button button-dark" onClick={() => printReceipt(selected)}><Printer size={15} /> Imprimir</button></div></header>
        <ReceiptDocument receipt={selected} formatMoney={formatMoney} printing={printingId === selected.id} />
      </section>}
    </div> : <section className="payment-empty"><ReceiptText size={28} /><h2>Aún no hay comprobantes</h2><p>Se guardará un comprobante interno cada vez que se registre un pago de mesa o de mostrador.</p></section>}
  </div>;
}

export default ReceiptsArchive;
