import type { GuestPaymentReceipt } from "./models";

type MoneyFormatter = (amount: number) => string;

const methodLabels: Record<string, string> = {
  cash: "Efectivo",
  card: "Tarjeta",
  sinpe: "SINPE Móvil",
};

function amountLabel(value: string, formatMoney: MoneyFormatter): string {
  const amount = Number(value);
  return Number.isFinite(amount) ? formatMoney(amount).replace(/₡/g, "CRC ") : value;
}

function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("es-CR");
}

export async function downloadReceiptPdf(receipt: GuestPaymentReceipt, formatMoney: MoneyFormatter): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const { snapshot } = receipt;
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 18;
  const contentWidth = pageWidth - margin * 2;
  let y = 20;

  const ensureSpace = (height: number) => {
    if (y + height > pageHeight - 20) {
      pdf.addPage();
      y = 20;
    }
  };
  const addText = (text: string, size = 10, bold = false, color = "#25251F") => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    pdf.setTextColor(color);
    const lines = pdf.splitTextToSize(text, contentWidth);
    const lineHeight = size * 0.48;
    ensureSpace(lines.length * lineHeight + 2);
    pdf.text(lines, margin, y);
    y += lines.length * lineHeight + 2;
  };
  const addRule = () => {
    ensureSpace(5);
    pdf.setDrawColor("#D8DDD5");
    pdf.line(margin, y, pageWidth - margin, y);
    y += 6;
  };
  const addRow = (label: string, value: string, bold = false) => {
    ensureSpace(7);
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(9);
    pdf.setTextColor("#25251F");
    pdf.text(label, margin, y);
    pdf.text(value, pageWidth - margin, y, { align: "right" });
    y += 6;
  };
  const safeBusinessName = snapshot.business.name || "Restaurante";

  pdf.setProperties({ title: `${snapshot.documentTitle} ${receipt.number}`, subject: "Comprobante interno no fiscal", author: safeBusinessName });
  pdf.setFillColor("#71816A");
  pdf.roundedRect(margin, y, 4, 17, 1, 1, "F");
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(18);
  pdf.setTextColor("#25251F");
  pdf.text(safeBusinessName, margin + 9, y + 7);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor("#74776E");
  pdf.text(snapshot.documentTitle || "Comprobante de venta", margin + 9, y + 13);
  pdf.text(receipt.number, pageWidth - margin, y + 7, { align: "right" });
  y += 23;

  addText(snapshot.fiscalNotice || "Comprobante interno no fiscal; no sustituye la factura electrónica de Hacienda.", 8, true, "#8A573F");
  addText(`Emitido: ${dateLabel(snapshot.issuedAt)}`, 9);
  addText(`Ubicación: ${snapshot.location.floorName} · ${snapshot.location.tableName}`, 9);
  if (snapshot.business.cedulaJuridica) addText(`Cédula jurídica: ${snapshot.business.cedulaJuridica}`, 9);
  if (snapshot.business.address) addText(snapshot.business.address, 9);
  if (snapshot.business.phone) addText(`Teléfono: ${snapshot.business.phone}`, 9);

  if (snapshot.exchangeRate.usdToCrc) {
    const source = snapshot.exchangeRate.source === "bank" ? "Banco Central" : "manual";
    addText(`Tipo de cambio al emitir: 1 USD = ${snapshot.exchangeRate.usdToCrc} CRC (${source})`, 9);
  }
  addRule();

  for (const order of snapshot.orders) {
    const seat = order.seatIndex === null ? "" : ` · Silla ${order.seatIndex + 1}`;
    addText(`${order.customer} · ${order.tableName}${seat} · ${dateLabel(order.createdAt)}`, 10, true);
    for (const item of order.items) {
      const itemLines = pdf.splitTextToSize(`${item.quantity} x ${item.name}`, contentWidth - 35);
      ensureSpace(itemLines.length * 5 + 2);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.setTextColor("#454841");
      pdf.text(itemLines, margin + 2, y);
      pdf.text(amountLabel(item.lineTotal, formatMoney), pageWidth - margin, y, { align: "right" });
      y += itemLines.length * 5 + 1;
    }
    addRow("Subtotal", amountLabel(order.subtotal, formatMoney));
    if (Number(order.taxAmount) > 0) addRow(`Impuestos (${order.taxRate}%)`, amountLabel(order.taxAmount, formatMoney));
    if (Number(order.serviceChargeAmount) > 0) addRow(`Servicio (${order.serviceChargeRate}%)`, amountLabel(order.serviceChargeAmount, formatMoney));
    addRow("Total del pedido", amountLabel(order.total, formatMoney), true);
    y += 2;
  }

  addRule();
  addText("RESUMEN DE LA CUENTA", 9, true, "#61755E");
  addRow("Subtotal", amountLabel(snapshot.summary.subtotal, formatMoney));
  if (Number(snapshot.summary.taxAmount) > 0) addRow("Impuestos", amountLabel(snapshot.summary.taxAmount, formatMoney));
  if (Number(snapshot.summary.serviceChargeAmount) > 0) addRow("Servicio", amountLabel(snapshot.summary.serviceChargeAmount, formatMoney));
  addRow("Total", amountLabel(snapshot.summary.total, formatMoney), true);
  addRow("Pagado", amountLabel(snapshot.summary.paid, formatMoney));
  if (Number(snapshot.summary.balanceDue) > 0) addRow("Saldo pendiente", amountLabel(snapshot.summary.balanceDue, formatMoney));

  if (snapshot.payments.length) {
    y += 3;
    addText("PAGOS CONFIRMADOS", 9, true, "#61755E");
    for (const payment of snapshot.payments) {
      const method = methodLabels[payment.method] ?? payment.method;
      const customer = payment.customer ? ` · ${payment.customer}` : "";
      addText(`${dateLabel(payment.createdAt)} · ${method}${customer} · ${amountLabel(payment.amount, formatMoney)}`, 8);
    }
  }
  if (snapshot.footer) {
    y += 3;
    addText(snapshot.footer, 9);
  }

  const pageCount = pdf.getNumberOfPages();
  for (let page = 1; page <= pageCount; page += 1) {
    pdf.setPage(page);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8);
    pdf.setTextColor("#92958D");
    pdf.text(`${receipt.number} · Comprobante interno no fiscal · ${page}/${pageCount}`, margin, pageHeight - 9);
  }

  const filename = `${receipt.number || "comprobante"}.pdf`.replace(/[^a-zA-Z0-9._-]/g, "-");
  pdf.save(filename);
}
