import type { CSSProperties } from "react";
import type { GuestPaymentReceipt } from "./models";

type Props = {
  receipt: GuestPaymentReceipt;
  formatMoney: (amount: number) => string;
  printing?: boolean;
};

const paymentMethodName = (method: string) => method === "cash"
  ? "Efectivo"
  : method === "sinpe" ? "SINPE Móvil" : method === "card" ? "Tarjeta" : "Otro";

export default function ReceiptDocument({ receipt, formatMoney, printing = false }: Props) {
  const { snapshot } = receipt;
  const customers = [...new Set(snapshot.orders.map((order) => order.customer).filter(Boolean))].join(", ");
  const width = snapshot.paperWidth === "a4" ? "190mm" : `${snapshot.paperWidth ?? "80"}mm`;
  const feeLines = (rateKey: "taxRate" | "serviceChargeRate", amountKey: "taxAmount" | "serviceChargeAmount", fallback: string) => {
    const groups = new Map<number, number>();
    for (const order of snapshot.orders) {
      const rate = Number(order[rateKey]);
      const amount = Number(order[amountKey]);
      if (order[rateKey] == null || order[amountKey] == null || !Number.isFinite(rate) || !Number.isFinite(amount)) return [{ rate: null, amount: Number(fallback) }];
      groups.set(rate, (groups.get(rate) ?? 0) + Math.round(amount * 100));
    }
    if (!groups.size || [...groups.values()].reduce((sum, amount) => sum + amount, 0) !== Math.round(Number(fallback) * 100)) return [{ rate: null, amount: Number(fallback) }];
    return [...groups].map(([rate, amount]) => ({ rate, amount: amount / 100 }));
  };
  const taxes = feeLines("taxRate", "taxAmount", snapshot.summary.taxAmount);
  const services = feeLines("serviceChargeRate", "serviceChargeAmount", snapshot.summary.serviceChargeAmount);
  const rateLabel = (rate: number | null) => rate === null ? "" : ` (${new Intl.NumberFormat("es-CR", { maximumFractionDigits: 2 }).format(rate)}%)`;

  return <article className={`receipt-document ${printing ? "receipt-print-target" : ""}`} style={{ "--print-width": width } as CSSProperties}>
    <div className="receipt-document-number">Comprobante Nº <strong>{receipt.number}</strong></div>
    <div className="receipt-business">
      {snapshot.business.logoUrl && <img src={snapshot.business.logoUrl} alt="" />}
      <h1>{snapshot.business.name}</h1>
      {snapshot.business.cedulaJuridica && <span>Cédula jurídica: {snapshot.business.cedulaJuridica}</span>}
      {snapshot.business.address && <span>{snapshot.business.address}</span>}
      {snapshot.business.phone && <span>{snapshot.business.phone}</span>}
      {snapshot.business.email && <span>{snapshot.business.email}</span>}
    </div>
    <div className="receipt-document-title"><strong>{snapshot.documentTitle}</strong></div>
    <div className="receipt-metadata">
      <span>Fecha y hora <b>{new Date(snapshot.issuedAt ?? receipt.createdAt).toLocaleString("es-CR")}</b></span>
      <span>Ubicación <b>{[snapshot.location?.floorName, snapshot.location?.tableName ?? snapshot.tableName].filter(Boolean).join(" · ")}</b></span>
      {customers && <span>Cliente <b>{customers}</b></span>}
    </div>
    <p className="receipt-fiscal-notice">{snapshot.fiscalNotice}</p>
    <div className="receipt-order-lines">{snapshot.orders.map((order, index) => <section key={order.id ?? `${order.createdAt}:${index}`}>
      <h3>{order.customer} · {order.seatIndex === null ? order.tableName : `Silla ${order.seatIndex + 1}`}</h3>
      {order.items.map((item, itemIndex) => <div className="receipt-line" key={itemIndex}><span>{item.quantity}× {item.name}</span><b>{formatMoney(Number(item.lineTotal))}</b></div>)}
    </section>)}</div>
    <div className="receipt-totals">
      <span>Subtotal <b>{formatMoney(Number(snapshot.summary.subtotal))}</b></span>
      {taxes.map((line) => <span key={String(line.rate)}>IVA{rateLabel(line.rate)} <b>{formatMoney(line.amount)}</b></span>)}
      {services.map((line) => <span key={String(line.rate)}>Servicio de mesa{rateLabel(line.rate)} <b>{formatMoney(line.amount)}</b></span>)}
      <strong>Total <b>{formatMoney(Number(snapshot.summary.total))}</b></strong>
      <span>Pagado <b>{formatMoney(Number(snapshot.summary.paid))}</b></span>
      {Number(snapshot.summary.balanceDue) > 0 && <span>Saldo pendiente <b>{formatMoney(Number(snapshot.summary.balanceDue))}</b></span>}
    </div>
    <div className="receipt-payment-list"><strong>Pagos</strong>{snapshot.payments.map((payment, index) => {
      const received = payment.details?.amountReceived;
      const change = payment.details?.change;
      const hasCashDetails = payment.method === "cash" && received !== undefined && change !== undefined && Number.isFinite(Number(received)) && Number.isFinite(Number(change));
      return <section key={`${payment.createdAt}:${index}`}>
        <div><span>{paymentMethodName(payment.method)}{payment.customer ? ` · ${payment.customer}` : ""}</span><b>{formatMoney(Number(payment.amount))}</b></div>
        {hasCashDetails && <><div><span>Efectivo recibido</span><b>{formatMoney(Number(received))}</b></div><div><span>Vuelto entregado</span><b>{formatMoney(Number(change))}</b></div></>}
      </section>;
    })}</div>
    <div className="receipt-exchange-rate">
      <span>Tipo de cambio USD <b>{snapshot.exchangeRate?.usdToCrc
        ? `₡${new Intl.NumberFormat("es-CR", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(snapshot.exchangeRate.usdToCrc))} por USD`
        : "No disponible"}</b></span>
      {snapshot.exchangeRate?.source && <small>Fuente: {snapshot.exchangeRate.source === "bank" ? "Banco Central" : "Manual"}</small>}
      {snapshot.exchangeRate?.updatedAt && <small>Actualizado {new Date(snapshot.exchangeRate.updatedAt).toLocaleString("es-CR")}</small>}
    </div>
    {snapshot.footer && <p className="receipt-footer">{snapshot.footer}</p>}
  </article>;
}
